import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { getServerSession } from "./lib/supabase";
import { timingSafeCompare } from "./lib/timingSafe";
import { getPublicEnv, getServerEnv } from "./lib/env";

// Initialize Redis only if env vars are present
const redisUrl = getServerEnv('UPSTASH_REDIS_REST_URL');
const redisToken = getServerEnv('UPSTASH_REDIS_REST_TOKEN');

const redis = redisUrl && redisToken ? new Redis({
  url: redisUrl,
  token: redisToken,
}) : null;

const ratelimit = redis ? new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(5, "10 s"),
  analytics: true,
}) : null;

function getClientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    '127.0.0.1'
  );
}

export const onRequest = async (context: any, next: any) => {
  if (context.isPrerendered) {
    return next();
  }

  const requestUrl = new URL(context.request.url);
  const pathname = requestUrl.pathname;
  const isApiV1 = pathname.startsWith('/api/v1/');
  const isNoStoreRoute =
    pathname.startsWith('/checkout') ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/admin') ||
    pathname.startsWith('/track-order');

  // --- Admin route protection (server-side, authoritative) ---
  if (pathname.startsWith('/admin')) {
    const session = await getServerSession(context.cookies, context.locals);
    if (!session.user || session.profile?.role !== 'admin') {
      if (pathname.startsWith('/admin/api') || pathname.includes('.')) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
        });
      }
      return context.redirect('/account/login?redirect=' + encodeURIComponent(pathname));
    }
  }

  // CSRF Protection
  let csrfToken = context.cookies.get('csrf_token')?.value;
  if (!csrfToken) {
    csrfToken = crypto.randomUUID();
    context.cookies.set('csrf_token', csrfToken, {
      path: '/',
      httpOnly: true,
      secure: import.meta.env.PROD,
      sameSite: 'lax',
    });
  }
  context.locals.csrfToken = csrfToken;

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(context.request.method)) {
    if (!isApiV1) {
      const providedInternalSecret = context.request.headers.get('x-internal-secret');
      const expectedInternalSecret = getServerEnv('INTERNAL_API_SECRET');
      const isInternalCall = Boolean(
        expectedInternalSecret && timingSafeCompare(providedInternalSecret, expectedInternalSecret)
      );

      const isPublicBeaconEndpoint =
        pathname === '/api/track-conversion' ||
        pathname === '/api/abandoned-cart' ||
        pathname === '/api/telemetry' ||
        pathname === '/api/verify-turnstile' ||
        pathname === '/api/engine/events' ||
        pathname === '/api/engine/privacy';
      const originHeader = context.request.headers.get('origin');
      const isSameOriginBeacon =
        isPublicBeaconEndpoint && (!originHeader || originHeader === requestUrl.origin);

      if (!isInternalCall && !isSameOriginBeacon) {
        const headerToken = context.request.headers.get('x-csrf-token');
        if (!headerToken || headerToken !== csrfToken) {
          return new Response(JSON.stringify({ error: "Invalid CSRF Token" }), {
            status: 403,
            headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" }
          });
        }
      }
    }
  }

  // Upstash Redis rate limiting (5 req / 10s) on sensitive routes
  if (
    ratelimit &&
    (pathname.startsWith('/api/auth') ||
      pathname.startsWith('/account/login') ||
      pathname.startsWith('/account/register') ||
      pathname.startsWith('/account/forgot-password') ||
      pathname.startsWith('/account/reset-password') ||
      pathname.includes('/checkout') ||
      pathname.startsWith('/api/track-order') ||
      pathname.startsWith('/api/send-receipt') ||
      pathname.startsWith('/api/abandoned-cart') ||
      pathname.startsWith('/api/verify-turnstile') ||
      pathname.startsWith('/api/engine/stylist') ||
      pathname.startsWith('/api/engine/visual-search') ||
      pathname.startsWith('/api/engine/privacy'))
  ) {
    const ip = getClientIp(context.request);
    const { success, limit, reset, remaining } = await ratelimit.limit(ip);

    if (!success) {
      return new Response(JSON.stringify({ error: "Too many requests" }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "private, no-store",
          "X-RateLimit-Limit": limit.toString(),
          "X-RateLimit-Remaining": remaining.toString(),
          "X-RateLimit-Reset": reset.toString()
        }
      });
    }
  }

  const response = await next();

  // Never cache live transactional/private routes
  if (isNoStoreRoute) {
    response.headers.set('Cache-Control', 'private, no-store');
  }
  if (pathname.startsWith('/admin')) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/html')) {
    const isDev = import.meta.env.DEV;
    let supabaseOrigin = 'https://hnehrjejdpnmbhsjkhot.supabase.co';
    let supabaseWsOrigin = 'wss://hnehrjejdpnmbhsjkhot.supabase.co';
    try {
      const parsed = new URL(getPublicEnv('PUBLIC_SUPABASE_URL', supabaseOrigin));
      supabaseOrigin = parsed.origin;
      supabaseWsOrigin = parsed.origin.replace(/^http/, 'ws');
    } catch {
      // Keep default fallback
    }

    const extraMediaOrigins: string[] = [];
    for (const raw of [
      getPublicEnv('PUBLIC_R2_PUBLIC_URL', ''),
      getPublicEnv('PUBLIC_IMAGEKIT_URL_ENDPOINT', ''),
    ]) {
      try {
        if (raw) extraMediaOrigins.push(new URL(raw).origin);
      } catch {
        // Ignore malformed optional origin
      }
    }
    const extraOriginStr = extraMediaOrigins.length > 0 ? ` ${extraMediaOrigins.join(' ')}` : '';

    // Strict CSP: Never permit 'unsafe-eval' in production
    const scriptSrc = isDev
      ? "'self' 'unsafe-inline' 'unsafe-eval' https://www.googletagmanager.com https://static.klaviyo.com https://challenges.cloudflare.com https://www.clarity.ms https://connect.facebook.net"
      : "'self' 'unsafe-inline' https://www.googletagmanager.com https://static.klaviyo.com https://challenges.cloudflare.com https://www.clarity.ms https://connect.facebook.net";

    const cspDirectives = [
      "default-src 'self'",
      `script-src ${scriptSrc}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      `img-src 'self' data: blob: https://images.unsplash.com https://res.cloudinary.com https://ik.imagekit.io https://hnehrjejdpnmbhsjkhot.supabase.co ${supabaseOrigin}${extraOriginStr} https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://*.klaviyo.com https://www.facebook.com`,
      `media-src 'self'${extraOriginStr}`,
      `connect-src 'self' ws://localhost:* http://localhost:* https://hnehrjejdpnmbhsjkhot.supabase.co wss://hnehrjejdpnmbhsjkhot.supabase.co ${supabaseOrigin} ${supabaseWsOrigin} https://*.google-analytics.com https://*.analytics.google.com https://*.doubleclick.net https://*.klaviyo.com https://*.sentry.io https://*.algolianet.com https://*.algolia.net https://*.posthog.com https://challenges.cloudflare.com https://*.clarity.ms`,
      "frame-src 'self' https://www.googletagmanager.com https://challenges.cloudflare.com",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'"
    ];

    if (!isDev) {
      cspDirectives.push("upgrade-insecure-requests");
    }

    response.headers.set('Content-Security-Policy', cspDirectives.join('; '));
    if (!isDev) {
      response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    }
    response.headers.set('X-Frame-Options', 'DENY');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }

  return response;
};
