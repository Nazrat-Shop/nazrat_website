import type { APIRoute } from 'astro';
import { verifyTurnstileToken } from '../../lib/turnstile';

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await request.json<{ turnstileToken?: string }>().catch(
      (): { turnstileToken?: string } => ({})
    );
    const token = typeof body?.turnstileToken === 'string' ? body.turnstileToken : undefined;
    const remoteIp =
      request.headers.get('cf-connecting-ip') ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      undefined;

    const result = await verifyTurnstileToken(token, remoteIp);
    return new Response(JSON.stringify(result), {
      status: result.ok ? 200 : 403,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid verification request' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
