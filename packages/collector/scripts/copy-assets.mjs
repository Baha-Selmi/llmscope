// Copies the bundled pricing table and the built dashboard into the publishable package.
import { cpSync, existsSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
cpSync(here('../src/pricing.json'), here('../dist/pricing.json'));
const dash = here('../../../apps/dashboard/dist');
if (existsSync(dash)) {
  cpSync(dash, here('../public'), { recursive: true });
  console.log('copied dashboard -> packages/collector/public');
} else {
  console.warn('dashboard dist not found; build @llmscope/dashboard first to bundle the UI');
}
// npm shows the package README; ship the repo README and license with the package.
for (const f of ['README.md', 'LICENSE']) {
  const src = here(`../../../${f}`);
  if (existsSync(src)) cpSync(src, here(`../${f}`));
}
try { chmodSync(here('../dist/cli.js'), 0o755); } catch { /* windows */ }
