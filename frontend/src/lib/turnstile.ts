/**
 * Cloudflare Turnstile server-side verification helper.
 * Gracefully degrades to { ok: true, skipped: true } when TURNSTILE_SECRET_KEY
 * is not configured so local dev, Vitest, and Playwright E2E continue passing.
 */
export interface TurnstileResult {
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

export async function verifyTurnstileToken(
  token: string | null | undefined,
  remoteIp?: string
): Promise<TurnstileResult> {
  const secret =
    import.meta.env.TURNSTILE_SECRET_KEY ??
    (typeof process !== 'undefined' ? process.env.TURNSTILE_SECRET_KEY : undefined);

  if (!secret) {
    return { ok: true, skipped: true };
  }

  if (!token || typeof token !== 'string' || !token.trim()) {
    return { ok: false, error: 'Missing Turnstile verification token' };
  }

  try {
    const form = new URLSearchParams();
    form.set('secret', secret);
    form.set('response', token.trim());
    if (remoteIp) form.set('remoteip', remoteIp);

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) {
      return { ok: false, error: `Turnstile verify HTTP ${res.status}` };
    }

    const data = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
    if (data.success) {
      return { ok: true };
    }
    return {
      ok: false,
      error: Array.isArray(data['error-codes']) ? data['error-codes'].join(', ') : 'Verification failed',
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Turnstile verification error' };
  }
}
