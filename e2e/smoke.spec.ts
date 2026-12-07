import { test, expect } from '@playwright/test';

test('demo dashboard: overview → traces → detail → compare → settings', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  // Overview renders KPIs and charts from seeded demo data
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  const kpis = page.getByTestId('kpis');
  await expect(kpis).toContainText('Calls');
  await expect(kpis).toContainText('p95 latency');
  await expect(page.locator('section[aria-label="Cost over time"] svg.recharts-surface')).toBeVisible();
  await expect(page.getByText('demo', { exact: true }).first()).toBeVisible();

  // Traces list, live insert from a proxied call
  await page.getByRole('link', { name: 'Traces' }).first().click();
  await expect(page.getByTestId('trace-row').first()).toBeVisible();
  const res = await request.post('/v1/chat/completions', {
    headers: { 'x-llmscope-name': 'e2e-live-call' },
    data: { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Hello from the e2e test' }] },
  });
  expect(res.ok()).toBeTruthy();
  await expect(page.getByTestId('trace-row').filter({ hasText: 'e2e-live-call' })).toBeVisible({ timeout: 10_000 });

  // Filter by status
  await page.getByLabel('Status').selectOption('error');
  await expect(page).toHaveURL(/status=error/);
  await expect(page.getByTestId('trace-row').first()).toContainText('error');

  // Trace detail via search
  await page.getByLabel('Status').selectOption('');
  await page.getByLabel('Search').fill('e2e-live-call');
  await expect(page.getByTestId('trace-row')).toHaveCount(1, { timeout: 10_000 });
  await page.getByTestId('trace-row').first().click();
  await expect(page.getByRole('heading', { name: 'e2e-live-call' })).toBeVisible();
  await expect(page.getByRole('tree', { name: 'Span tree' })).toBeVisible();
  await expect(page.getByText('Hello from the e2e test', { exact: true })).toBeVisible();

  // Compare / replay with the offline mock provider
  await page.getByRole('link', { name: /Compare with another model/ }).click();
  await page.getByPlaceholder('e.g. gpt-4o-mini').fill('gpt-4.1-nano');
  await page.getByRole('button', { name: 'Run replay' }).click();
  await expect(page.getByTestId('compare-output').nth(1)).toContainText('gpt-4.1-nano', { timeout: 10_000 });

  // Settings
  await page.getByRole('link', { name: 'Settings' }).first().click();
  await expect(page.getByRole('table', { name: 'Pricing table' })).toBeVisible();
  await expect(page.getByText('Placeholder prices.')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Email addresses' })).toHaveAttribute('aria-checked', 'true');

  expect(errors).toEqual([]);
});

test('keyboard navigation and theme toggle', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('kpis')).toBeVisible();
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/traces$/);
  await expect(page.getByTestId('trace-row').first()).toBeVisible();
  await page.keyboard.press('j');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/traces\/[0-9a-f]+/);
  const html = page.locator('html');
  const wasDark = await html.evaluate((el) => el.classList.contains('dark'));
  await page.getByRole('button', { name: /Switch to (light|dark) mode/ }).first().click();
  await expect(html).toHaveClass(wasDark ? /^(?!.*dark)/ : /dark/);
});
