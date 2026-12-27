import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { getServerSession } from "./lib/supabase";
import { timingSafeCompare } from "./lib/timingSafe";

const readEnv = (viteVal: string | undefined, key: string): string | undefined =>
  viteVal ?? (typeof process !== 'undefined' ? process.env[key] : undefined);

// Initialize Redis only if env vars are present (to avoid crashing if user hasn't set them yet)
const redisUrl = readEnv(import.meta.env.UPSTASH_REDIS_REST_URL, 'UPSTASH_REDIS_REST_URL');
const redisToken = readEnv(import.meta.env.UPSTASH_REDIS_REST_TOKEN, 'UPSTASH_REDIS_REST_TOKEN');

const redis = redisUrl && redisToken ? new Redis({
  url: redisUrl,
  token: redisToken,
}) : null;

// Create a new ratelimiter, that allows 5 requests per 10 seconds
const ratelimit = redis ? new Ratelimit({
  redis: redis,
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
  const isApiV1 = requestUrl.pathname.startsWith('/api/v1/');

  // --- Admin route protection (server-side, authoritative) ---
  // Every /admin/* request must have a valid session AND an admin role.
  // Component-level redirects in AdminLayout remain as defense-in-depth.
  if (requestUrl.pathname.startsWith('/admin')) {
    const session = await getServerSession(context.cookies, context.locals);
    if (!session.user || session.profile?.role !== 'admin') {
      // API-style admin endpoints get 403; pages redirect to login.
      if (requestUrl.pathname.startsWith('/admin/api') || requestUrl.pathname.includes('.')) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return context.redirect('/account/login?redirect=' + encodeURIComponent(requestUrl.pathname));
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
      const expectedInternalSecret = readEnv(import.meta.env.INTERNAL_API_SECRET, 'INTERNAL_API_SECRET');
      const isInternalCall = Boolean(
        expectedInternalSecret && timingSafeCompare(providedInternalSecret, expectedInternalSecret)
      );

      // Conversion, abandoned-cart, telemetry, turnstile check, and growth privacy endpoints accept same-origin beacons
      const isPublicBeaconEndpoint =
        requestUrl.pathname === '/api/track-conversion' ||
        requestUrl.pathname === '/api/abandoned-cart' ||
        requestUrl.pathname === '/api/telemetry' ||
        requestUrl.pathname === '/api/verify-turnstile' ||
        requestUrl.pathname === '/api/engine/events' ||
        requestUrl.pathname === '/api/engine/privacy';
      const originHeader = context.request.headers.get('origin');
      const isSameOriginBeacon =
        isPublicBeaconEndpoint && (!originHeader || originHeader === requestUrl.origin);

      if (!isInternalCall && !isSameOriginBeacon) {
        const headerToken = context.request.headers.get('x-csrf-token');
        if (!headerToken || headerToken !== csrfToken) {
          return new Response(JSON.stringify({ error: "Invalid CSRF Token" }), {
            status: 403,
            headers: { "Content-Type": "application/json" }
          });
        }
      }
    }
  }

  // Apply rate limiting to sensitive routes (auth, checkout, tracking, send-receipt, engine AI/events)
  if (
    ratelimit &&
    (requestUrl.pathname.startsWith('/api/auth') ||
      requestUrl.pathname.includes('/checkout') ||
      requestUrl.pathname.startsWith('/api/track-order') ||
      requestUrl.pathname.startsWith('/api/send-receipt') ||
      requestUrl.pathname.startsWith('/api/abandoned-cart') ||
      requestUrl.pathname.startsWith('/api/verify-turnstile') ||
      requestUrl.pathname.startsWith('/api/engine/stylist') ||
      requestUrl.pathname.startsWith('/api/engine/visual-search') ||
      requestUrl.pathname.startsWith('/api/engine/privacy'))
  ) {
    const ip = getClientIp(context.request);
    const { success, limit, reset, remaining } = await ratelimit.limit(ip);

    if (!success) {
      return new Response(JSON.stringify({ error: "Too many requests" }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "X-RateLimit-Limit": limit.toString(),
          "X-RateLimit-Remaining": remaining.toString(),
          "X-RateLimit-Reset": reset.toString()
        }
      });
    }
  }

  const response = await next();

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/html')) {
    const isDev = import.meta.env.DEV;
    let supabaseOrigin = 'https://hnehrjejdpnmbhsjkhot.supabase.co';
    let supabaseWsOrigin = 'wss://hnehrjejdpnmbhsjkhot.supabase.co';
    try {
      const parsed = new URL(readEnv(import.meta.env.PUBLIC_SUPABASE_URL, 'PUBLIC_SUPABASE_URL') || supabaseOrigin);
      supabaseOrigin = parsed.origin;
      supabaseWsOrigin = parsed.origin.replace(/^http/, 'ws');
    } catch {
      // Keep default fallback
    }

    let r2Origin = '';
    try {
      const rawR2 = readEnv(import.meta.env.PUBLIC_R2_PUBLIC_URL, 'PUBLIC_R2_PUBLIC_URL');
      if (rawR2) r2Origin = new URL(rawR2).origin;
    } catch {
      // Ignore malformed optional R2 URL
    }

    // Strict CSP: Never permit 'unsafe-eval' in production, restrict object/base-uri
    const scriptSrc = isDev
      ? "'self' 'unsafe-inline' 'unsafe-eval' https://www.googletagmanager.com https://static.klaviyo.com https://challenges.cloudflare.com"
      : "'self' 'unsafe-inline' https://www.googletagmanager.com https://static.klaviyo.com https://challenges.cloudflare.com";

    const imgSrcExtras = r2Origin ? ` ${r2Origin}` : '';
    const mediaSrc = r2Origin ? `media-src 'self' ${r2Origin}` : "media-src 'self'";

    const cspDirectives = [
      "default-src 'self'",
      `script-src ${scriptSrc}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      `img-src 'self' data: blob: https://images.unsplash.com https://res.cloudinary.com https://hnehrjejdpnmbhsjkhot.supabase.co ${supabaseOrigin}${imgSrcExtras} https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://*.klaviyo.com`,
      mediaSrc,
      `connect-src 'self' ws://localhost:* http://localhost:* https://hnehrjejdpnmbhsjkhot.supabase.co wss://hnehrjejdpnmbhsjkhot.supabase.co ${supabaseOrigin} ${supabaseWsOrigin} https://*.google-analytics.com https://*.analytics.google.com https://*.doubleclick.net https://*.klaviyo.com https://*.sentry.io https://*.algolianet.com https://*.algolia.net https://*.posthog.com https://challenges.cloudflare.com`,
      "frame-src 'self' https://www.googletagmanager.com https://challenges.cloudflare.com",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'"
    ];

    if (!isDev) {
      cspDirectives.push("upgrade-insecure-requests");
    }

    response.headers.set('Content-Security-Policy', cspDirectives.join('; '));

    // Set HSTS in production to enforce secure HTTPS connections
    if (!isDev) {
      response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    }

    // Prevent Clickjacking attacks
    response.headers.set('X-Frame-Options', 'DENY');

    // Prevent MIME-sniffing vulnerability
    response.headers.set('X-Content-Type-Options', 'nosniff');

    // Set privacy-compliant referrer header policy
    response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }

  return response;
}
