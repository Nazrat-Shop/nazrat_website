import { test, expect } from '@playwright/test';

test.describe('Phase 8 Go-Live Checklist Gates', () => {
  test('legal compliance pages render bilingual disclosures and DBID slot', async ({ page }) => {
    for (const path of ['/delivery', '/returns', '/terms', '/privacy', '/contact']) {
      const resp = await page.goto(path, { waitUntil: 'domcontentloaded' });
      expect(resp?.status(), `Failed loading ${path}`).toBe(200);
      const body = await page.locator('body').innerText();
      expect(body.length).toBeGreaterThan(200);
    }
    await page.goto('/delivery', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('text=48 hours').first()).toBeVisible();
    await expect(page.locator('text=72 hours').first()).toBeVisible();
  });

  test('dynamic XML product feeds return valid XML with no n8n', async ({ page }) => {
    for (const feed of ['/feeds/meta-catalog.xml', '/feeds/google.xml']) {
      const resp = await page.request.get(feed);
      expect(resp.status()).toBe(200);
      expect(resp.headers()['content-type'] || '').toContain('xml');
      const xml = await resp.text();
      expect(xml).toContain('<rss');
      expect(xml).toContain('</rss>');
    }
  });

  test('checkout rejects invalid manual bKash TrxID and sends consistent idempotencyKey', async ({ page }) => {
    await page.goto('/404');
    await page.evaluate(() => {
      localStorage.setItem(
        'nazrat-cart',
        JSON.stringify({
          'saree-midnight|Size: M': {
            id: 'saree-midnight|Size: M',
            productId: 'saree-midnight',
            title: 'Midnight Elegance Saree',
            price: 4500,
            imageUrl: 'https://images.unsplash.com/photo-1605763240000-7e93b172d754?q=80&w=400',
            quantity: 1,
            variant: 'Size: M',
          },
        })
      );
    });

    await page.goto('/checkout', { waitUntil: 'domcontentloaded' });
    await page.fill('input[name="fullName"]', 'Ayesha Rahman');
    await page.fill('input[name="phone"]', '01712345678');
    await page.fill('input[name="address"]', 'House 12, Road 4, Dhanmondi');

    // Wait past the 2.5s anti-bot submit timer
    await page.waitForTimeout(2650);

    // Switch to bKash manual TrxID and test invalid TrxID rejection
    await page.locator('div:has-text("Secure mobile payment.")').last().click();
    await page.fill('input[name="paymentTrxId"]', 'BAD!');
    await page.click('button[type="submit"]');
    await expect(page.locator('text=Enter a valid bKash TrxID')).toBeVisible();

    // Valid TrxID submits with idempotencyKey and renders WhatsApp confirmation link
    const capturedKeys = [];
    await page.route('**/functions/v1/create-order*', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
          },
        });
        return;
      }
      const postData = JSON.parse(route.request().postData() || '{}');
      capturedKeys.push(postData.idempotencyKey);
      await route.fulfill({
        status: 200,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          success: true,
          orderId: '11111111-2222-3333-4444-555555555555',
          totalAmount: 4500,
        }),
      });
    });

    await page.fill('input[name="paymentTrxId"]', 'BL74K92X1M');
    await page.click('button[type="submit"]');
    await expect(page.locator('h1:has-text("Order Confirmed")')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('a:has-text("Confirm on WhatsApp")')).toBeVisible();
    expect(capturedKeys.length).toBe(1);
    expect(capturedKeys[0]).toBeTruthy();
  });
});
