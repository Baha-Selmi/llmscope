// Regenerates the README screenshots. Skipped unless SCREENSHOTS=1:
//   pnpm build && SCREENSHOTS=1 pnpm e2e screenshots
import { test, expect } from '@playwright/test';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to regenerate docs/images');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });

test('capture README screenshots', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('kpis')).toBeVisible();
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'docs/images/overview.png' });

  await page.goto('/traces');
  await expect(page.getByTestId('trace-row').first()).toBeVisible();
  await page.screenshot({ path: 'docs/images/traces.png' });

  await page.goto('/traces?q=support-agent&status=error');
  await page.getByTestId('trace-row').first().click();
  await expect(page.getByRole('tree', { name: 'Span tree' })).toBeVisible();
  await page.screenshot({ path: 'docs/images/trace-detail.png' });

  await page.goto('/compare');
  await page.getByRole('region', { name: 'Pick a call to replay' }).getByRole('button').first().click();
  await page.getByPlaceholder('e.g. gpt-4o-mini').fill('gpt-4.1-nano');
  await page.getByRole('button', { name: 'Run replay' }).click();
  await expect(page.getByTestId('compare-output').nth(1)).toContainText('gpt-4.1-nano', { timeout: 10_000 });
  await page.screenshot({ path: 'docs/images/compare.png' });
});
