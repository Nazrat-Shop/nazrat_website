import { getServerAdminClient } from './supabaseAdmin';

const readEnv = (viteVal: string | undefined, key: string): string | undefined =>
  viteVal ?? (typeof process !== 'undefined' ? process.env[key] : undefined);

/**
 * Purges Cloudflare Edge Cache for specific storefront paths.
 * Gracefully no-ops when CLOUDFLARE_ZONE_ID or CLOUDFLARE_CACHE_PURGE_TOKEN is unset.
 */
export async function purgeCloudflareCache(paths: string[] = []): Promise<{
  purged: string[];
  skipped?: boolean;
  error?: string;
}> {
  const zoneId = readEnv(import.meta.env.CLOUDFLARE_ZONE_ID, 'CLOUDFLARE_ZONE_ID');
  const token = readEnv(
    import.meta.env.CLOUDFLARE_CACHE_PURGE_TOKEN,
    'CLOUDFLARE_CACHE_PURGE_TOKEN'
  );
  const siteOrigin = (
    readEnv(import.meta.env.SITE_URL, 'SITE_URL') || 'https://shopnazrat.com'
  ).replace(/\/$/, '');

  const uniquePaths = Array.from(new Set(paths.filter(Boolean)));
  if (uniquePaths.length === 0) {
    return { purged: [], skipped: true };
  }

  if (!zoneId || !token) {
    console.info('[erpSync] Cloudflare cache purge skipped (missing CLOUDFLARE_ZONE_ID or CLOUDFLARE_CACHE_PURGE_TOKEN).');
    return { purged: [], skipped: true };
  }

  // Cloudflare allows up to 30 URLs per purge_cache request
  const files = uniquePaths.slice(0, 30).map((p) => (p.startsWith('http') ? p : `${siteOrigin}${p}`));

  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ files }),
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) {
      const body = await res.text();
      console.warn('[erpSync] Cloudflare cache purge failed:', res.status, body.slice(0, 200));
      return { purged: [], error: `HTTP ${res.status}` };
    }

    return { purged: uniquePaths.slice(0, 30) };
  } catch (err: any) {
    console.warn('[erpSync] Cloudflare cache purge error:', err?.message || err);
    return { purged: [], error: err?.message || 'network_error' };
  }
}

export async function triggerRevalidateAndSync(productIds: string[] = []): Promise<{
  revalidated: string[];
  algoliaSynced: number;
  feedUpdated: number;
}> {
  const sb = getServerAdminClient();
  let algoliaSynced = 0;
  let feedUpdated = 0;

  const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));

  // 1. Purge Cloudflare Edge Cache for updated storefront routes
  const pathsToRevalidate = ['/', '/products', ...uniqueIds.map((id) => `/products/${id}`)];
  const purgeResult = await purgeCloudflareCache(pathsToRevalidate);

  // 2. Sync updated products to inventory_feed & Algolia webhook
  if (uniqueIds.length > 0) {
    const { data: products } = await sb
      .from('products')
      .select('id, title, price, description, image_url, sku, category, sub_category, material, colors, stock, is_new, is_trending, created_at')
      .in('id', uniqueIds);

    if (products && products.length > 0) {
      const feedRows = products.map((p: any) => ({
        product_id: p.id,
        sku: p.sku || null,
        title: p.title,
        stock: Number(p.stock) || 0,
        is_sellable: (Number(p.stock) || 0) > 0,
        price: Number(String(p.price).replace(/[^\d.]/g, '')) || 0,
        synced_at: new Date().toISOString(),
      }));

      const { error: feedErr } = await sb
        .from('inventory_feed')
        .upsert(feedRows, { onConflict: 'product_id' });
      if (!feedErr) feedUpdated = feedRows.length;

      // Invoke sync-algolia Edge Function for each updated product (best-effort)
      await Promise.allSettled(
        products.map(async (prod: any) => {
          const { error } = await sb.functions.invoke('sync-algolia', {
            body: { type: 'UPDATE', record: prod },
          });
          if (!error) algoliaSynced++;
        })
      );
    }
  }

  return { revalidated: purgeResult.purged, algoliaSynced, feedUpdated };
}
