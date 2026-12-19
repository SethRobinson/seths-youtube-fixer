import { test, expect } from './fixtures';
import type { SyfSettings } from '../src/common/messages';

test('extension loads and registers a service worker', async ({ extensionId }) => {
  // Chrome extension IDs are 32 chars in the range a-p.
  expect(extensionId).toMatch(/^[a-p]{32}$/);
});

test('options page saves and reloads the API key', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options/options.html#comments`);
  const key = page.locator('#apiKey');
  // Leave an existing key alone. The offline tests exercise writes on fixtures.
  const hasKey = await page.evaluate(async () =>
    !!((await chrome.storage.local.get('syf.settings'))['syf.settings'] as SyfSettings | undefined)?.apiKey);
  if (hasKey) {
    await expect(key).toHaveAttribute('type', 'password');
    await page.close();
    return;
  }
  try {
    await page.fill('#apiKey', 'AIzaTEST_dummy_key_123');
    await key.blur();
    await expect(page.locator('#savedMsg.show')).toContainText('Saved');

    // Reload and confirm persistence.
    await page.reload();
    await expect(page.locator('#apiKey')).toHaveValue('AIzaTEST_dummy_key_123');
  } finally {
    await key.fill('');
    await key.blur();
    await page.waitForFunction(async () =>
      !((await chrome.storage.local.get('syf.settings'))['syf.settings'] as SyfSettings | undefined)?.apiKey);
    await page.close();
  }
});

test('injects the SYF button bar on a watch page', async ({ context }) => {
  const page = await context.newPage();
  const logs: string[] = [];
  page.on('console', (m) => logs.push(m.text()));

  await page.goto('https://www.youtube.com/watch?v=dQw4w9WgXcQ', {
    waitUntil: 'domcontentloaded',
  });

  const bar = page.locator('#syf-bar');
  await expect(bar).toBeVisible({ timeout: 45_000 });
  await expect(bar.locator('.syf-btn')).toHaveCount(7);
  await expect(bar.locator('[data-action="thumbnail"]')).toHaveAttribute('aria-label', 'Show thumbnail');

  await page.screenshot({ path: 'test-results/watch-bar.png' });
  console.log('SYF logs seen:', logs.filter((l) => l.includes('[SYF]')));
});
