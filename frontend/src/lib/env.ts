import { NAZRAT_CONFIG } from '../config/nazrat.generated';

/**
 * Central typed secret & config reader for Cloudflare Workers, Astro SSR,
 * Node CLI, and Vitest.
 *
 * Resolution order for server env:
 *   1. Cloudflare Workers runtime bindings (`import { env } from 'cloudflare:workers'`, loaded lazily)
 *   2. `import.meta.env`
 *   3. `process.env`
 */
let cachedCfEnv: Record<string, unknown> | null | undefined = undefined;

async function loadCloudflareEnv(): Promise<Record<string, unknown> | null> {
  if (cachedCfEnv !== undefined) return cachedCfEnv;
  try {
    // Dynamic specifier prevents Vite/Vitest static resolution failures in Node
    const modName = 'cloudflare:workers';
    const mod = await import(/* @vite-ignore */ modName);
    cachedCfEnv = (mod?.env as Record<string, unknown>) || null;
  } catch {
    cachedCfEnv = null;
  }
  return cachedCfEnv;
}

export function getServerEnv(key: string, fallback = ''): string {
  // Check cached Cloudflare Workers binding first when populated
  if (cachedCfEnv && typeof cachedCfEnv[key] === 'string' && cachedCfEnv[key]) {
    return cachedCfEnv[key] as string;
  }
  const fromMeta = (import.meta.env as Record<string, string | undefined> | undefined)?.[key];
  if (typeof fromMeta === 'string' && fromMeta !== '') return fromMeta;
  const fromProcess = typeof process !== 'undefined' ? process.env?.[key] : undefined;
  if (typeof fromProcess === 'string' && fromProcess !== '') return fromProcess;
  return fallback;
}

export async function getServerEnvAsync(key: string, fallback = ''): Promise<string> {
  const cfEnv = await loadCloudflareEnv();
  if (cfEnv && typeof cfEnv[key] === 'string' && cfEnv[key]) {
    return cfEnv[key] as string;
  }
  return getServerEnv(key, fallback);
}

export function getPublicEnv(key: string, fallback = ''): string {
  if (!key.startsWith('PUBLIC_')) {
    return fallback;
  }
  const fromMeta = (import.meta.env as Record<string, string | undefined> | undefined)?.[key];
  if (typeof fromMeta === 'string' && fromMeta !== '') return fromMeta;

  const pk = NAZRAT_CONFIG.publicKeys;
  const map: Record<string, string> = {
    PUBLIC_BRAND_NAME: NAZRAT_CONFIG.brand.name,
    PUBLIC_SITE_URL: NAZRAT_CONFIG.brand.siteUrl,
    PUBLIC_WHATSAPP_NUMBER: NAZRAT_CONFIG.brand.whatsappNumber,
    PUBLIC_CONTACT_PHONE: NAZRAT_CONFIG.brand.contactPhone,
    PUBLIC_SUPPORT_EMAIL: NAZRAT_CONFIG.brand.supportEmail,
    PUBLIC_ORDERS_EMAIL: NAZRAT_CONFIG.brand.ordersEmail,
    PUBLIC_DBID_NUMBER: NAZRAT_CONFIG.legal.dbidNumber,
    PUBLIC_SUPABASE_URL: pk.supabaseUrl,
    PUBLIC_SUPABASE_ANON_KEY: pk.supabaseAnonKey,
    PUBLIC_TURNSTILE_SITE_KEY: pk.turnstileSiteKey,
    PUBLIC_R2_PUBLIC_URL: pk.r2PublicUrl,
    PUBLIC_IMAGEKIT_URL_ENDPOINT: pk.imagekitUrlEndpoint,
    PUBLIC_CLOUDINARY_CLOUD_NAME: pk.cloudinaryCloudName,
    PUBLIC_ALGOLIA_APP_ID: pk.algoliaAppId,
    PUBLIC_ALGOLIA_SEARCH_KEY: pk.algoliaSearchKey,
    PUBLIC_GTM_ID: pk.gtmId,
    PUBLIC_META_PIXEL_ID: pk.metaPixelId,
    PUBLIC_POSTHOG_KEY: pk.posthogKey,
    PUBLIC_POSTHOG_HOST: pk.posthogHost,
    PUBLIC_CLARITY_ID: pk.clarityId,
    PUBLIC_SENTRY_DSN: pk.sentryDsn,
  };
  return map[key] || fallback;
}

export function getSiteConfig() {
  return NAZRAT_CONFIG;
}

export const hasUpstash = (): boolean =>
  Boolean(getServerEnv('UPSTASH_REDIS_REST_URL') && getServerEnv('UPSTASH_REDIS_REST_TOKEN'));

export const hasTurnstile = (): boolean =>
  Boolean(getServerEnv('TURNSTILE_SECRET_KEY') && getPublicEnv('PUBLIC_TURNSTILE_SITE_KEY'));

export const hasAlgolia = (): boolean =>
  Boolean(getPublicEnv('PUBLIC_ALGOLIA_APP_ID') && getPublicEnv('PUBLIC_ALGOLIA_SEARCH_KEY'));

export const hasResend = (): boolean => Boolean(getServerEnv('RESEND_API_KEY'));

export const hasMetaCapi = (): boolean =>
  Boolean(
    (getServerEnv('META_PIXEL_ID') || getPublicEnv('PUBLIC_META_PIXEL_ID')) &&
      getServerEnv('META_CAPI_ACCESS_TOKEN')
  );

export const hasSteadfast = (): boolean =>
  Boolean(getServerEnv('STEADFAST_API_KEY') && getServerEnv('STEADFAST_SECRET_KEY'));

export const hasPathao = (): boolean =>
  Boolean(
    (getServerEnv('PATHAO_ACCESS_TOKEN') ||
      (getServerEnv('PATHAO_CLIENT_ID') && getServerEnv('PATHAO_CLIENT_SECRET'))) &&
      getServerEnv('PATHAO_STORE_ID')
  );

export const hasTelegram = (): boolean =>
  Boolean(getServerEnv('TELEGRAM_BOT_TOKEN') && getServerEnv('TELEGRAM_ADMIN_CHAT_ID'));
