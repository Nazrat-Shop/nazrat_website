// Pure image-URL helpers — intentionally free of any Supabase client import.
// Single Media Pipeline: Cloudflare R2 originals (`PUBLIC_R2_PUBLIC_URL`) +
// ImageKit optimizer (`PUBLIC_IMAGEKIT_URL_ENDPOINT`, preferred) with clean
// fallbacks to Cloudinary, Unsplash, or Supabase Storage AVIF transforms.

import { NAZRAT_CONFIG } from '../config/nazrat.generated';

const getR2Base = (): string =>
  (import.meta.env.PUBLIC_R2_PUBLIC_URL || NAZRAT_CONFIG.publicKeys.r2PublicUrl || '').replace(/\/$/, '');

const getImageKitBase = (): string =>
  (import.meta.env.PUBLIC_IMAGEKIT_URL_ENDPOINT || NAZRAT_CONFIG.publicKeys.imagekitUrlEndpoint || '').replace(/\/$/, '');

const getCloudinaryName = (): string =>
  import.meta.env.PUBLIC_CLOUDINARY_CLOUD_NAME || NAZRAT_CONFIG.publicKeys.cloudinaryCloudName || '';

/**
 * Helper to get a sized and format-optimized image URL (< 150 KB WebP/AVIF target).
 */
export function getOptimizedImage(url: string | null | undefined, width = 600): string {
  if (!url) {
    return '/logo/og-default.webp';
  }

  let sourceUrl = url;
  const r2Base = getR2Base();
  const imageKitBase = getImageKitBase();
  const cloudinaryName = getCloudinaryName();

  // 1. Resolve R2-hosted originals
  if (r2Base) {
    if (sourceUrl.startsWith('r2://')) {
      sourceUrl = `${r2Base}/${sourceUrl.slice('r2://'.length).replace(/^\/+/, '')}`;
    } else if (sourceUrl.startsWith('/media/')) {
      sourceUrl = `${r2Base}${sourceUrl}`;
    }
  }

  // Keep local static assets untouched
  if (sourceUrl.startsWith('/logo/') || sourceUrl.startsWith('/_astro/')) {
    return sourceUrl;
  }

  // 2. Preferred optimizer: ImageKit
  if (imageKitBase && !imageKitBase.includes('your-imagekit')) {
    const cleanSrc = sourceUrl.startsWith(imageKitBase) ? sourceUrl : encodeURI(sourceUrl);
    if (sourceUrl.startsWith(imageKitBase)) {
      const sep = sourceUrl.includes('?') ? '&' : '?';
      return `${sourceUrl}${sep}tr=w-${width},q-80,f-auto`;
    }
    return `${imageKitBase}/tr:w-${width},q-80,f-auto/${cleanSrc}`;
  }

  // 3. Optional fallback: Cloudinary Fetch API
  if (cloudinaryName && cloudinaryName !== 'YOUR_CLOUDINARY_CLOUD_NAME_HERE' && !cloudinaryName.includes('your-cloud')) {
    return `https://res.cloudinary.com/${cloudinaryName}/image/fetch/f_auto,q_auto,w_${width},c_fill/${sourceUrl}`;
  }

  // 4. Direct Unsplash Optimization
  if (sourceUrl.includes('images.unsplash.com')) {
    const baseUrl = sourceUrl.split('?')[0];
    const sigMatch = sourceUrl.match(/sig=\d+/);
    const sigStr = sigMatch ? `&${sigMatch[0]}` : '';
    return `${baseUrl}?q=80&w=${width}&auto=format&fit=crop${sigStr}`;
  }

  // 5. Supabase Storage Image Transformation
  if (sourceUrl.includes('/storage/v1/object/public/')) {
    return (
      sourceUrl.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/') +
      `?width=${width}&resize=cover&quality=80&format=avif`
    );
  }

  return sourceUrl;
}

export function getOptimizedImageUrl(
  supabaseUrl: string,
  bucket: string,
  path: string,
  width: number,
  height?: number
): string {
  const params = new URLSearchParams({ width: String(width), resize: 'cover', quality: '80', format: 'avif' });
  if (height) params.set('height', String(height));
  return `${supabaseUrl}/storage/v1/render/image/public/${bucket}/${path}?${params.toString()}`;
}
