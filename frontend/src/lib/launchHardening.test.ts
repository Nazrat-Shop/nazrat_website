import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  generateGeneratedTsContent,
  isPrivateKeyName,
  parseEnvFile,
} from '../../../scripts/nazrat-setup.mjs';
import {
  computeServerOrderTotals,
  isLikelyBotCheckout,
  isValidManualTrxId,
  normalizeTrxId,
  shouldAutoReleaseOrder,
} from './checkoutLogic';
import { verifyTurnstileToken } from './turnstile';
import { getPublicEnv, getSiteConfig } from './env';

describe('NAZRAT Launch Hardening Gates (Phase 8)', () => {
  it('parses nazrat.config.env cleanly and guarantees zero secret leakage in nazrat.generated.ts', () => {
    const parsed = parseEnvFile(`
      # comment
      PUBLIC_BRAND_NAME="NAZRAT"
      PUBLIC_SHIPPING_DHAKA_METRO="80"
      SUPABASE_SERVICE_ROLE_KEY="super-secret-value-123"
      RESEND_API_KEY="re_live_secret_999"
      ERP_API_KEY="erp_secret_xyz"
      BKASH_MODE="manual_trx" # inline comment
    `) as Record<string, string>;
    expect(parsed.PUBLIC_BRAND_NAME).toBe('NAZRAT');
    expect(parsed.BKASH_MODE).toBe('manual_trx');
    expect(isPrivateKeyName('SUPABASE_SERVICE_ROLE_KEY')).toBe(true);
    expect(isPrivateKeyName('RESEND_API_KEY')).toBe(true);
    expect(isPrivateKeyName('BACKUP_ENCRYPTION_PASSPHRASE')).toBe(true);
    expect(isPrivateKeyName('PUBLIC_SITE_URL')).toBe(false);

    const tsOut = generateGeneratedTsContent(parsed);
    expect(tsOut).not.toContain('super-secret-value-123');
    expect(tsOut).not.toContain('re_live_secret_999');
    expect(tsOut).not.toContain('erp_secret_xyz');

    // Also inspect the actual generated file on disk
    const actualGenerated = readFileSync(
      resolve(process.cwd(), 'src/config/nazrat.generated.ts'),
      'utf8'
    );
    expect(actualGenerated).not.toMatch(/SERVICE_ROLE_KEY|RESEND_API_KEY|ERP_API_KEY|BACKUP_ENCRYPTION_PASSPHRASE|TURNSTILE_SECRET_KEY/);
  });

  it('computes authoritative server-side BDT totals & BD shipping math', () => {
    const metro = computeServerOrderTotals({
      items: [{ unitPriceFromDb: 2100, quantity: 1 }],
      district: 'Dhaka',
      area: 'Dhanmondi',
      deliveryZone: 'dhaka_metro',
      freeThreshold: 3000,
    });
    expect(metro).toEqual({ subtotal: 2100, shippingFee: 80, discount: 0, total: 2180 });

    const sub = computeServerOrderTotals({
      items: [{ unitPriceFromDb: 2100, quantity: 1 }],
      district: 'Gazipur',
      area: 'Gazipur Sadar / Tongi',
      deliveryZone: 'dhaka_sub',
      freeThreshold: 3000,
    });
    expect(sub.shippingFee).toBe(120);

    const outside = computeServerOrderTotals({
      items: [{ unitPriceFromDb: 2100, quantity: 1 }],
      district: 'Chattogram',
      deliveryZone: 'outside_dhaka',
      freeThreshold: 3000,
    });
    expect(outside.shippingFee).toBe(150);

    const free = computeServerOrderTotals({
      items: [{ unitPriceFromDb: 3500, quantity: 1 }],
      district: 'Sylhet',
      deliveryZone: 'outside_dhaka',
      couponDiscountBdt: 500,
      freeThreshold: 3000,
    });
    expect(free).toEqual({ subtotal: 3500, shippingFee: 0, discount: 500, total: 3000 });
  });

  it('validates manual bKash TrxID format strictly and rejects invalid/invented strings', () => {
    expect(normalizeTrxId('  bl74k92x1m ')).toBe('BL74K92X1M');
    expect(isValidManualTrxId('BL74K92X1M')).toBe(true);
    expect(isValidManualTrxId('12345')).toBe(false);
    expect(isValidManualTrxId('FAKE-TRX-!!')).toBe(false);
    expect(isValidManualTrxId('TOO_LONG_TRANSACTION_ID_999')).toBe(false);
    expect(isValidManualTrxId('')).toBe(false);
  });

  it('never auto-cancels manual submitted TrxID orders or COD orders', () => {
    expect(
      shouldAutoReleaseOrder({
        payment_status: 'submitted',
        payment_method: 'bkash_manual',
        payment_trx_id: 'BL74K92X1M',
        status: 'pending',
        ageMinutes: 120,
      })
    ).toBe(false);

    expect(
      shouldAutoReleaseOrder({
        payment_status: 'unpaid',
        payment_method: 'cod',
        payment_trx_id: null,
        status: 'pending',
        ageMinutes: 500,
      })
    ).toBe(false);

    expect(
      shouldAutoReleaseOrder({
        payment_status: 'unpaid',
        payment_method: 'bkash',
        payment_trx_id: null,
        status: 'pending',
        ageMinutes: 45,
      })
    ).toBe(true);
  });

  it('blocks bot honeypot submissions and fast (<2.5s) automated submits', () => {
    expect(isLikelyBotCheckout({ honeypotValue: 'http://spam.example', elapsedMs: 5000 }).blocked).toBe(true);
    expect(isLikelyBotCheckout({ honeypotValue: '', elapsedMs: 400 }).blocked).toBe(true);
    expect(isLikelyBotCheckout({ honeypotValue: '', elapsedMs: 4500 }).blocked).toBe(false);
  });

  it('gracefully skips Turnstile verification when secret is unset and reads public config cleanly', async () => {
    const prev = process.env.TURNSTILE_SECRET_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
    const res = await verifyTurnstileToken('dummy');
    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(true);
    if (prev !== undefined) process.env.TURNSTILE_SECRET_KEY = prev;

    expect(getPublicEnv('SUPABASE_SERVICE_ROLE_KEY', 'blocked')).toBe('blocked');
    expect(getSiteConfig().brand.name).toBeTruthy();
  });
});
