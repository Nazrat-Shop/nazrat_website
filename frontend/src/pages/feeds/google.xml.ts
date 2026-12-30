import type { APIRoute } from 'astro';
import { supabase } from '../../lib/supabase';
import { getOptimizedImage } from '../../lib/image';
import { NAZRAT_CONFIG } from '../../config/nazrat.generated';

function esc(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const GET: APIRoute = async () => {
  const siteUrl = NAZRAT_CONFIG.brand.siteUrl.replace(/\/$/, '');
  const { data: products } = await supabase
    .from('products')
    .select('id, title, description, price, image_url, stock, category, sku')
    .gt('stock', 0)
    .limit(500);

  const itemsXml = (products || [])
    .map((p: any) => {
      const priceNum = Number(String(p.price ?? 0).replace(/[^\d.]/g, '')) || 0;
      const imgUrl = p.image_url ? getOptimizedImage(p.image_url, 1000) : `${siteUrl}/logo/og-default.webp`;
      const absImg = imgUrl.startsWith('http') ? imgUrl : `${siteUrl}${imgUrl}`;
      return `    <item>
      <g:id>${esc(p.sku || p.id)}</g:id>
      <g:title>${esc(p.title)}</g:title>
      <g:description>${esc((p.description || p.title || '').replace(/<[^>]*>/g, '').slice(0, 500))}</g:description>
      <g:link>${esc(`${siteUrl}/products/${p.id}`)}</g:link>
      <g:image_link>${esc(absImg)}</g:image_link>
      <g:brand>${esc(NAZRAT_CONFIG.brand.name)}</g:brand>
      <g:condition>new</g:condition>
      <g:availability>in_stock</g:availability>
      <g:price>${priceNum.toFixed(2)} BDT</g:price>
      <g:google_product_category>Apparel &amp; Accessories &gt; Clothing</g:google_product_category>
    </item>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:g="http://base.google.com/ns/1.0" version="2.0">
  <channel>
    <title>${esc(NAZRAT_CONFIG.brand.name)} Google Merchant Feed</title>
    <link>${esc(siteUrl)}</link>
    <description>Live in-stock Bangladesh women's fashion feed in BDT.</description>
${itemsXml}
  </channel>
</rss>`;

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=0, s-maxage=900, stale-while-revalidate=3600',
    },
  });
};
