import './worker-environments.mjs';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const python = path.join(root, '.nimi/local/python', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const profile = path.join(root, '.nimi/local/test-user');
mkdirSync(profile, { recursive: true });
const result = spawnSync(python, ['-m', 'pytest', 'test', ...process.argv.slice(2)], {
  cwd: root, stdio: 'inherit', env: { ...process.env, HOME: profile, USERPROFILE: profile, PYTHONUTF8: '1' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
