import { NAZRAT_CONFIG } from '../config/nazrat.generated';

export const BKASH_TRX_ID_REGEX = /^[A-Z0-9]{8,14}$/;

export function normalizeTrxId(raw: string | null | undefined): string {
  return String(raw || '').trim().toUpperCase();
}

export function isValidManualTrxId(raw: string | null | undefined): boolean {
  return BKASH_TRX_ID_REGEX.test(normalizeTrxId(raw));
}

export function computeAuthoritativeBdShipping(params: {
  subtotal: number;
  district: string;
  area?: string;
  deliveryZone?: string;
  freeThreshold?: number;
}): number {
  const threshold = params.freeThreshold ?? NAZRAT_CONFIG.shipping.freeDeliveryThreshold;
  if (params.subtotal >= threshold) return 0;

  const zone = (params.deliveryZone || '').toLowerCase();
  const dist = (params.district || '').toLowerCase();
  const area = (params.area || '').toLowerCase();

  if (zone === 'dhaka_metro' || (dist === 'dhaka' && !area.includes('sub-area'))) {
    return NAZRAT_CONFIG.shipping.dhakaMetro;
  }
  if (zone === 'dhaka_sub' || dist === 'gazipur' || dist === 'narayanganj' || area.includes('sub-area')) {
    return NAZRAT_CONFIG.shipping.dhakaSub;
  }
  return NAZRAT_CONFIG.shipping.outsideDhaka;
}

export function computeServerOrderTotals(params: {
  items: Array<{ unitPriceFromDb: number; quantity: number }>;
  district: string;
  area?: string;
  deliveryZone?: string;
  couponDiscountBdt?: number;
  freeThreshold?: number;
}): { subtotal: number; shippingFee: number; discount: number; total: number } {
  const subtotal = params.items.reduce(
    (sum, item) => sum + Math.max(0, Number(item.unitPriceFromDb) || 0) * Math.max(1, Math.floor(Number(item.quantity) || 1)),
    0
  );
  const discount = Math.min(subtotal, Math.max(0, Number(params.couponDiscountBdt) || 0));
  const shippingFee = computeAuthoritativeBdShipping({
    subtotal,
    district: params.district,
    area: params.area,
    deliveryZone: params.deliveryZone,
    freeThreshold: params.freeThreshold,
  });
  return {
    subtotal,
    shippingFee,
    discount,
    total: Math.max(0, subtotal - discount) + shippingFee,
  };
}

/**
 * Mirrors SQL `release_expired_unpaid_orders`:
 * NEVER auto-cancels manual TrxID submissions (`submitted`) or COD orders.
 */
export function shouldAutoReleaseOrder(order: {
  payment_status: string;
  payment_method: string;
  payment_trx_id?: string | null;
  status: string;
  ageMinutes: number;
}, expiryMinutes = 30): boolean {
  const payStatus = String(order.payment_status || '').toLowerCase();
  const method = String(order.payment_method || '').toLowerCase();
  const status = String(order.status || '').toLowerCase();

  if (payStatus === 'submitted' || payStatus === 'verified' || payStatus === 'refunded') return false;
  if (order.payment_trx_id && order.payment_trx_id.trim() !== '') return false;
  if (method !== 'bkash' && method !== 'nagad') return false;
  if (status !== 'pending') return false;
  return order.ageMinutes >= Math.max(5, expiryMinutes);
}

export function isLikelyBotCheckout(params: {
  honeypotValue?: string | null;
  elapsedMs: number;
  minElapsedMs?: number;
}): { blocked: boolean; reason?: string } {
  if (params.honeypotValue && params.honeypotValue.trim() !== '') {
    return { blocked: true, reason: 'honeypot_triggered' };
  }
  const minMs = params.minElapsedMs ?? 2500;
  if (!Number.isFinite(params.elapsedMs) || params.elapsedMs < minMs) {
    return { blocked: true, reason: 'submitted_too_fast' };
  }
  return { blocked: false };
}
