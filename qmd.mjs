import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail, fields, hash, number, objectSchema, stringSchema, integerSchema, text } from './contract.mjs';

export const version = '2.8.3';
export const root = fileURLToPath(new URL('./local/qmd/', import.meta.url));
const cache = join(root, 'cache');
const modelDir = join(cache, 'qmd', 'models');
const qmd = join(root, 'node_modules', '@tobilu', 'qmd', 'dist', 'cli', 'qmd.js');
const models = {
  QMD_EMBED_MODEL: ['hf_ggml-org_embeddinggemma-300M-Q8_0.gguf', 333590944],
  QMD_GENERATE_MODEL: ['hf_tobil_qmd-query-expansion-1.7B-q4_k_m.gguf', 1282438912],
  QMD_RERANK_MODEL: ['hf_ggml-org_qwen3-reranker-0.6b-q8_0.gguf', 639153184],
};
export const semanticSchema = objectSchema({ query: stringSchema(200), limit: integerSchema(1, 20) }, ['query']);
export function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.mode & 0o077 || (process.getuid && process.getuid() !== stat.uid)) {
    fail('unsafe_qmd_cache', 'Use a private QMD directory owned by the current account.');
  }
  return path;
}
export function locked(path, work) {
  try { mkdirSync(path, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') fail('qmd_busy', 'QMD is in use or was interrupted. Inspect the lock before retrying.');
    throw error;
  }
  try { return work(); } finally { rmdirSync(path); }
}
export function modelSelection(env = process.env) {
  return Object.entries(models).map(([variable, [file, minimum]]) => {
    const override = env[variable];
    if (override !== undefined && (!isAbsolute(override) || !override.endsWith('.gguf'))) {
      fail('qmd_model_config', `Set ${variable} to an absolute .gguf file path, or unset it to use the default.`);
    }
    const path = override ?? join(modelDir, file);
    let fd;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd, { bigint: true });
      const magic = Buffer.alloc(4);
      if (stat.isFile() && stat.size >= (override === undefined ? minimum : 24) &&
          readSync(fd, magic, 0, 4, 0) === 4 && magic.toString() === 'GGUF') {
        return { variable, path, custom: override !== undefined, ready: true,
          identity: [path, ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)] };
      }
    } catch { /* Report readiness without revealing local model paths. */ }
    finally { if (fd !== undefined) closeSync(fd); }
    return { variable, path, custom: override !== undefined, ready: false };
  });
}
export function modelStatus(args) {
  fields(args, []);
  return { engine: 'qmd', version, installed: installed(),
    models: modelSelection().map(({ variable, custom, ready }) => ({ variable, selection: custom ? 'custom' : 'default', file_ready: ready })),
    configuration: 'Set any listed variable in the server environment to an absolute local GGUF file path and reconnect. Unset it to return to the default. The operator controls model changes.' };
}
export function modelIndex(id, selection) {
  if (!selection.some(model => model.custom)) return `memory-${id}`;
  return `memory-${id}-${hash(selection.map(({ variable, identity }) => [variable, identity])).slice(0, 24)}`;
}
export function installed() {
  try { return JSON.parse(readFileSync(join(root, 'node_modules', '@tobilu', 'qmd', 'package.json'), 'utf8')).version === version; }
  catch { return false; }
}
export function runQmd(args, { config, index, timeout, pull = false, selection = modelSelection() }) {
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME, LANG: 'en_US.UTF-8',
    QMD_CONFIG_DIR: config, XDG_CACHE_HOME: cache, GGML_METAL_NO_RESIDENCY: '1',
    ...Object.fromEntries(selection.filter(model => !pull || model.custom).map(({ variable, path }) => [variable, path])) };
  const result = spawnSync(process.execPath, [qmd, ...(index ? ['--index', index] : []), ...args], {
    cwd: root, env, timeout, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, encoding: 'utf8',
    stdio: pull ? 'inherit' : ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) fail('qmd_failed', `QMD could not complete ${args[0]}${result.error?.code === 'ETIMEDOUT' ? ' before the timeout' : ''}.`);
  return result.stdout;
}
function readStamp(path) {
  try { return readFileSync(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
}
function revisionStamp(rows) { return hash(rows); }
function projectCorpus(rows, corpus) {
  const files = new Map(rows.map(row => [`node-${row.id}.md`, row]));
  for (const filename of readdirSync(corpus)) {
    if (!/^node-[a-z0-9][a-z0-9_-]{0,79}\.md$/.test(filename)) fail('unsafe_qmd_cache', 'The derived QMD corpus contains an unexpected file.');
    const path = join(corpus, filename);
    if (!lstatSync(path).isFile()) fail('unsafe_qmd_cache', 'The derived QMD corpus contains a non-regular file.');
    if (!files.has(filename)) unlinkSync(path);
  }
  for (const [filename, row] of files) {
    const content = `# ${row.title}\n\n${[row.kind, row.assertion, row.body, row.applicability].filter(Boolean).join('\n\n')}\n`;
    const target = join(corpus, filename);
    if (readStamp(target) !== content) writeFileSync(target, content, { mode: 0o600 });
  }
}
export function semantic(store, args) {
  fields(args, ['query', 'limit']);
  const query = text(args.query, 'query', 200, true).trim();
  const limit = number(args.limit === undefined ? 10 : args.limit, 'limit', 1, 20);
  const selection = modelSelection();
  if (!installed() || selection.some(model => !model.ready)) {
    fail('qmd_unavailable', 'Inspect memory_qmd_status. Run node install.mjs for missing defaults or set a readable local GGUF file for each custom model. Literal search remains available.');
  }
  const id = store.state.store_id;
  if (!/^[a-f0-9-]{36}$/.test(id)) fail('wrong_store', 'Invalid Memory collection identity.');
  const dir = privateDir(join(privateDir(join(root, 'collections')), id));
  const index = modelIndex(id, selection);
  const stamp = join(dir, selection.some(model => model.custom) ? `${index}.revision` : 'revision');
  return locked(join(dir, 'lock'), () => {
    const rows = store.graph.semanticRows();
    if (!rows.length && !readStamp(stamp)) return { engine: 'qmd', hits: [] };
    const config = privateDir(join(dir, 'config'));
    const corpus = privateDir(join(dir, 'corpus'));
    const revision = revisionStamp(rows);
    const indexFile = join(cache, 'qmd', `${index}.sqlite`);
    const run = (args, timeout) => runQmd(args, { config, index, timeout, selection });
    if (readStamp(stamp) !== revision) {
      try { unlinkSync(stamp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      projectCorpus(rows, corpus);
      // Store a single private QMD collection. JSON string quoting is valid YAML.
      writeFileSync(join(config, `${index}.yml`), `collections:\n  memory:\n    path: ${JSON.stringify(corpus)}\n    pattern: "node-*.md"\n`, { mode: 0o600 });
      run(['update'], 60_000);
      if (rows.length) run(['embed', '-c', 'memory'], 180_000);
      writeFileSync(`${stamp}.next`, revision, { mode: 0o600 });
      renameSync(`${stamp}.next`, stamp);
    } else {
      try { lstatSync(indexFile); } catch { unlinkSync(stamp); fail('qmd_failed', 'Retry to rebuild the missing QMD index.'); }
    }
    if (!rows.length) return { engine: 'qmd', hits: [] };
    const raw = run(['query', `expand: ${query}`, '-c', 'memory', '-n', String(limit), '--format', 'json'], 90_000);
    let ranked;
    try { ranked = JSON.parse(raw); } catch { fail('qmd_failed', 'QMD returned an unreadable result.'); }
    if (!Array.isArray(ranked)) fail('qmd_failed', 'QMD returned an unexpected result.');
    if (revisionStamp(store.graph.semanticRows()) !== revision) fail('conflict', 'Knowledge changed during retrieval. Run the search again.');
    const byPath = new Map(rows.map(({ id, revision, kind, title, assertion, source }) =>
      [`qmd://memory/node-${id}.md?index=${index}`, { id, revision, kind, title, assertion, source }]));
    const hits = [];
    const seen = new Set();
    for (const match of ranked) {
      const row = byPath.get(match?.file);
      if (!row || seen.has(row.id)) continue;
      seen.add(row.id);
      hits.push({ ...row, score: match.score });
    }
    return { engine: 'qmd', hits: hits.slice(0, limit) };
  });
}
