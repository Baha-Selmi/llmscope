import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
for (const d of ['../dist', '../public']) rmSync(fileURLToPath(new URL(d, import.meta.url)), { recursive: true, force: true });
