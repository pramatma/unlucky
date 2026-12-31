// Copies the built library into docs/, which GitHub Pages serves as it is.
import { cpSync, rmSync } from 'node:fs';

const from = new URL('../dist/', import.meta.url);
const to = new URL('../docs/lib/', import.meta.url);
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true, filter: (path) => !path.endsWith('.d.ts') });
