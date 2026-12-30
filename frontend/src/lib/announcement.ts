const REMOVED_PACKAGING_PROMO = /7[\s-]*layer\b.*\b(?:unboxing|packaging)\b/i;

export function getAnnouncementText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return REMOVED_PACKAGING_PROMO.test(text) ? '' : text;
}
