import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = path.join(root, '.nimi', 'local');
const windows = process.platform === 'win32';
const bin = windows ? 'Scripts' : 'bin';
const exe = windows ? '.exe' : '';
const python = name => path.join(local, name, bin, 'python' + exe);
const tools = path.join(local, 'python-tools');
const workers = [
  { name: 'pdfmath-worker', environment: 'python', mode: 'fast' },
  { name: 'pdfmath-precise', environment: 'precise-python', mode: 'precise' },
];

function run(command, args) {
  execFileSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
}

if (workers.some(worker => !existsSync(python(worker.environment)))) {
  const uv = path.join(tools, bin, 'uv' + exe);
  if (!existsSync(uv)) {
    run(windows ? 'python' : 'python3', ['-m', 'venv', tools]);
    run(python('python-tools'), ['-m', 'pip', 'install', 'uv==0.12.22']);
  }
  run(uv, ['run', '--no-project', '--python', '3.12.12', 'python', 'scripts/setup-python.py']);
}

export function bundleWorkers(stagingRoot) {
  const resources = [];
  for (const { name, environment, mode } of workers) {
    const interpreter = python(environment);
    run(interpreter, ['-m', 'pip', 'install', 'pyinstaller==6.22.3']);
    const output = path.join(stagingRoot, name);
    mkdirSync(output);
    run(interpreter, [
      '-m', 'PyInstaller', '--onefile', '--noconfirm', '--name', name,
      '--paths', root, '--distpath', output, '--workpath', path.join(stagingRoot, 'work'),
      '--specpath', stagingRoot, '--collect-data', 'babeldoc', '--collect-data', 'pdfminer',
      '--copy-metadata', 'babeldoc', '--exclude-module', 'gradio',
      // bitstring selects its storage backend through importlib at runtime.
      ...(mode === 'precise'
        ? ['--exclude-module', 'pdf2zh.high_level', '--collect-submodules', 'bitstring']
        : ['--exclude-module', 'pdf2zh.nimi_precise']),
      'scripts/worker-entry.py',
    ]);
    resources.push(output);
  }
  return resources;
}

export function checkWorkers(resourcesRoot) {
  for (const { name, mode } of workers) {
    run(path.join(resourcesRoot, name, name + exe), ['--check', mode]);
  }
}
