import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installed, locked, modelSelection, privateDir, root, runQmd, version } from './qmd.mjs';

const entry = fileURLToPath(new URL('./memory.mjs', import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--db' || !args[1])) {
  console.error('Usage: node install.mjs [--db ABSOLUTE_PATH]');
  process.exit(2);
}
const db = args[1] ?? join(dirname(entry), 'local', 'memory.sqlite');
function checked(command, argv, timeout, name) {
  const result = spawnSync(command, argv, { stdio: 'inherit', timeout, killSignal: 'SIGKILL' });
  if (result.status !== 0) throw Error(`${name} failed${result.error?.code === 'ETIMEDOUT' ? ' before the timeout' : ''}.`);
}
process.umask(0o077);
try {
  const selection = modelSelection();
  const unavailable = selection.filter(model => model.custom && !model.ready);
  if (unavailable.length) throw Error(`Use readable regular GGUF files for ${unavailable.map(model => model.variable).join(', ')}.`);
  privateDir(dirname(root.replace(/\/$/, '')));
  privateDir(root);
  locked(join(root, 'install.lock'), () => {
    if (!installed()) {
      checked('npm', ['install', '--prefix', root, '--no-save', '--no-audit', '--no-fund', `@tobilu/qmd@${version}`], 180_000, 'QMD package installation');
    }
    if (!installed()) throw Error('The installed QMD package does not match the expected version.');
    if (selection.some(model => !model.ready)) {
      privateDir(join(root, 'cache'));
      runQmd(['pull'], { config: privateDir(join(root, 'config')), timeout: 900_000, pull: true, selection });
    }
    if (modelSelection().some(model => !model.ready)) throw Error('QMD model provisioning is incomplete.');
    runQmd(['--version'], { config: privateDir(join(root, 'config')), timeout: 15_000 });
    console.log(`QMD ${version} and all three local models are ready.`);
    checked(process.execPath, [entry, 'init', '--db', db], 15_000, 'Memory database initialization');
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
