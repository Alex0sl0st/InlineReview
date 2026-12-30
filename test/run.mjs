// Cursor terminals start with a lower-case drive letter, which makes Vitest load itself twice.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const upperDrive = (p) => p.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const root = upperDrive(fileURLToPath(new URL('..', import.meta.url)));
const vitest = upperDrive(fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)));
const { status } = spawnSync(process.execPath, [vitest, 'run', '--dir', 'test', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
process.exit(status ?? 1);
