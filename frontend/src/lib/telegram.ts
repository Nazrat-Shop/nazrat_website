import { getServerEnv } from './env';

/**
 * Optional Telegram founder alert helper.
 * Gracefully skips with { sent: false, skipped: true } when TELEGRAM_BOT_TOKEN
 * or TELEGRAM_ADMIN_CHAT_ID is unset.
 */
export async function sendTelegramAlert(
  message: string
): Promise<{ sent: boolean; skipped?: boolean; error?: string }> {
  const token = getServerEnv('TELEGRAM_BOT_TOKEN');
  const chatId = getServerEnv('TELEGRAM_ADMIN_CHAT_ID');

  if (!token || !chatId) {
    return { sent: false, skipped: true };
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: message.slice(0, 3900),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) {
      return { sent: false, error: `HTTP ${res.status}` };
    }
    return { sent: true };
  } catch (err: any) {
    return { sent: false, error: err?.message || 'telegram_network_error' };
  }
}
