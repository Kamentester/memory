import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseScope } from './work.mjs';

const entry = fileURLToPath(new URL('./memory.mjs', import.meta.url));
const usage = 'Usage: node operator-client.mjs --db ABSOLUTE_PATH --scope PROJECT/BRANCH <setup|voice chat|voice draft|edit-voice chat|edit-voice draft|coach TASK EVENT [OBSERVATION ...]|edit-coaching|dismiss-tip ID|restore-tip ID|review ABSOLUTE_FILE>';
const writeCommands = new Set(['setup', 'edit-voice', 'edit-coaching', 'dismiss-tip', 'restore-tip', 'review']);
const cap = 128 * 1024;
const visible = value => JSON.stringify(value, null, 2).replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
  c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// The reference UI uses the same MCP transport as an external client.
async function connect({ db, scope }, admin = false) {
  const child = spawn(process.execPath, [entry, 'mcp', '--db', db, '--scope', scope, ...(admin ? ['--operator'] : [])],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const reader = createInterface({ input: child.stdout });
  const lines = reader[Symbol.asyncIterator]();
  const closed = new Promise(resolve => child.once('close', resolve));
  let failure;
  child.on('error', e => { failure = e; });
  child.stdin.on('error', e => { failure = e; });
  async function close() {
    reader.close();
    child.stdin.end();
    const stop = setTimeout(() => child.kill(), 500);
    try { await closed; } finally { clearTimeout(stop); }
  }
  let sequence = 0;
  async function request(method, params) {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const timer = setTimeout(() => child.kill(), 12000);
    try {
      const { done, value } = await lines.next();
      if (done) throw failure ?? new Error('The MCP connection ended before replying.');
      const reply = JSON.parse(value);
      if (reply.id !== id || !reply.result) throw new Error('The MCP request did not return a valid result.');
      return reply.result;
    } finally { clearTimeout(timer); }
  }
  try {
    await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'memory-reference-operator', version: '1' } });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  } catch (e) { await close(); throw e; }
  return { close, async call(name, args = {}) {
    const result = await request('tools/call', { name, arguments: args });
    const data = result.structuredContent ?? JSON.parse(result.content[0].text);
    if (result.isError) throw new Error(`${data.error.code}: ${data.error.message}`);
    return data;
  } };
}

async function reviewFromFile(path) {
  if (!path || !isAbsolute(path)) throw new Error('Supply an absolute review file path.');
  const file = await open(path, 'r');
  try {
    if (!(await file.stat()).isFile()) throw new Error('Supply a regular review file.');
    const buffer = Buffer.alloc(cap + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > cap) throw new Error('Review file exceeds 128 KiB.');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset)));
  } finally { await file.close(); }
}

export async function runOperatorUI(config, { ask, show }) {
  const { db, scope, command, args = [] } = config;
  const valid = isAbsolute(db ?? '') && scope && args.length === ({ setup: 0, voice: 1, 'edit-voice': 1, 'edit-coaching': 0, 'dismiss-tip': 1, 'restore-tip': 1, review: 1 }[command] ?? -1);
  if (!valid && !(command === 'coach' && isAbsolute(db ?? '') && scope && args.length >= 2 && args.length <= 6)) throw new Error(usage);
  parseScope(scope);
  const reader = await connect(config);
  const display = value => show(visible(value));
  try {
    if (command === 'voice') return display(await reader.call('session_profile', { action: 'voice', use: args[0] }));
    if (command === 'coach') {
      const [id, event, ...observations] = args;
      return display(await reader.call('work_coach', { id, event, observations }));
    }
    const status = await reader.call('memory_status');
    async function approve(review) {
      if (review?.scope !== status.scope || review?.store_id !== status.store_id || !/^[a-f0-9]{64}$/.test(review?.approval_id ?? '')) {
        throw new Error('The review does not match the current collection and scope.');
      }
      display(review);
      const answer = await ask('To commit this exact review, type its approval ID. Press Enter to leave without changes: ');
      if (answer.trim() !== review.approval_id) { show('No changes saved.'); return; }
      const operator = await connect(config, true);
      try { display(await operator.call('memory_commit', { review, approved_id: answer.trim() })); }
      finally { await operator.close(); }
    }
    if (command === 'review') return await approve(await reviewFromFile(args[0]));
    const profile = await reader.call('session_profile', { action: 'read' });
    const payload = { expected_revision: profile.revision, confirmation: 'The operator reviewed this preference change in the reference MCP client.' };
    if (command === 'dismiss-tip') payload.dismiss = args[0];
    if (command === 'restore-tip') payload.restore = args[0];
    if (command === 'edit-coaching') {
      const mode = (await ask(`Coaching is ${profile.coaching}. Choose off, occasional, guided, or Enter to keep it: `)).trim();
      if (!mode) return show('No changes saved.');
      payload.coaching = mode;
    }
    if (command === 'setup') {
      const setup = await reader.call('session_profile', { action: 'setup' });
      if (setup.action !== 'offer_setup') return show('Setup has already been completed or skipped. Use edit-voice to change a voice setting.');
      show(setup.example);
      display(setup.samples);
      const mode = (await ask('Coaching: off, occasional, guided, or skip setup? [Enter leaves settings unchanged] ')).trim();
      if (!mode) return show('No changes saved.');
      if (mode === 'skip') payload.onboarding = 'skipped';
      else {
        if (!setup.coaching_options.includes(mode)) throw new Error('Choose a listed coaching mode.');
        const preset = (await ask('Chat voice: direct, warm, or Enter for no preset: ')).trim();
        if (preset && !Object.hasOwn(setup.samples, preset)) throw new Error('Choose a listed chat voice.');
        const style = (await ask('Describe any chat style preferences, or press Enter: ')).trim();
        payload.onboarding = 'complete';
        payload.coaching = mode;
        if (preset || style) payload.chat = { ...(preset ? { preset } : {}), ...(style ? { style } : {}) };
      }
    }
    if (command === 'edit-voice') {
      const [use] = args;
      if (!['chat', 'draft'].includes(use)) throw new Error('Choose chat or draft voice.');
      display(await reader.call('session_profile', { action: 'voice', use }));
      const style = (await ask('Enter a replacement style, type clear to remove it, or press Enter to keep it: ')).trim();
      if (!style) return show('No changes saved.');
      if (style === 'clear') payload[use] = null;
      else if (use === 'chat') payload.chat = { ...(profile.chat?.preset ? { preset: profile.chat.preset } : {}), style };
      else {
        show('Use only excerpts approved for local retention. Leave blank to save no sample in that slot.');
        const examples = [(await ask('Sample 1: ')).trim(), (await ask('Sample 2: ')).trim()].filter(Boolean);
        payload.draft = { style, examples };
      }
    }
    return await approve(await reader.call('memory_prepare', { operation: 'session-profile', payload }));
  } finally { await reader.close(); }
}

if (process.argv[1] === entry.replace(/memory\.mjs$/, 'operator-client.mjs')) {
  const [dbFlag, db, scopeFlag, scope, command, ...args] = process.argv.slice(2);
  let keyboard;
  try {
    if (dbFlag !== '--db' || scopeFlag !== '--scope') throw new Error(usage);
    if (writeCommands.has(command) && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new Error('Operator review requires an interactive, operator-controlled terminal.');
    keyboard = createInterface({ input: process.stdin, output: process.stdout });
    const controller = new AbortController();
    keyboard.once('close', () => controller.abort());
    await runOperatorUI({ db, scope, command, args }, {
      ask: question => keyboard.question(question, { signal: controller.signal }), show: line => process.stdout.write(line + '\n'),
    });
  } catch (error) { process.stderr.write(visible(error.message) + '\n'); process.exitCode = 1; }
  finally { keyboard?.close(); }
}
