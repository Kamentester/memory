import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { runOperatorUI } from './operator-client.mjs';
import { modelIndex, modelSelection } from './qmd.mjs';

const entry = fileURLToPath(new URL('./memory.mjs', import.meta.url));
const node = process.execPath;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'memory-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir };
  return { env, db: join(dir, 'default.sqlite'), other: join(dir, 'other.sqlite') };
}
function cli(f, db, args, input) {
  const result = spawnSync(node, [entry, ...args, '--db', db], {
    env: f.env, encoding: 'utf8', timeout: 3000, input: input === undefined ? undefined : JSON.stringify(input),
  });
  assert.ifError(result.error);
  assert.ok(result.stdout, result.stderr);
  return { exit_code: result.status, ...JSON.parse(result.stdout) };
}
function ok(f, db, args, input) {
  const { exit_code, ...value } = cli(f, db, args, input);
  assert.equal(exit_code, 0, JSON.stringify(value));
  return value;
}
const create = (title = 'Riverside launch') => ({ id: 'launch', expected_revision: 0,
  title, body: 'Use the riverside entrance.', source: 'fixture:handover/2' });

test('backup recovers committed WAL data and preserves an existing destination', t => {
  const f = fixture(t);
  const original = ok(f, f.db, ['init']);
  const writer = new DatabaseSync(f.db);
  t.after(() => writer.close());
  assert.equal(writer.prepare('PRAGMA journal_mode=WAL').get().journal_mode, 'wal');
  writer.exec('PRAGMA wal_autocheckpoint=0;');
  writer.exec('BEGIN');
  writer.prepare('SELECT store_id FROM memory_meta').get();
  const plan = ok(f, f.db, ['plan'], create());
  ok(f, f.db, ['apply', plan.plan_id], plan);
  assert.ok(statSync(`${f.db}-wal`).size > 32);

  const result = ok(f, f.db, ['backup', f.other]);
  assert.equal(result.store_id, original.store_id);
  assert.equal(result.backed_up, true);
  assert.equal(statSync(f.other).mode & 0o777, 0o600);
  assert.equal(statSync(f.other).nlink, 1);
  assert.deepEqual(ok(f, f.other, ['open', 'launch']), ok(f, f.db, ['open', 'launch']));
  const before = readFileSync(f.other);
  assert.equal(cli(f, f.db, ['backup', f.other]).error.code, 'backup_exists');
  assert.equal(cli(f, f.db, ['backup', f.db]).error.code, 'backup_exists');
  assert.deepEqual(readFileSync(f.other), before);
  assert.equal(cli(f, f.db, ['backup', f.other, '--scope', 'test/main']).error.code, 'invalid_input');
});
test('QMD model roles take independent local overrides without exposing paths or reusing their index', t => {
  const f = fixture(t);
  const role = 'QMD_EMBED_MODEL';
  const model = join(f.env.HOME, 'local model.gguf');
  const fixtureModel = Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(32)]);
  writeFileSync(model, fixtureModel);
  f.env[role] = model;
  ok(f, f.db, ['init']);
  const status = ok(f, f.db, ['call', 'memory_qmd_status'], {});
  assert.deepEqual(status.models.find(item => item.variable === role), { variable: role, selection: 'custom', file_ready: true });
  assert.equal(status.models.filter(item => item.selection === 'default').length, 2);
  assert.ok(!JSON.stringify(status).includes(model));
  const selection = modelSelection(f.env);
  const index = modelIndex('test', selection);
  assert.notEqual(index, modelIndex('test', modelSelection({})));
  assert.equal(index, modelIndex('test', modelSelection(f.env)));
  writeFileSync(model, Buffer.concat([fixtureModel, Buffer.from('updated')]));
  assert.notEqual(index, modelIndex('test', modelSelection(f.env)));
  writeFileSync(model, 'not a model');
  assert.equal(ok(f, f.db, ['call', 'memory_qmd_status'], {}).models[0].file_ready, false);
  assert.equal(cli(f, f.db, ['call', 'memory_semantic_search'], { query: 'launch' }).error.code, 'qmd_unavailable');
  f.env[role] = 'relative.gguf';
  assert.equal(cli(f, f.db, ['call', 'memory_qmd_status'], {}).error.code, 'qmd_model_config');
  assert.deepEqual(ok(f, f.db, ['search', 'launch']).hits, []);
});
test('CLI isolates collections, preserves sources and revisions, and rejects stale or altered plans', t => {
  const f = fixture(t);
  assert.equal(ok(f, f.db, ['init']).initialized, true);
  assert.equal(ok(f, f.db, ['init']).initialized, false);
  assert.equal(statSync(f.db).mode & 0o077, 0);
  ok(f, f.other, ['init']);
  const plan = ok(f, f.db, ['plan'], create());
  const competitor = ok(f, f.db, ['plan'], create('South entrance'));
  assert.equal(plan.before, null);
  assert.equal(ok(f, f.db, ['search', 'riverside']).hits.length, 0);
  assert.equal(cli(f, f.other, ['apply', plan.plan_id], plan).error.code, 'wrong_store');
  assert.equal(cli(f, f.db, ['apply', plan.plan_id], { ...plan,
    change: { ...plan.change, body: 'Modified after review.' } }).error.code, 'plan_mismatch');
  assert.equal(ok(f, f.db, ['apply', plan.plan_id], plan).revision, 1);
  assert.equal(ok(f, f.db, ['apply', plan.plan_id], plan).already_applied, true);
  assert.equal(cli(f, f.db, ['apply', competitor.plan_id], competitor).error.code, 'conflict');
  assert.deepEqual(ok(f, f.db, ['search', 'RIVERSIDE']).hits,
    [{ id: 'launch', revision: 1, kind: 'observation', title: 'Riverside launch', assertion: 'Riverside launch', source: 'fixture:handover/2' }]);
  assert.equal(ok(f, f.other, ['search', 'riverside']).hits.length, 0);
  assert.equal(cli(f, f.other, ['open', 'launch']).error.code, 'not_found');
  assert.equal(ok(f, f.db, ['open', 'launch']).body, 'Use the riverside entrance.');
  const retirement = ok(f, f.db, ['plan'], { id: 'launch', expected_revision: 1, action: 'retire' });
  assert.equal(ok(f, f.db, ['apply', retirement.plan_id], retirement).revision, 2);
  assert.equal(cli(f, f.db, ['open', 'launch']).error.code, 'not_found');
  assert.equal(ok(f, f.db, ['open', 'launch', '1']).source, 'fixture:handover/2');
});

test('simultaneous local writers produce a single revision for competing plans', { timeout: 8000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const proposals = [create(), create('South entrance')];
  const plans = proposals.map(change => ok(f, f.db, ['plan'], change));
  async function apply(plan) {
    const p = spawn(node, [entry, 'apply', plan.plan_id, '--db', f.db], { env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
    t.after(() => p.kill());
    const chunks = [];
    p.stdout.on('data', chunk => chunks.push(chunk));
    p.stdin.end(JSON.stringify(plan));
    const status = await new Promise((resolve, reject) => { p.once('error', reject); p.once('close', resolve); });
    return { status, ...JSON.parse(Buffer.concat(chunks).toString()) };
  }
  const results = await Promise.all(plans.map(apply));
  assert.deepEqual(results.map(r => r.status).sort(), [0, 2]);
  assert.equal(results.find(r => r.status === 2).error.code, 'conflict');
  assert.equal(ok(f, f.db, ['open', 'launch']).revision, 1);
});

test('MCP stdio opens the CLI store and can propose changes without committing them', { timeout: 8000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const fixturePlan = ok(f, f.db, ['plan'], create());
  ok(f, f.db, ['apply', fixturePlan.plan_id], fixturePlan);
  ok(f, f.db, ['call', 'work_task', '--scope', 'default/main', '--working-write'], {
    action: 'add', id: 'site-check', title: 'Check site', goal: 'Verify access.',
    stages: [{ id: 'verify', acceptance: 'A live check confirms site access.', check: 'live-access' }],
  });
  const p = spawn(node, [entry, 'mcp', '--db', f.db], { env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => p.kill());
  let stderr = '';
  p.stderr.on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params) {
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const { value, done } = await lines.next();
    assert.equal(done, false, stderr);
    const response = JSON.parse(value);
    assert.equal(response.id, id);
    return response;
  }
  const init = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-11-25');
  assert.match(init.result.instructions, /work_followup/);
  p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const tools = (await request('tools/list')).result.tools;
  for (const name of ['memory_search', 'memory_open', 'memory_plan', 'memory_related', 'work_recover', 'work_workflow', 'working_rule', 'work_briefing', 'work_context', 'work_playbook', 'session_profile', 'work_coach', 'reasoning']) {
    assert.ok(tools.some(tool => tool.name === name));
  }
  assert.ok(tools.find(tool => tool.name === 'work_note').annotations.readOnlyHint);
  const call = async (name, args) => (await request('tools/call', { name, arguments: args })).result;
  const read = await call('memory_open', { id: 'launch', revision: 1 });
  assert.equal(read.structuredContent.source, 'fixture:handover/2');
  const search = await call('memory_search', { query: 'entrance' });
  assert.equal(search.structuredContent.hits[0].revision, 1);
  assert.equal((await call('memory_open', { id: 'launch', db: f.other })).isError, true);
  assert.equal((await call('memory_apply', {})).isError, true);
  assert.equal((await call('work_receipt', {})).isError, true);
  assert.equal((await call('workflow_apply', {})).isError, true);
  assert.equal((await call('work_task', { action: 'add', id: 'forbidden' })).isError, true);
  const recovery = await call('work_recover', {});
  assert.equal(recovery.structuredContent.hits[0].id, 'site-check');
  const brief = await call('work_briefing', { id: 'site-check', event: 'start' });
  assert.equal(brief.structuredContent.advice.kind, 'required-check');
  const context = (await call('work_context', { id: 'site-check', event: 'start' })).structuredContent;
  assert.equal(context.recommendation.kind, 'required-check');
  assert.ok(Buffer.byteLength(JSON.stringify(context)) <= 4096);
  assert.equal(context.defaults.length, 3);
  assert.equal((await call('guidance_set', {})).isError, true);
  assert.equal((await call('profile_set', {})).isError, true);
  assert.equal((await call('session_profile', { action: 'setup' })).structuredContent.action, 'offer_setup');
  assert.equal((await call('work_coach', { id: 'site-check', event: 'start',
    observations: ['independent-judgment'], seen_brief: context.brief_id })).structuredContent.action, 'quiet');
  assert.equal(brief.structuredContent.advice.check, 'live-access');
  assert.equal((await call('work_briefing', { id: 'site-check', event: 'start', seen_brief: brief.structuredContent.brief_id })).structuredContent.action, 'quiet');
  assert.equal((await call('rule_set', {})).isError, true);
  const proposed = (await call('memory_plan', { ...create('West entrance'), expected_revision: 1 })).structuredContent;
  assert.equal(proposed.before.title, 'Riverside launch');
  assert.equal(ok(f, f.db, ['open', 'launch']).revision, 1);
  assert.equal(ok(f, f.db, ['apply', proposed.plan_id], proposed).revision, 2);
  p.stdin.end();
  assert.equal(await new Promise(resolve => p.once('close', resolve)), 0);
});

const invoke = (f, command, payload, flags = [], checked = true) =>
  (checked ? ok : cli)(f, f.db, ['call', command, ...flags], payload);
const apply = (f, plan) => ok(f, f.db, ['apply', plan.plan_id], plan);
const workFlags = ['--scope', 'yard/main', '--working-write'];
const otherScope = ['--scope', 'yard/experiment'];

test('typed assertions and relationship evidence track exact endpoint revisions', t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const doctrine = { ...create(), id: 'governance', kind: 'doctrine', title: 'Confirm the recorded gate',
    assertion: 'Each site opens after approval from the registered owner.', body: 'Use the current signed approval.',
    source: 'fixture:handbook/4', authority: 'fixture:delegate-register/1', applicability: 'Use for managed sites.', space: 'facts' };
  const principle = { ...create(), id: 'second-check', kind: 'principle', title: 'Check the record',
    assertion: 'A site opening has a second reviewer.', source: 'fixture:handbook/9', authority: 'fixture:handbook/4' };
  const plan = args => invoke(f, 'memory_plan', args);
  apply(f, plan(doctrine));
  apply(f, plan(principle));
  assert.equal(invoke(f, 'memory_search', { query: 'site', kind: 'doctrine' }).hits[0].assertion, doctrine.assertion);
  assert.equal(invoke(f, 'memory_open', { id: doctrine.id }).authority, doctrine.authority);
  const db = new DatabaseSync(f.db, { readOnly: true });
  try {
    const rows = db.prepare('SELECT id, kind, assertion FROM nodes ORDER BY id').all().map(row => ({ ...row }));
    assert.deepEqual(rows, [doctrine, principle].map(({ id, kind, assertion }) => ({ id, kind, assertion })));
  } finally { db.close(); }
  assert.equal(invoke(f, 'memory_plan', { ...doctrine, id: 'bad', assertion: 'First line\nSecond line' }, [], false).error.code, 'invalid_input');
  const link = { id: 'second-check-supports', expected_revision: 0, type: 'supports', from: principle.id, from_revision: 1,
    to: doctrine.id, to_revision: 1, reason: 'The second check verifies the approval.', source: 'fixture:handbook/9' };
  const linkPlan = invoke(f, 'memory_edge_plan', link);
  const stalePlan = invoke(f, 'memory_edge_plan', { ...link, id: 'competing-link' });
  apply(f, linkPlan);
  const hits = invoke(f, 'memory_related', { id: doctrine.id, type: 'supports', direction: 'in' }).hits;
  assert.equal(hits[0].from_id, principle.id);
  assert.equal(hits[0].from_revision, 1);
  assert.equal(hits[0].stale, false);
  apply(f, plan({ ...principle, body: 'Record who checked the decision.', expected_revision: 1 }));
  assert.equal(cli(f, f.db, ['apply', stalePlan.plan_id], stalePlan).error.code, 'endpoint_changed');
  assert.deepEqual(invoke(f, 'memory_related', { id: doctrine.id }).hits, []);
  assert.equal(invoke(f, 'memory_related', { id: doctrine.id, include_stale: true }).hits[0].stale, true);
  assert.equal(invoke(f, 'memory_edge_open', { id: link.id, revision: 1 }).source, link.source);
});

test('scoped tasks and checkpoints recover across processes with guarded stage evidence', { timeout: 18000 }, t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const task = (action, args, flags = workFlags, checked = true) => invoke(f, 'work_task', { action, id: 'check-gate', ...args }, flags, checked);
  const note = (action, args, checked = true) => invoke(f, 'work_note', { action, id: 'checkpoint-check-gate', ...args }, workFlags, checked);
  const resume = () => invoke(f, 'work_recover', { id: 'check-gate' }, workFlags);
  const receipt = (revision, success) => ok(f, f.db, ['receipt', '--scope', 'yard/main'], {
    id: 'check-gate', expected_revision: revision, stage: 'verify', check: 'live-check', success, evidence: success ? 'Fixture accepted' : 'Fixture failed',
  });
  task('add', { title: 'Check gate', goal: 'Verify the site gate',
    stages: [{ id: 'verify', acceptance: 'A new process reads the expected gate.', check: 'live-check' }] });
  const checkpoint = { expected_revision: 0, task_revision: 1, task_id: 'check-gate', kind: 'checkpoint',
    body: 'Goal: verify the gate. Next step: inspect the active gate.' };
  note('put', checkpoint);
  assert.equal(note('put', checkpoint, false).error.code, 'conflict');
  assert.equal(resume().checkpoint_status, 'current');
  assert.equal(resume().action, 'inspect_live_state');
  assert.deepEqual(invoke(f, 'work_recover', {}, otherScope).hits, []);
  assert.equal(task('read', {}, otherScope, false).error.code, 'not_found');
  assert.equal(invoke(f, 'memory_search', { query: 'gate' }).hits.length, 0);
  const advance = { stage: 'verify', evidence: 'Reviewed receipt', expected_revision: 1 };
  assert.equal(task('advance', advance, workFlags, false).error.code, 'verification_required');
  assert.equal(receipt(1, true).attempt, 1);
  assert.equal(receipt(1, false).attempt, 2);
  assert.equal(task('advance', advance, workFlags, false).error.code, 'verification_required');
  task('wait', { expected_revision: 1, detail: 'Await a new observation.' });
  assert.equal(resume().action, 'wait');
  assert.equal(resume().checkpoint_status, 'stale');
  task('resume', { expected_revision: 2, evidence: 'Site observation arrived.' });
  assert.equal(resume().receipt, null);
  assert.equal(task('advance', { ...advance, expected_revision: 3 }, workFlags, false).error.code, 'verification_required');
  receipt(3, true);
  assert.equal(task('advance', { ...advance, expected_revision: 3 }).accepted[0].receipt.task_revision, 3);
  assert.equal(task('done', { expected_revision: 4, evidence: 'Gate matches fixture.', cleanup: 'No external resources.' }).status, 'done');
  note('archive', { expected_revision: 1 });
  assert.equal(resume().action, 'stop');
  assert.equal(resume().checkpoint, null);
});

test('a reasoning profile changes structural checks and host effort recommendations', t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const profile = join(f.env.HOME, 'reasoning.json');
  writeFileSync(profile, JSON.stringify({ name: 'review-team', stages: {
    compare: { fields: ['option', 'tradeoff'], estimate: true, effort: 'xhigh', method: 'Compare observed trade-offs.' },
  } }));
  const check = args => invoke(f, 'reasoning', args, ['--profile', profile]);
  const question = 'Which gate is ready?';
  const prepared = check({ action: 'prepare', stage: 'compare', question });
  assert.equal(prepared.method, 'Compare observed trade-offs.');
  assert.deepEqual(prepared.required, ['option', 'tradeoff', 'estimate']);
  assert.equal(prepared.profile, 'review-team');
  const record = { option: 'East', tradeoff: 'Smaller entry', estimate: {
    proposition: 'East is ready', kent: 'probable', basis: 'Latest site report',
    confidence_basis: 'Single signed report', revision_condition: 'A failed live check',
  } };
  assert.equal(check({ action: 'check', stage: 'compare', question, record }).structure_valid, true);
  delete record.estimate.confidence_basis;
  assert.match(check({ action: 'check', stage: 'compare', question, record }).issues[0], /confidence_basis/);
  assert.deepEqual(check({ action: 'effort', mode: 'auto', stage: 'compare', supported: ['low', 'high'] }),
    { mode: 'auto', requested: 'xhigh', level: 'high', host_applies: true });
  assert.equal(check({ action: 'effort', mode: 'fixed', fixed: 'low', stage: 'compare', supported: ['low', 'high'] }).level, 'low');
});

test('reviewed workflows adapt to changed user guidance and protect work evidence', { timeout: 18000 }, t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const rule = { ...create(), id: 'deployment-rule', kind: 'principle', title: 'Check access', assertion: 'Check entry with the duty owner.',
    authority: 'fixture:owner', source: 'fixture:owner/notice' };
  apply(f, ok(f, f.db, ['plan'], rule));
  const id = 'open-site';
  const task = (action, extra, pass = true) => invoke(f, 'work_task', { action, id, ...extra }, workFlags, pass);
  const context = () => invoke(f, 'work_workflow', { action: 'context', id }, workFlags);
  const gate = { id: 'verify', acceptance: 'Record a successful live access check.', check: 'live-access' };
  task('add', { title: 'Open the site', goal: 'Open the site safely.', stages: [gate] });
  const inspect = { id: 'collect', action: 'Read the current site notice.', acceptance: 'The current notice is identified.', uses: [rule.id] };
  const request = (revision, change, pass = true) => invoke(f, 'work_workflow', {
    action: 'propose', id, expected_revision: revision, rationale: 'The owner asked for a check in addition to the notice.',
    working_rules: 'Ask the duty owner before entry. Keep the live access check.', keep: 0, steps: [inspect, gate],
    sources: [{ id: rule.id, revision: 1 }], ...change,
  }, workFlags, pass);
  function bind(plan, pass = true, payload = plan) {
    return (pass ? ok : cli)(f, f.db, ['workflow-apply', plan.plan_id, '--scope', 'yard/main'], payload);
  }
  const first = request(1);
  assert.equal(context().workflow, null);
  assert.equal(bind(first, false, { ...first, change: { ...first.change, rationale: 'Modified' } }).error.code, 'plan_mismatch');
  assert.equal(bind(first).revision, 2);
  assert.equal(bind(first).already_bound, true);
  assert.equal(context().next.id, 'collect');
  assert.equal(request(2, { steps: [inspect] }, false).error.code, 'protected_gate');
  task('advance', { stage: 'collect', evidence: 'Read the signed notice.', expected_revision: 2 });
  const pending = request(3, { keep: 1, steps: [inspect, { id: 'call', action: 'Confirm the named contact.', acceptance: 'Contact confirmed.' }, gate] });
  assert.equal(pending.change.keep, 1);
  apply(f, ok(f, f.db, ['plan'], { ...rule, expected_revision: 1, assertion: 'Check entry with the site manager.' }));
  assert.equal(bind(pending, false).error.code, 'guidance_changed');
  assert.equal(context().action, 'review_plan');
  const recovered = invoke(f, 'work_recover', { id }, workFlags);
  assert.equal(recovered.action, 'review_plan');
  assert.equal(recovered.workflow_route.next, null);
  assert.equal(invoke(f, 'work_briefing', { id, event: 'recover' }, workFlags).advice.kind, 'review-workflow');
  assert.equal(task('advance', { stage: 'verify', evidence: 'Earlier check', expected_revision: 3 }, false).error.code, 'guidance_changed');
  assert.equal(request(3, { keep: 1, sources: [{ id: rule.id, revision: 2 }] }, false).error.code, 'changed_prefix');
  const fresh = request(3, { rationale: 'The current notice directs checks to the site manager.',
    working_rules: 'Ask the site manager before entry. Keep the live access check.', sources: [{ id: rule.id, revision: 2 }] });
  assert.equal(bind(fresh).revision, 4);
  assert.deepEqual(context().accepted, []);
  assert.equal(context().source_state[0].revision, 2);
  task('advance', { stage: 'collect', evidence: 'Read the updated signed notice.', expected_revision: 4 });
  const followup = { id: 'call', action: 'Confirm the named manager.', acceptance: 'Manager confirmed.' };
  const ordered = request(5, { keep: 1, rationale: 'Add contact confirmation before the live check.',
    working_rules: fresh.change.working_rules, sources: fresh.change.sources, steps: [inspect, followup, gate] });
  assert.equal(bind(ordered).revision, 6);
  assert.equal(context().accepted[0].stage, 'collect');
  assert.equal(context().next.id, 'call');
  task('advance', { stage: 'call', evidence: 'Manager confirmed the contact.', expected_revision: 6 });
  assert.equal(task('advance', { stage: 'verify', evidence: 'Claimed result.', expected_revision: 7 }, false).error.code, 'verification_required');
});

test('collaboration rules preserve a first pass and offer scoped, quiet task briefings', { timeout: 15000 }, t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const id = 'select-design';
  const set = (args, pass = true) => (pass ? ok : cli)(f, f.db, ['rule-set', '--scope', 'yard/main'], args);
  const workingRule = { action: 'confirm', id: 'first-pass', expected_revision: 0, confirmation: 'User confirmed this working rule.',
    strength: 'User forms an independent product judgement.', support: 'Give the user room to form an initial view.',
    mode: 'preserve-first-pass', events: ['start', 'change'], signals: ['product-choice'],
    intervention: 'Ask for an independent judgement.', stop_when: 'The user shares their initial view.' };
  const challenge = { ...workingRule, id: 'countercase', mode: 'challenge', priority: 8,
    intervention: 'Offer the strongest evidence against the preferred design.', stop_when: 'The user has heard the material trade-off.' };
  const task = { id, action: 'add', title: 'Select a design', goal: 'Choose a design for the next launch.' };
  invoke(f, 'work_task', task, workFlags);
  invoke(f, 'work_task', task, [...otherScope, '--working-write']);
  const brief = (extra = {}, flags = workFlags) => invoke(f, 'work_briefing', { id, event: 'start', signals: ['product-choice'], ...extra }, flags);
  assert.equal(brief().action, 'quiet');
  assert.equal(invoke(f, 'working_rule', { ...workingRule }, workFlags, false).error.code, 'invalid_input');
  set(workingRule);
  set(challenge);
  assert.equal(brief({}, otherScope).action, 'quiet');
  assert.equal(brief({ signals: ['routine'] }).action, 'quiet');
  const initial = brief();
  assert.equal(initial.advice.kind, 'preserve-first-pass');
  assert.equal(initial.advice.rule.id, 'first-pass');
  assert.equal(brief({ seen_brief: initial.brief_id }).action, 'quiet');
  const after = brief({ first_pass: 'shared', seen_brief: initial.brief_id });
  assert.equal(after.advice.kind, 'challenge');
  assert.match(after.advice.recommendation, /evidence against/);
  assert.equal(brief({ event: 'recover' }).advice.kind, 'inspect-recovery');
  assert.equal(set({ ...challenge, expected_revision: 0 }, false).error.code, 'conflict');
  set({ ...challenge, expected_revision: 1, intervention: 'Explain the trade-off in one sentence.' });
  assert.equal(brief({ first_pass: 'shared', seen_brief: after.brief_id }).advice.rule.revision, 2);
  assert.equal(invoke(f, 'working_rule', { action: 'read', id: 'countercase', revision: 1 }, workFlags).intervention, challenge.intervention);
  set({ ...challenge, id: 'other-rule' });
  assert.equal(brief({ first_pass: 'shared' }).advice.kind, 'resolve-rules');
  set({ action: 'retire', id: 'other-rule', expected_revision: 1, confirmation: 'User retired the rule.' });
  assert.equal(brief({ first_pass: 'shared' }).advice.rule.id, 'countercase');
  invoke(f, 'work_task', { action: 'wait', id, expected_revision: 1, detail: 'Await the approved scope.' }, workFlags);
  assert.equal(brief({ first_pass: 'shared' }).advice.kind, 'wait');
});

test('upgrading schema version 2 preserves collection identity and knowledge', t => {
  const f = fixture(t);
  const first = ok(f, f.db, ['init']);
  apply(f, ok(f, f.db, ['plan'], create()));
  const db = new DatabaseSync(f.db);
  try { db.exec('DROP TABLE knowledge_accounts; DROP TABLE workflow_components; DROP TABLE method_occurrences; DROP TABLE operator_receipts; DROP TABLE session_profiles; DROP TABLE adoptions; DROP TABLE collaboration_rules; PRAGMA user_version=2;'); } finally { db.close(); }
  const result = ok(f, f.db, ['init']);
  assert.equal(result.store_id, first.store_id);
  assert.equal(result.schema_version, 10);
  assert.equal(result.initialized, false);
  assert.equal(ok(f, f.db, ['open', 'launch']).revision, 1);
  assert.deepEqual(invoke(f, 'working_rule', { action: 'list' }, workFlags).rules, []);
  assert.deepEqual(invoke(f, 'work_playbook', { action: 'list' }, workFlags).adoptions, []);
});

test('tested recurring work becomes an adopted playbook without authorizing execution', { timeout: 18000 }, t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const task = (id, action, extra = {}, flags = workFlags, checked = true) => invoke(f, 'work_task', { id, action, ...extra }, flags, checked);
  const book = (action, args = {}, flags = workFlags, checked = true) => invoke(f, 'work_playbook', { action, ...args }, flags, checked);
  const scope = ['--scope', 'yard/main'];
  const signals = ['live-release'];
  const steps = [{ id: 'verify', action: 'Run the approved live release check.', acceptance: 'Live access is verified.', check: 'live-access' }];
  for (const id of ['release-east', 'release-west']) {
    task(id, 'add', { title: id, goal: 'Release to the agreed target.' });
    const proposal = invoke(f, 'work_workflow', { action: 'propose', id, expected_revision: 1,
      rationale: 'Use the agreed release method.', working_rules: 'Confirm the target before checking.', keep: 0, steps }, workFlags);
    ok(f, f.db, ['workflow-apply', proposal.plan_id, ...scope], proposal);
    ok(f, f.db, ['receipt', ...scope], { id, expected_revision: 2, stage: 'verify', check: 'live-access', success: true, evidence: 'Fixture verified.' });
    task(id, 'advance', { stage: 'verify', expected_revision: 2, evidence: 'Receipt accepted.' });
    task(id, 'done', { expected_revision: 3, evidence: 'Release verified.', cleanup: 'No scratch to retain.' });
  }
  const candidateArgs = { task_ids: ['release-east', 'release-west'], signals };
  const candidate = book('candidate', candidateArgs);
  assert.equal(candidate.action, 'review_candidate');
  assert.deepEqual(candidate.steps, steps);
  assert.equal(book('candidate', { ...candidateArgs, task_ids: ['release-east', 'release-east'] }, workFlags, false).error.code, 'invalid_input');
  const procedure = { ...create('Live release method'), kind: 'procedure', id: 'release-method', body: 'Confirm the target and run the approved live release check.' };
  apply(f, ok(f, f.db, ['plan'], procedure));
  const adoption = { action: 'adopt', kind: 'playbook', id: procedure.id, expected_revision: 0, source_revision: 1, signals,
    when: 'A release is going live.', stop_when: 'The live check has passed.', steps: candidate.steps, confirmation: 'Owner adopted this method.' };
  const set = (input, checked = true) => (checked ? ok : cli)(f, f.db, ['guidance-set', ...scope], input);
  assert.equal(set(adoption).revision, 1);
  assert.equal(set(adoption, false).error.code, 'conflict');
  assert.equal(book('candidate', candidateArgs).action, 'quiet');
  assert.deepEqual(book('list', {}, otherScope).adoptions, []);
  const id = 'release-next';
  task(id, 'add', { title: 'Release next', goal: 'Release to the next agreed target.' });
  task(id, 'add', { title: 'Release elsewhere', goal: 'Release on a different branch.' }, [...otherScope, '--working-write']);
  const context = (tags = signals, flags = workFlags, extra = {}) => invoke(f, 'work_context', { id, event: 'start', signals: tags, ...extra }, flags);
  assert.equal(context(['local-preview']).action, 'quiet');
  assert.equal(context(signals, otherScope).playbook, null);
  assert.equal(context().action, 'offer_playbook');
  const params = { id: procedure.id, task_id: id, expected_revision: 1, signals };
  const propose = () => book('propose', params);
  assert.equal(book('propose', { ...params, signals: [] }, workFlags, false).error.code, 'no_match');
  assert.equal(task(id, 'read').workflow, undefined);
  const bind = (plan, checked = true) => (checked ? ok : cli)(f, f.db, ['workflow-apply', plan.plan_id, ...scope], plan);
  const old = propose();
  set({ ...adoption, expected_revision: 1, stop_when: 'The current release check has passed.' });
  assert.equal(bind(old, false).error.code, 'guidance_changed');
  const fresh = propose();
  assert.equal(fresh.change.steps[0].check, 'live-access');
  assert.equal(invoke(f, 'work_workflow', {
    action: 'propose', id, expected_revision: 1, ...fresh.change,
    steps: fresh.change.steps.map(({ check, ...step }) => step),
  }, workFlags, false).error.code, 'protected_gate');
  assert.equal(bind(fresh).revision, 2);
  assert.equal(task(id, 'read').workflow.playbook.revision, 2);
  set({ action: 'retire', id: procedure.id, expected_revision: 2, confirmation: 'Owner retired the method.' });
  assert.equal(context().recommendation.kind, 'review-workflow');
  assert.equal(task(id, 'advance', { stage: 'verify', expected_revision: 2, evidence: 'An old result.' }, workFlags, false).error.code, 'guidance_changed');
});

test('task context reports omitted principles without loading their bodies', t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  for (let i = 0; i < 4; i++) {
    const id = `principle-${i}`;
    apply(f, ok(f, f.db, ['plan'], { ...create('Retain checks'), id, kind: 'principle',
      authority: 'fixture:owner', body: 'private detail '.repeat(500) }));
    ok(f, f.db, ['guidance-set', '--scope', 'yard/main'], { action: 'adopt', kind: 'principle', id, expected_revision: 0,
      source_revision: 1, confirmation: 'Owner adopted this principle.', when: 'A release is going live.', stop_when: 'The release is verified.', signals: ['release'] });
  }
  invoke(f, 'work_task', { action: 'add', id: 'release', title: 'Release', goal: 'Release after checks.' }, workFlags);
  const packet = invoke(f, 'work_context', { id: 'release', event: 'start', signals: ['release'] }, workFlags);
  assert.equal(packet.action, 'review_guidance');
  assert.equal(packet.principles.length, 3);
  assert.equal(packet.omitted.principles, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(packet)) <= 4096);
  assert.doesNotMatch(JSON.stringify(packet), /private detail/);
});

test('confirmed voice settings and quiet onboarding persist in their scope', t => {
  const f = fixture(t);
  const installed = ok(f, f.db, ['init']);
  const db = new DatabaseSync(f.db);
  try { db.exec('DROP TABLE knowledge_accounts; DROP TABLE workflow_components; DROP TABLE method_occurrences; DROP TABLE operator_receipts; DROP TABLE session_profiles; PRAGMA user_version=4;'); } finally { db.close(); }
  const migrated = ok(f, f.db, ['init']);
  assert.equal(migrated.store_id, installed.store_id);
  assert.equal(migrated.schema_version, 10);
  const get = (args, flags = workFlags) => invoke(f, 'session_profile', args, flags);
  const save = (args, pass = true) => (pass ? ok : cli)(f, f.db, ['profile-set', '--scope', 'yard/main'], args);
  const setup = get({ action: 'setup' });
  assert.equal(setup.action, 'offer_setup');
  assert.notEqual(setup.samples.direct, setup.samples.warm);
  const change = { expected_revision: 0, confirmation: 'Owner approved the settings.', onboarding: 'complete',
    chat: { preset: 'direct', style: 'Lead with the result.' },
    draft: { style: 'Use a welcoming tone.', examples: ['Welcome to the workshop.'] } };
  assert.equal(save({ ...change, confirmation: '' }, false).error.code, 'invalid_input');
  assert.equal(get({ action: 'read' }).revision, 0);
  assert.equal(save(change).revision, 1);
  assert.equal(save(change, false).error.code, 'conflict');
  assert.equal(get({ action: 'setup' }).action, 'quiet');
  assert.equal(get({ action: 'setup' }, otherScope).action, 'offer_setup');
  const chat = get({ action: 'voice', use: 'chat' });
  assert.deepEqual(chat.voice, change.chat);
  assert.doesNotMatch(JSON.stringify(chat), /workshop/);
  assert.deepEqual(get({ action: 'voice', use: 'draft' }).voice, change.draft);
  assert.equal(get({ action: 'voice', use: 'chat' }, otherScope).voice, null);
  save({ expected_revision: 1, confirmation: 'Owner cleared chat style.', chat: null });
  assert.equal(get({ action: 'voice', use: 'chat' }).voice, null);
  assert.deepEqual(get({ action: 'voice', use: 'chat', revision: 1 }).voice, change.chat);
  assert.equal(ok(f, f.db, ['search', 'workshop']).hits.length, 0);
});

test('coaching teaches one relevant lesson, respects direct dismissal, and yields to task state', t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const id = 'plan-work';
  const task = (action, rest = {}) => invoke(f, 'work_task', { id, action, ...rest }, workFlags);
  task('add', { title: 'Plan work', goal: 'Plan substantive work.' });
  const coach = (observations, extra = {}) => invoke(f, 'work_coach', { id, event: 'start', observations, ...extra }, workFlags);
  const save = (expected_revision, change) => ok(f, f.db, ['profile-set', '--scope', 'yard/main'],
    { expected_revision, confirmation: 'Owner confirmed the preference.', ...change });
  assert.equal(coach([]).action, 'quiet');
  assert.equal(coach(['unclear-constraints']).action, 'quiet');
  assert.equal(coach(['missing-acceptance']).tip.id, 'define-ready');
  assert.equal(coach(['missing-acceptance'], { seen_tip: 'define-ready' }).action, 'quiet');
  assert.equal(coach(['repeated-correction'], { event: 'change' }).tip.id, 'save-method');
  assert.equal(coach(['independent-judgment'], { first_pass: 'shared' }).action, 'quiet');
  save(0, { dismiss: 'define-ready', coaching: 'guided', onboarding: 'skipped' });
  assert.equal(coach(['missing-acceptance']).action, 'quiet');
  assert.equal(coach(['unclear-constraints']).tip.id, 'name-constraints');
  save(1, { restore: 'define-ready' });
  assert.equal(coach(['missing-acceptance']).tip.id, 'define-ready');
  save(2, { coaching: 'off' });
  assert.equal(coach(['missing-acceptance']).action, 'quiet');
  save(3, { coaching: 'guided' });
  task('wait', { expected_revision: 1, detail: 'Await the agreed target.' });
  assert.equal(coach(['missing-acceptance']).action, 'quiet');
});

async function peer(t, f, flags, db = f.db, protocolVersion = '2025-11-25') {
  const process = spawn(node, [entry, 'mcp', '--db', db, ...flags], { env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let diagnostics = '';
  process.stderr.on('data', chunk => { diagnostics += chunk; });
  const exited = new Promise(resolve => process.once('close', resolve));
  t.after(async () => { process.kill(); await exited; });
  const lines = createInterface({ input: process.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params) {
    process.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const { value, done } = await lines.next();
    assert.equal(done, false, diagnostics);
    const reply = JSON.parse(value);
    assert.equal(reply.id, id);
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    return reply.result;
  }
  await request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'generic-host', version: '1' } });
  process.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return {
    tools: async () => (await request('tools/list')).tools,
    call: async (name, args = {}, pass = true) => {
      const response = await request('tools/call', { name, arguments: args });
      const data = response.structuredContent ?? JSON.parse(response.content[0].text);
      assert.equal(response.isError, !pass, JSON.stringify(data));
      return data;
    },
    close: async () => { process.stdin.end(); assert.equal(await exited, 0, diagnostics); },
  };
}
test('complete operator review round trip over isolated, generic MCP connections', { timeout: 12000 }, async t => {
  const f = fixture(t);
  const initial = ok(f, f.db, ['init']);
  const sqlite = new DatabaseSync(f.db);
  try { sqlite.exec('DROP TABLE knowledge_accounts; DROP TABLE workflow_components; DROP TABLE method_occurrences; DROP TABLE operator_receipts; PRAGMA user_version=5;'); } finally { sqlite.close(); }
  const upgrade = ok(f, f.db, ['init']);
  assert.equal(upgrade.store_id, initial.store_id);
  assert.equal(upgrade.schema_version, 10);
  const flags = ['--scope', 'yard/main'];
  const readOnly = await peer(t, f, flags, f.db, '2024-11-05');
  const agent = await peer(t, f, [...flags, '--working-write']);
  const admin = await peer(t, f, [...flags, '--operator']);
  const other = await peer(t, f, ['--scope', 'yard/other', '--operator']);
  const prepare = (operation, payload) => readOnly.call('memory_prepare', { operation, payload });
  const commit = (review, pass = true, host = admin) => host.call('memory_commit', { review, approved_id: review.approval_id }, pass);
  const apply = async (operation, payload) => (await commit(await prepare(operation, payload))).result;
  assert.ok((await admin.tools()).some(tool => tool.name === 'memory_commit' && !tool.annotations.readOnlyHint));
  assert.ok(!(await agent.tools()).some(tool => tool.name === 'memory_commit'));
  assert.equal((await agent.call('memory_commit', {}, false)).error.code, 'unknown_tool');
  assert.equal((await agent.call('memory_review_schema', { operation: 'check-receipt' })).inputSchema.properties.success.type, 'boolean');
  assert.equal((await admin.call('work_task', { id: 'launch-task', action: 'add', title: 'Launch', goal: 'Prepare launch.' }, false)).error.code, 'read_only');

  const nodeReview = await prepare('node', create());
  assert.equal((await agent.call('memory_open', { id: 'launch' }, false)).error.code, 'not_found');
  assert.equal((await commit(nodeReview, false, other)).error.code, 'wrong_scope');
  const altered = { ...nodeReview, preview: { unreviewed: true } };
  assert.equal((await commit(altered, false)).error.code, 'plan_mismatch');
  assert.equal((await admin.call('memory_commit', { review: nodeReview, approved_id: '0'.repeat(64) }, false)).error.code, 'plan_mismatch');
  assert.equal((await commit(nodeReview)).result.revision, 1);
  assert.equal((await commit(nodeReview)).already_committed, true);

  await apply('node', { ...create('Release procedure'), id: 'release-method', kind: 'procedure' });
  assert.equal((await apply('relationship', { id: 'release-evidence', expected_revision: 0, type: 'supports',
    from: 'launch', from_revision: 1, to: 'release-method', to_revision: 1, reason: 'The record supports the method.', source: 'fixture:release' })).revision, 1);
  const step = { id: 'verify', action: 'Check live access.', acceptance: 'Live access is verified.', check: 'live-access' };
  await apply('guidance', { action: 'adopt', id: 'release-method', kind: 'playbook', expected_revision: 0, source_revision: 1,
    confirmation: 'Operator adopted the playbook.', when: 'A release goes live.', stop_when: 'The live check passed.', signals: ['release'], steps: [step] });
  await apply('working-rule', { id: 'countercase', action: 'confirm', expected_revision: 0, confirmation: 'Operator confirmed the rule.',
    events: ['start'], signals: ['judgment'], mode: 'challenge', support: 'Test key assumptions.',
    intervention: 'Give the strongest countercase.', stop_when: 'The user has heard it.' });

  const profile = { expected_revision: 0, confirmation: 'Operator confirmed the profile.', coaching: 'off' };
  const staleProfile = await prepare('session-profile', { ...profile, coaching: 'guided' });
  await apply('session-profile', profile);
  assert.equal((await commit(staleProfile, false)).error.code, 'conflict');
  assert.equal((await agent.call('session_profile', { action: 'read' })).coaching, 'off');

  await agent.call('work_task', { id: 'launch-task', action: 'add', title: 'Launch', goal: 'Prepare launch.' });
  const plan = await agent.call('work_playbook', { action: 'propose', id: 'release-method',
    task_id: 'launch-task', expected_revision: 1, signals: ['release'] });
  const bound = await apply('workflow', plan);
  assert.equal(bound.revision, 2);
  const result = { id: 'launch-task', stage: 'verify', check: 'live-access', expected_revision: 2, success: true, evidence: 'Verified.' };
  const early = await prepare('check-receipt', result);
  await apply('check-receipt', { ...result, success: false, evidence: 'First attempt failed.' });
  assert.equal((await commit(early, false)).error.code, 'review_changed');
  const fresh = await prepare('check-receipt', result);
  assert.equal((await commit(fresh)).result.attempt, 2);
  await admin.close();
  const restarted = await peer(t, f, [...flags, '--operator']);
  assert.equal((await commit(fresh, true, restarted)).already_committed, true);
  assert.equal((await agent.call('work_task', { action: 'advance', id: result.id, stage: result.stage, expected_revision: 2,
    evidence: 'Accepted passing result.' })).revision, 3);
});

test('completing a second verified instance offers a scoped method once without adopting it', { timeout: 12000 }, async t => {
  const f = fixture(t);
  const first = ok(f, f.db, ['init']);
  const sqlite = new DatabaseSync(f.db);
  try { sqlite.exec('DROP TABLE knowledge_accounts; DROP TABLE workflow_components; DROP TABLE method_occurrences; PRAGMA user_version=6;'); } finally { sqlite.close(); }
  assert.equal(ok(f, f.db, ['init']).store_id, first.store_id);
  async function scope(name) {
    const flags = ['--scope', name];
    const agent = await peer(t, f, [...flags, '--working-write']);
    const operator = await peer(t, f, [...flags, '--operator']);
    const commit = async (operation, payload) => {
      const review = await agent.call('memory_prepare', { operation, payload });
      return operator.call('memory_commit', { review, approved_id: review.approval_id });
    };
    async function complete(id, signals, stageCheck = true) {
      const step = { id: 'verify', action: 'Check the approved target.', acceptance: 'Record the result.',
        ...(stageCheck ? { check: 'live' } : {}) };
      await agent.call('work_task', { id, action: 'add', title: id, goal: 'Check it.' });
      const plan = await agent.call('work_workflow', { id, action: 'propose', expected_revision: 1, keep: 0, rationale: 'Repeat known work.',
        working_rules: 'Check current target.', steps: [step] });
      await commit('workflow', plan);
      if (stageCheck) await commit('check-receipt', { id, expected_revision: 2, stage: 'verify', check: 'live',
        success: true, evidence: 'Passed.' });
      await agent.call('work_task', { id, action: 'advance', expected_revision: 2, stage: 'verify', evidence: 'Checked.' });
      return agent.call('work_task', { id, action: 'done', expected_revision: 3, evidence: 'Result recorded.',
        cleanup: 'No scratch.', ...(signals ? { method_signals: signals } : {}) });
    }
    return { agent, complete };
  }
  const main = await scope('yard/main');
  const side = await scope('yard/experiment');
  assert.equal((await main.complete('first', ['live-release'])).playbook_candidate, undefined);
  assert.equal((await side.complete('side', ['live-release'])).playbook_candidate, undefined);
  assert.equal((await main.complete('different', ['preview'])).playbook_candidate, undefined);
  const second = await main.complete('second', ['live-release']);
  assert.deepEqual(second.playbook_candidate.evidence.map(item => item.id), ['first', 'second']);
  assert.deepEqual(second.playbook_candidate.signals, ['live-release']);
  assert.equal((await main.complete('third', ['live-release'])).playbook_candidate, undefined);
  assert.equal((await main.complete('unverified-1', [], false)).playbook_candidate, undefined);
  assert.equal((await main.complete('unverified-2', [], false)).playbook_candidate, undefined);
  assert.deepEqual((await main.agent.call('work_playbook', { action: 'list' })).adoptions, []);
});

test('reference operator interface previews setup, separates voices, and commits only the typed review', { timeout: 12000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const config = { db: f.db, scope: 'yard/main' };
  const profile = () => invoke(f, 'session_profile', { action: 'read' }, workFlags);
  async function interact(command, args, answers, commit = false) {
    const output = [];
    await runOperatorUI({ ...config, command, args }, {
      show(line) { output.push(line); },
      async ask(question) {
        assert.match(question, /./);
        if (answers.length) return answers.shift();
        assert.match(question, /approval ID/);
        return commit ? JSON.parse(output.at(-1)).approval_id : '';
      },
    });
    assert.equal(answers.length, 0);
    return output;
  }
  const declined = await interact('setup', [], ['guided', 'direct', 'Lead with the result.']);
  assert.equal(declined.at(-1), 'No changes saved.');
  assert.equal(profile().revision, 0);
  await interact('setup', [], ['guided', 'direct', 'Lead with the result.'], true);
  assert.equal(profile().onboarding, 'complete');
  await interact('edit-voice', ['draft'], ['Use a warm opening.', 'Welcome to the workshop.', ''], true);
  assert.equal(profile().chat.preset, 'direct');
  assert.deepEqual(profile().draft.examples, ['Welcome to the workshop.']);
  await interact('edit-coaching', [], ['off'], true);
  assert.equal(profile().coaching, 'off');

  const review = invoke(f, 'memory_prepare', { operation: 'node', payload: create() }, workFlags);
  const file = join(f.env.HOME, 'review.json');
  writeFileSync(file, JSON.stringify(review), { mode: 0o600 });
  await interact('review', [file], ['not-the-approval'], false);
  assert.equal(cli(f, f.db, ['open', 'launch']).error.code, 'not_found');
  const accepted = await interact('review', [file], [], true);
  assert.equal(JSON.parse(accepted.at(-1)).result.revision, 1);
  const stdio = spawnSync(node, [fileURLToPath(new URL('./operator-client.mjs', import.meta.url)), '--db', f.db,
    '--scope', 'yard/main', 'review', file], { input: review.approval_id, encoding: 'utf8', timeout: 3000 });
  assert.equal(stdio.status, 1);
  assert.match(stdio.stderr, /interactive/);
});

test('checked block composition reuses definitions, selects compatible order, and guards revision changes', { timeout: 15000 }, async t => {
  const f = fixture(t);
  const first = ok(f, f.db, ['init']);
  const sqlite = new DatabaseSync(f.db);
  try { sqlite.exec('DROP TABLE knowledge_accounts; DROP TABLE workflow_components; PRAGMA user_version=7;'); } finally { sqlite.close(); }
  const migrated = ok(f, f.db, ['init']);
  assert.equal(migrated.store_id, first.store_id);
  assert.equal(migrated.schema_version, 10);
  const scope = ['--scope', 'yard/main'];
  const agent = await peer(t, f, [...scope, '--working-write']);
  const operator = await peer(t, f, [...scope, '--operator']);
  const outsider = await peer(t, f, ['--scope', 'yard/experiment']);
  const prepare = (operation, payload, pass = true) => agent.call('memory_prepare', { operation, payload }, pass);
  const commit = (review, pass = true) => operator.call('memory_commit', { review, approved_id: review.approval_id }, pass);
  const apply = async (operation, payload) => (await commit(await prepare(operation, payload))).result;
  const component = (action, data, pass = true) => agent.call('work_components', { action, ...data }, pass);
  const target = { name: 'target', type: 'release-target' };
  const workItem = { name: 'item', type: 'request' };
  const receipt = { name: 'receipt', type: 'live-receipt' };
  const common = { action: 'adopt', expected_revision: 0, confirmation: 'Owner reviewed the component.' };
  const qualify = { ...common, id: 'qualify-target', when: 'A request names the release target.',
    action_text: 'Confirm the release target with the operator.', acceptance: 'Record the confirmed target.', check: 'target-confirmation',
    approval: 'Obtain the target owner’s confirmation.', inputs: [workItem], outputs: [target] };
  const verify = { ...common, id: 'verify-live', when: 'An approved target exists.', action_text: 'Run the approved access check.',
    acceptance: 'Record a passing access receipt.', check: 'access-test', approval: 'Use only the approved target.', inputs: [target], outputs: [receipt] };
  await apply('block', qualify);
  await apply('block', verify);
  await apply('block', { ...verify, id: 'verify-test', signals: ['test-endpoint'], inputs: [{ ...target, type: 'test-target' }] });
  await apply('block', { ...verify, id: 'verify-external', signals: ['external-runner'], action_text: 'Request the approved access check from the external runner.' });
  const refs = (...ids) => ids.map(id => ({ id, revision: 1 }));
  const verification = { id: 'verify', options: refs('verify-test', 'verify-external', 'verify-live') };
  const qualification = { id: 'qualify', options: refs('qualify-target') };
  const release = { ...common, id: 'release', when: 'Prepare a live release.', signals: ['release'],
    inputs: [workItem], outputs: [receipt], slots: [verification, qualification] };
  const maintenance = { ...release, id: 'maintenance', when: 'Check a known target after maintenance.', signals: ['maintenance'],
    inputs: [target], slots: [verification] };
  await apply('recipe', release);
  await apply('recipe', maintenance);
  assert.equal((await prepare('recipe', { ...release, id: 'cycle', slots: [verification, { ...qualification, after: ['verify'] }] }, false)).error.code, 'incompatible_components');
  assert.equal((await prepare('recipe', { ...release, id: 'duplicate', slots: [verification, qualification, { ...qualification, id: 'second' }] }, false)).error.code, 'incompatible_components');
  assert.deepEqual((await outsider.call('work_components', { action: 'list', kind: 'block' })).components, []);
  assert.equal((await component('route', { signals: ['preview'] })).action, 'quiet');
  assert.equal((await component('route', { signals: ['release', 'maintenance'] })).action, 'choose_recipe');
  assert.equal((await agent.call('memory_commit', {}, false)).error.code, 'unknown_tool');

  for (const id of ['next-release', 'next-maintenance', 'pending-release']) {
    await agent.call('work_task', { id, action: 'add', title: 'Complete work', goal: 'Verify access.' });
  }
  const draft = { id: 'release', revision: 1, task_id: 'next-release', expected_revision: 1,
    signals: ['release', 'test-endpoint'], inputs: [{ ...workItem, evidence: 'ticket:42' }] };
  const packet = await agent.call('work_context', { id: 'next-release', event: 'start', signals: draft.signals });
  assert.equal(packet.action, 'offer_recipe');
  assert.equal(packet.recipe_route.recipe.id, 'release');
  assert.equal((await component('compose', { ...draft, inputs: [{ ...target, evidence: 'bad-type' }] }, false)).error.code, 'incompatible_inputs');
  const plan = await component('compose', draft);
  assert.deepEqual(plan.change.steps.map(step => step.id), ['qualify', 'verify']);
  assert.equal(plan.change.composition.units[1].id, 'verify-live');
  assert.deepEqual(plan.change.composition.units[1].after, ['qualify']);
  const alternative = await component('compose', { ...draft, signals: ['release', 'external-runner'] });
  assert.equal(alternative.change.composition.units[1].id, 'verify-external');
  const reused = await component('compose', { ...draft, id: 'maintenance', task_id: 'next-maintenance',
    signals: ['maintenance'], inputs: [{ ...target, evidence: 'operator-record:20' }] });
  assert.equal(reused.change.composition.units[0].id, 'verify-live');
  const { check: _discarded, ...withoutCheck } = plan.change.steps[1];
  assert.equal((await agent.call('work_workflow', { action: 'propose', id: plan.id, expected_revision: 1,
    ...plan.change, steps: [plan.change.steps[0], withoutCheck] }, false)).error.code, 'protected_block');
  const { result: bound } = await commit(await prepare('workflow', plan));
  assert.equal(bound.revision, 2);
  const pending = await prepare('workflow', await component('compose', { ...draft, task_id: 'pending-release' }));
  await apply('block', { ...verify, expected_revision: 1, approval: 'Check the confirmed scope before running the approved access check.' });
  assert.equal((await commit(pending, false)).error.code, 'guidance_changed');
  const old = await agent.call('work_workflow', { action: 'context', id: plan.id });
  assert.equal(old.action, 'review_plan');
  assert.equal(old.composition_state.stale[0].id, 'verify-live');
  assert.equal((await agent.call('work_task', { action: 'advance', id: plan.id, expected_revision: 2, stage: 'qualify', evidence: 'Stale.' }, false)).error.code, 'guidance_changed');
  assert.equal((await component('route', { signals: draft.signals })).action, 'review_recipe');
  const replacement = { ...verification, options: verification.options.map(ref => ref.id === 'verify-live' ? { ...ref, revision: 2 } : ref) };
  await apply('recipe', { ...release, expected_revision: 1, slots: [replacement, qualification] });
  const fresh = await component('compose', { ...draft, revision: 2, expected_revision: 2 });
  assert.equal((await commit(await prepare('workflow', fresh))).result.revision, 3);
  await apply('check-receipt', { id: plan.id, expected_revision: 3, stage: 'qualify', check: 'target-confirmation', success: true, evidence: 'Confirmed.' });
  const after = await agent.call('work_task', { action: 'advance', id: plan.id, expected_revision: 3, stage: 'qualify', evidence: 'Receipt inspected.' });
  assert.equal(after.current, 1);
  const finish = { id: plan.id, expected_revision: after.revision, stage: 'verify', evidence: 'Checked the approved target.' };
  assert.equal((await agent.call('work_task', { action: 'advance', ...finish }, false)).error.code, 'verification_required');
  await apply('check-receipt', { ...finish, check: 'access-test', success: true });
  const checked = await agent.call('work_task', { action: 'advance', ...finish });
  assert.equal((await agent.call('work_task', { action: 'done', id: plan.id, expected_revision: checked.revision,
    evidence: 'Both receipts passed.', cleanup: 'No retained scratch.' })).status, 'done');
});

test('required task sources and typed block receipts recover and invalidate only dependent results', { timeout: 15000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const scope = ['--scope', 'yard/main'];
  let agent = await peer(t, f, [...scope, '--working-write']);
  const operator = await peer(t, f, [...scope, '--operator']);
  const apply = async (operation, payload, pass = true) => {
    const review = await agent.call('memory_prepare', { operation, payload }, pass);
    return pass ? (await operator.call('memory_commit', { review, approved_id: review.approval_id })).result : review;
  };
  const source = { ...create('Source guidance'), id: 'check-source' };
  await apply('node', source);
  const confirmation = 'The operator approved this fixture.';
  const packetType = { name: 'result', type: 'release-result' };
  const inspect = { ...packetType, ref: 'fixture:result/1', sha256: 'a'.repeat(64) };
  const changed = { ...inspect, ref: 'fixture:result/2', sha256: 'b'.repeat(64) };
  for (const [id, inputs, outputs] of [['source-check', [], [packetType]], ['independent', [], []], ['dependent', [packetType], []]]) {
    await apply('block', { id, action: 'adopt', expected_revision: 0, confirmation, when: 'Validate the fixture.',
      action_text: 'Check the fixture.', acceptance: 'Store a passing receipt.', check: id, approval: 'Use the approved fixture.', inputs, outputs });
  }
  await apply('recipe', { id: 'evidence-example', action: 'adopt', expected_revision: 0, confirmation, when: 'Fixture validation is requested.',
    signals: ['fixture'], slots: ['source-check', 'independent', 'dependent'].map(id => ({ id, options: [{ id, revision: 1 }] })) });
  const id = 'fixture-task';
  await agent.call('work_task', { id, action: 'add', title: 'Fixture verification', goal: 'Verify both operations.' });
  const plan = await agent.call('work_components', { action: 'compose', id: 'evidence-example', revision: 1, task_id: id,
    expected_revision: 1, signals: ['fixture'] });
  await apply('workflow', plan);
  await apply('task-evidence', { id, expected_revision: 2, links: [{ id: source.id, revision: 1, stage: 'source-check' }] });
  async function receive(stage, revision, inputs, outputs, pass = true) {
    return apply('check-receipt', { id, stage, check: stage, expected_revision: revision, success: true, evidence: 'Operator checked the fixture.',
      artifacts: { inputs, outputs } }, pass);
  }
  const advance = (stage, expected_revision) => agent.call('work_task', { id, action: 'advance', stage, expected_revision, evidence: 'Receipt inspected.' });
  await receive('source-check', 3, [], [inspect]); await advance('source-check', 3);
  await receive('independent', 4, [], []); await advance('independent', 4);
  await receive('dependent', 5, [inspect], []); await advance('dependent', 5);
  await apply('node', { ...source, expected_revision: 1, body: 'Revised fixture guidance.' });
  await agent.close();
  agent = await peer(t, f, [...scope, '--working-write']);
  const packet = await agent.call('work_evidence', { id });
  assert.equal(packet.next, null);
  assert.deepEqual(packet.required, [{ id: source.id, revision: 1, stage: 'source-check', state: 'stale', current_revision: 2 }]);
  assert.deepEqual(packet.stages.map(item => item.state), ['stale', 'accepted', 'blocked']);
  assert.ok(Buffer.byteLength(JSON.stringify(packet)) <= 8192);
  await apply('task-evidence', { id, expected_revision: 6, links: [{ id: source.id, revision: 2, stage: 'source-check' }] });
  assert.equal((await agent.call('work_evidence', { id })).stages[1].state, 'retained');
  await receive('source-check', 7, [], [changed]);
  const next = await advance('source-check', 7);
  assert.equal(next.current, 2);
  assert.equal(next.accepted[1].reused_from_revision, 4);
  assert.equal((await receive('dependent', 8, [inspect], [], false)).error.code, 'artifact_changed');
  await receive('dependent', 8, [changed], []);
  await advance('dependent', 8);
  assert.equal((await agent.call('work_task', { id, action: 'done', expected_revision: 9, evidence: 'Current receipts passed.', cleanup: 'No scratch.' })).status, 'done');
});

test('reviewed graph batches preserve original evidence and enforce the shared read audience', { timeout: 15000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const scope = ['--scope', 'yard/main'];
  const reader = await peer(t, f, scope);
  const operator = await peer(t, f, [...scope, '--operator']);
  const shared = await peer(t, f, [...scope, '--shared-read']);
  const batch = (payload, pass = true) => reader.call('memory_prepare', { operation: 'knowledge-batch', payload }, pass);
  const apply = async (review, pass = true) => operator.call('memory_commit', { review, approved_id: review.approval_id }, pass);
  const marker = 'shared-marker';
  const secret = { ...create(`${marker} private`), id: 'secret' };
  const source = { ...create(`${marker} source`), id: 'original', kind: 'source', audience: 'shared' };
  const assertion = { ...create(`${marker} claim`), id: 'assertion', kind: 'claim', audience: 'shared' };
  const edge = { id: 'supports-claim', expected_revision: 0, type: 'supports', from: source.id, from_revision: 1, to: assertion.id,
    to_revision: 1, source: 'fixture:original', reason: 'The original supports the shared claim.', audience: 'shared' };
  const account = { id: 'evidence-account', expected_revision: 0, audience: 'shared',
    source: { id: source.id, revision: 1, uri: 'urn:example:original', sha256: 'd'.repeat(64) }, members: [{ id: assertion.id, revision: 1 }] };
  const origin = await batch({ nodes: [source, assertion, secret], edges: [edge], accounts: [account] });
  assert.equal(origin.preview.nodes.length, 3);
  assert.equal((await shared.call('memory_open', { id: assertion.id }, false)).error.code, 'not_found');
  await apply(origin);
  const privateEdge = { ...edge, id: 'private-edge', audience: 'private' };
  await apply(await batch({ edges: [privateEdge] }));
  assert.equal((await shared.call('memory_edge_open', { id: privateEdge.id }, false)).error.code, 'not_found');
  assert.deepEqual((await shared.call('memory_related', { id: source.id })).hits.map(item => item.id), [edge.id]);
  assert.equal((await shared.call('memory_status')).audience, 'shared');
  assert.ok(!(await shared.tools()).some(tool => ['memory_semantic_search', 'work_context', 'memory_prepare', 'memory_commit'].includes(tool.name)));
  const hits = (await shared.call('memory_search', { query: marker })).hits;
  assert.deepEqual(hits.map(hit => hit.id).sort(), [assertion.id, source.id].sort());
  assert.equal((await shared.call('memory_open', { id: secret.id, revision: 1 }, false)).error.code, 'not_found');
  assert.equal((await shared.call('memory_edge_open', { id: edge.id })).to_id, assertion.id);
  assert.equal((await shared.call('memory_account', { action: 'read', id: account.id })).source.sha256, account.source.sha256);
  assert.equal((await batch({ accounts: [{ ...account, id: 'leaking-account', members: [{ id: secret.id, revision: 1 }] }] }, false)).error.code, 'invalid_input');
  assert.equal((await batch({ nodes: [{ ...secret, expected_revision: 1, audience: 'shared' }] }, false)).error.code, 'invalid_input');

  const replacement = { ...assertion, id: 'replacement' };
  const retired = { action: 'retire', id: assertion.id, expected_revision: 1 };
  const refactor = await batch({ nodes: [retired, replacement], edges: [{ action: 'retire', id: edge.id, expected_revision: 1 }],
    accounts: [{ ...account, expected_revision: 1, members: [{ id: replacement.id, revision: 1 }] }] });
  assert.equal(refactor.preview.retirements.find(item => item.target === 'node').accounts.hits[0].disposition, 'updated');
  await apply(refactor);
  assert.equal((await shared.call('memory_open', { id: assertion.id, revision: 1 }, false)).error.code, 'not_found');
  assert.equal((await reader.call('memory_open', { id: assertion.id, revision: 1 })).assertion, assertion.title);
  await apply(await batch({ nodes: [{ ...assertion, expected_revision: 2 }] }));
  assert.equal((await shared.call('memory_open', { id: assertion.id })).revision, 3);
  assert.equal((await shared.call('memory_account', { action: 'read', id: account.id })).members[0].id, replacement.id);
  const stale = await batch({ nodes: [{ ...replacement, id: 'must-not-land' }],
    accounts: [{ ...account, expected_revision: 2, members: [{ id: replacement.id, revision: 1 }] }] });
  await apply(await batch({ accounts: [{ ...account, expected_revision: 2, members: [{ id: assertion.id, revision: 3 }] }] }));
  assert.equal((await apply(stale, false)).error.code, 'conflict');
  assert.equal((await reader.call('memory_open', { id: 'must-not-land' }, false)).error.code, 'not_found');
});

test('neutral starter installation is reviewed and portable exports omit bound task evidence', { timeout: 15000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const scope = ['--scope', 'yard/main'];
  const agent = await peer(t, f, [...scope, '--working-write']);
  const operator = await peer(t, f, [...scope, '--operator']);
  const prepare = (operation, payload) => agent.call('memory_prepare', { operation, payload });
  const bind = review => operator.call('memory_commit', { review, approved_id: review.approval_id });
  const starter = await agent.call('memory_portable', { action: 'pack', id: 'neutral-starter' });
  assert.equal(starter.definitions.blocks.length, 2);
  const review = await prepare('starter-pack', starter.pack);
  assert.deepEqual((await agent.call('work_components', { action: 'list', kind: 'block' })).components, []);
  await bind(review);
  assert.equal((await agent.call('work_components', { action: 'list', kind: 'block' })).components.length, 2);
  await agent.call('work_task', { action: 'add', id: 'private-task', title: 'Private task', goal: 'Do not export this goal.' });
  const plan = await agent.call('work_components', { action: 'compose', id: 'starter-context-review', revision: 1, task_id: 'private-task',
    expected_revision: 1, signals: ['context-review'], inputs: [{ name: 'review-input', type: 'review-brief', evidence: 'fixture:private-artifact' }] });
  await bind(await prepare('workflow', plan));
  const exported = await agent.call('memory_portable', { action: 'export', id: 'private-task' });
  const readable = await agent.call('memory_portable', { action: 'export', id: 'private-task', format: 'prompt' });
  for (const result of [exported, readable]) {
    assert.match(JSON.stringify(result), /starter-context-check/);
    assert.doesNotMatch(JSON.stringify(result), /private-task|Do not export this goal|private-artifact|yard\/main/);
  }
});

test('a local decision runner can use a bounded MCP packet and return checked advice without write authority', { timeout: 15000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const source = ok(f, f.db, ['plan'], create());
  ok(f, f.db, ['apply', source.plan_id], source);
  const input = { question: 'Which entrance should visitors use?', evidence: [{ id: 'launch', revision: 1 }] };
  const reader = await peer(t, f, ['--scope', 'yard/main']);
  const shared = await peer(t, f, ['--scope', 'yard/main', '--shared-read']);
  const other = await peer(t, f, ['--scope', 'yard/other']);
  assert.ok(!(await shared.tools()).some(item => item.name === 'memory_decision'));
  assert.ok(!(await reader.tools()).some(item => item.name === 'memory_commit'));
  const { packet_id, packet } = await reader.call('memory_decision', { action: 'prepare', request: input });
  assert.equal(packet.question, input.question);
  assert.equal(packet.evidence[0].source, 'fixture:handover/2');
  const mock = spawnSync(node, ['-e', `
    const { evidence: [note] } = JSON.parse(require('fs').readFileSync(0, 'utf8'));
    const suggestion = note.body.includes('riverside') ? {
      outcome: 'recommend', recommendation: 'Use the riverside entrance.',
      reason: 'The handover identifies this entrance.', citations: [{ id: note.id, revision: note.revision }],
    } : { outcome: 'abstain', reason: 'No supported entrance.', citations: [] };
    process.stdout.write(JSON.stringify({ model: 'fixture-local-runner', ...suggestion }));`],
  { env: f.env, input: JSON.stringify(packet), encoding: 'utf8', timeout: 3000 });
  assert.ifError(mock.error);
  assert.equal(mock.status, 0, mock.stderr);
  const advisory = JSON.parse(mock.stdout);
  const args = { action: 'check', request: input, packet_id, advisory };
  assert.equal((await reader.call('memory_decision', args)).disposition, 'advisory_only');
  assert.equal((await other.call('memory_decision', args, false)).error.code, 'packet_mismatch');
  assert.equal((await reader.call('memory_decision', { ...args,
    advisory: { ...advisory, citations: [{ id: 'unseen', revision: 1 }] } }, false)).error.code, 'invalid_input');
  const abstain = await reader.call('memory_decision', { ...args,
    advisory: { model: advisory.model, outcome: 'abstain', reason: 'Evidence is insufficient for this visitor.', citations: [] } });
  assert.equal(abstain.advisory.outcome, 'abstain');
  assert.equal((await reader.call('memory_open', { id: 'launch' })).revision, 1);
  const revision = ok(f, f.db, ['plan'], { ...create('New visitor route'), expected_revision: 1, body: 'Use the north entrance.' });
  ok(f, f.db, ['apply', revision.plan_id], revision);
  assert.equal((await reader.call('memory_decision', args, false)).error.code, 'guidance_changed');
});

test('adaptive inquiry routes an observed gap and keeps checked contributions in the reviewed workflow', { timeout: 15000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const source = ok(f, f.db, ['plan'], create());
  ok(f, f.db, ['apply', source.plan_id], source);
  const scope = ['--scope', 'yard/main'];
  const agent = await peer(t, f, [...scope, '--working-write']);
  const operator = await peer(t, f, [...scope, '--operator']);
  const id = 'visitor-inquiry';
  const workflow = (action, args = {}, pass = true) => agent.call('work_workflow', { action, id, ...args }, pass);
  const task = (action, args = {}, pass = true) => agent.call('work_task', { action, id, ...args }, pass);
  async function bind(plan) {
    const review = await agent.call('memory_prepare', { operation: 'workflow', payload: plan });
    return operator.call('memory_commit', { review, approved_id: review.approval_id });
  }
  await task('add', { title: 'Visitor inquiry', goal: 'Explain the conflicting entrance instructions.' });
  assert.equal((await workflow('reason')).state, 'no_reasoning_step');
  const frame = await workflow('reason', { gap: 'unclear-question', question: 'Which visitor group are we discussing?' });
  const assess = await workflow('reason', { gap: 'evidence-conflict', question: 'Which entrance does the handover specify?' });
  const infer = await workflow('reason', { gap: 'judgement-needed', question: 'Which entrance should we recommend?' });
  assert.deepEqual([frame, assess, infer].map(item => item.candidate.method), ['frame', 'assess', 'infer']);
  assert.equal(assess.state, 'suggestion');
  assert.equal((await task('read')).revision, 1);
  const steps = [
    { id: 'frame', acceptance: 'Name the visitor group.', reasoning: frame.candidate },
    { id: 'assess', acceptance: 'Identify the entrance in the handover.', reasoning: assess.candidate, uses: ['launch'] },
    { id: 'infer', acceptance: 'Choose the entrance and state the limits.', reasoning: { ...infer.candidate, depends_on: ['assess'] } },
  ];
  const draft = { expected_revision: 1, rationale: 'Separate evidence assessment from the conclusion.',
    working_rules: 'Inspect the visitor handover before inferring.', keep: 0, steps, sources: [{ id: 'launch', revision: 1 }] };
  assert.equal((await workflow('propose', { ...draft, steps: [steps[0], steps[2], steps[1]] }, false)).error.code, 'invalid_input');
  await bind(await workflow('propose', draft));
  assert.equal((await workflow('reason')).stage, 'frame');
  const advance = (stage, expected_revision, analysis, pass = true) => task('advance', { stage, expected_revision,
    evidence: 'The agent checked the step acceptance condition.', ...(analysis ? { analysis } : {}) }, pass);
  assert.equal((await advance('frame', 2, null, false)).error.code, 'contribution_required');
  await advance('frame', 2, { record: { decision: 'Choose the entrance', scope: 'Invited visitors', success: 'Name an entrance',
    constraints: 'Consider visitor handover only' }, contribution: 'Invited visitors are in scope.', citations: [] });
  assert.deepEqual((await workflow('reason')).sources, [{ id: 'launch', revision: 1 }]);
  const assessment = { record: { claims: 'Use the riverside entrance', basis: 'Visitor handover', limitations: 'No live check',
    information_gaps: 'Current access' }, contribution: 'The handover names riverside.', citations: [{ id: 'launch', revision: 1 }] };
  assert.equal((await advance('assess', 3, { ...assessment, record: {} }, false)).error.code, 'invalid_input');
  assert.equal((await advance('assess', 3, { ...assessment, citations: [{ id: 'launch', revision: 2 }] }, false)).error.code, 'invalid_input');
  await advance('assess', 3, assessment);
  const next = await workflow('reason');
  assert.equal(next.method, 'infer');
  assert.equal(next.inputs[0].analysis.contribution, assessment.contribution);
  await advance('infer', 4, { record: { judgement: 'Use riverside', alternatives: 'Ask the host', estimate: {
    proposition: 'Riverside is the expected entrance', kent: 'probable', basis: 'The handover names it',
    confidence_basis: 'One uncorroborated source', revision_condition: 'The handover changes' } },
    contribution: 'Recommend riverside pending live confirmation.', citations: [] });
  const portable = await agent.call('memory_portable', { action: 'export', id });
  assert.equal(portable.document.steps[2].reasoning.method, 'infer');
  assert.doesNotMatch(JSON.stringify(portable), /pending live confirmation/);
  const revised = ok(f, f.db, ['plan'], { ...create(), expected_revision: 1, body: 'Use the north entrance.' });
  ok(f, f.db, ['apply', revised.plan_id], revised);
  assert.equal((await workflow('reason', { gap: 'unexpected-result', question: 'Has access changed?' })).state, 'review_plan');
  assert.equal((await task('done', { expected_revision: 5, evidence: 'Old handover', cleanup: 'None' }, false)).error.code, 'guidance_changed');
  const replacement = { ...draft, expected_revision: 5, sources: [{ id: 'launch', revision: 2 }] };
  assert.equal((await workflow('propose', { ...replacement, keep: 2 }, false)).error.code, 'changed_prefix');
  await bind(await workflow('propose', { ...replacement, keep: 1 }));
  const recovered = await task('read');
  assert.deepEqual(recovered.accepted.map(item => item.stage), ['frame']);
  assert.deepEqual((await workflow('reason')).sources, [{ id: 'launch', revision: 2 }]);
});

test('Memory Codemode composes read calls, branches, and projects one result over MCP and CLI', { timeout: 15000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const plan = ok(f, f.db, ['plan'], create());
  ok(f, f.db, ['apply', plan.plan_id], plan);
  const scope = ['--scope', 'yard/main'];
  const agent = await peer(t, f, [...scope, '--working-write']);
  const operator = await peer(t, f, [...scope, '--operator']);
  const shared = await peer(t, f, [...scope, '--shared-read']);
  for (const client of [operator, shared]) assert.ok(!(await client.tools()).some(item => item.name === 'memory_recipe'));
  const discover = await agent.call('memory_recipe', { action: 'list' });
  const tools = new Map(discover.tools.map(item => [item.name, item]));
  for (const forbidden of ['memory_commit', 'work_task', 'memory_semantic_search', 'memory_recipe']) assert.ok(!tools.has(forbidden));
  assert.deepEqual(tools.get('work_workflow').inputSchema.properties.action.enum, ['context']);
  assert.ok(!Object.hasOwn(tools.get('work_evidence').inputSchema.properties, 'query'));
  const task = 'visitor-inquiry';
  await agent.call('work_task', { action: 'add', id: task, title: 'Visitor inquiry', goal: 'Find the entrance.',
    stages: [{ id: 'inspect', acceptance: 'Locate the handover.' }] });
  const doc = readFileSync(new URL('./CODEMODE.md', import.meta.url), 'utf8');
  const recipe = JSON.parse(doc.match(/```json\n([\s\S]+?)\n```/)[1]);
  const run = (script, pass = true) => agent.call('memory_recipe', { action: 'run', version: 1, script }, pass);
  const ready = await agent.call('memory_recipe', recipe);
  assert.deepEqual(ready, { version: 1, calls: 2, value: { action: 'inspect_live_state', stage: 'inspect', sources: [] } });
  assert.deepEqual(ok(f, f.db, ['codemode', ...scope], recipe), ready);
  await agent.call('work_task', { action: 'wait', id: task, expected_revision: 1, detail: 'Awaiting visitor reply.' });
  assert.deepEqual(await agent.call('memory_recipe', recipe), { version: 1, calls: 1, value: { action: 'wait' } });
  assert.equal((await agent.call('work_task', { action: 'read', id: task })).revision, 2);
  const search = { as: 'found', call: 'memory_search', args: { query: 'riverside' } };
  const open = { as: 'note', call: 'memory_open', args: { id: { $ref: ['found', 'hits', 0, 'id'] } } };
  assert.deepEqual(await run({ steps: [search, open], return: { opened: { $ref: ['note', 'id'] },
    matches: { $map: { over: { $ref: ['found', 'hits'] }, as: 'hit', value: { $ref: ['hit', 'title'] } } } } }),
  { version: 1, calls: 2, value: { opened: 'launch', matches: ['Riverside launch'] } });
  const forbidden = { as: 'write', call: 'work_task', args: { action: 'done', id: task } };
  assert.equal((await run({ steps: [{ as: 'choose', if: false, then: { steps: [forbidden], return: null },
    else: { steps: [], return: null } }], return: null }, false)).error.code, 'codemode_tool');
  assert.equal((await run({ steps: [{ as: 'work', call: 'work_workflow', args: { action: 'propose', id: task } }], return: null }, false)).error.code, 'invalid_input');
  assert.equal((await run({ steps: [{ as: 'packet', call: 'work_evidence', args: { id: task, query: 'entrance' } }], return: null }, false)).error.code, 'invalid_input');
  assert.equal((await run({ steps: [search], return: { $ref: ['found', 'constructor'] } }, false)).error.code, 'invalid_input');
  assert.equal((await run({ steps: [search], return: { $ref: ['found', 'missing'] } }, false)).error.code, 'codemode_missing');
  assert.equal((await run({ steps: [], return: 'x'.repeat(16385) }, false)).error.code, 'codemode_limit');
  assert.equal((await run({ steps: Array.from({ length: 17 }, (_, i) => ({ as: `s${i}`, call: 'memory_status' })), return: null }, false)).error.code, 'codemode_limit');
  assert.equal((await run({ steps: [], return: { $map: { over: Array(21).fill(0), as: 'item', value: 0 } } }, false)).error.code, 'codemode_limit');
});

test('memory_tools prepares four reviewed operations and promotion changes status without changing node contents', { timeout: 15000 }, async t => {
  const f = fixture(t);
  ok(f, f.db, ['init']);
  const scope = ['--scope', 'yard/main'];
  const reader = await peer(t, f, scope);
  const operator = await peer(t, f, [...scope, '--operator']);
  const shared = await peer(t, f, [...scope, '--shared-read']);
  assert.ok(!(await shared.tools()).some(tool => ['memory_tools', 'work_followup'].includes(tool.name)));
  const tool = (args, pass = true) => reader.call('memory_tools', args, pass);
  const commit = (review, pass = true) => operator.call('memory_commit', { review, approved_id: review.approval_id }, pass);
  const id = 'visitor-access';
  const content = { kind: 'doctrine', title: 'Visitor access rule', body: 'Visitors enter at the west gate.',
    source: 'fixture:visitor-policy', authority: 'fixture:site-owner', applicability: 'During daytime', audience: 'shared' };
  const write = { action: 'write', id, content };
  const review = await tool(write);
  assert.equal(review.operation, 'node');
  assert.equal((await reader.call('memory_open', { id }, false)).error.code, 'not_found');
  await commit(review);
  const before = await reader.call('memory_open', { id });
  assert.equal(before.revision, 1);
  await commit(await tool({ action: 'write', id: 'visitor-source', content: { kind: 'source',
    title: 'Site access note', body: 'The site owner recorded the gate.', source: 'fixture:note' } }));
  await commit(await reader.call('memory_prepare', { operation: 'relationship', payload: { id: 'access-evidence', expected_revision: 0,
    type: 'supports', from: 'visitor-source', from_revision: 1, to: id, to_revision: 1, reason: 'Records the original gate.', source: 'fixture:note' } }));
  assert.equal((await reader.call('memory_related', { id })).hits[0].id, 'access-evidence');
  assert.equal((await tool(write, false)).error.code, 'conflict');
  const promote = { action: 'promote', id, expected_revision: 1, status: 'needs_review', reason: 'The site owner asked for a fresh access check.' };
  assert.equal((await tool({ ...promote, changes: { body: 'Rewrite it.' } }, false)).error.code, 'invalid_input');
  const statusReview = await tool(promote);
  const statusResult = await commit(statusReview);
  assert.equal(statusResult.result.revision, 2);
  const { revision, status, status_reason, ...rest } = await reader.call('memory_open', { id });
  const { revision: _beforeRev, ...original } = before;
  assert.deepEqual(rest, original);
  assert.equal(status, 'needs_review');
  assert.equal(status_reason, promote.reason);
  assert.equal(revision, 2);
  assert.equal((await commit(statusReview)).already_committed, true);
  assert.deepEqual(await reader.call('memory_open', { id, revision: 1 }), before);
  assert.deepEqual((await reader.call('memory_related', { id })).hits, []);
  assert.equal((await reader.call('memory_related', { id, include_stale: true })).hits[0].stale, true);
  assert.equal((await shared.call('memory_search', { query: 'Visitor access', status: 'needs_review' })).hits[0].status, 'needs_review');
  assert.equal((await tool({ ...promote, expected_revision: 2 }, false)).error.code, 'invalid_input');
  const pending = await tool({ ...promote, expected_revision: 2, status: 'satisfied' });
  const revisionReview = await tool({ action: 'patch', id, expected_revision: 2, changes: { body: 'Visitors enter at the south gate.' } });
  await commit(revisionReview);
  assert.equal((await commit(pending, false)).error.code, 'conflict');
  const patched = await reader.call('memory_open', { id });
  assert.equal(patched.status, 'needs_review');
  assert.equal(patched.authority, before.authority);
  assert.equal(patched.applicability, before.applicability);
  assert.equal(patched.body, 'Visitors enter at the south gate.');
  await commit(await tool({ action: 'delete', id, expected_revision: 3 }));
  assert.equal((await reader.call('memory_open', { id }, false)).error.code, 'not_found');
  assert.equal((await reader.call('memory_open', { id, revision: 3 })).body, patched.body);
  assert.equal((await tool({ ...promote, expected_revision: 4 }, false)).error.code, 'not_found');
});

test('schema 9 upgrades existing node history and native discovery exposes independent scoped follow-ups', { timeout: 15000 }, async t => {
  const f = fixture(t);
  const original = ok(f, f.db, ['init']);
  const plan = ok(f, f.db, ['plan'], create());
  ok(f, f.db, ['apply', plan.plan_id], plan);
  const db = new DatabaseSync(f.db);
  try { db.exec('ALTER TABLE nodes DROP COLUMN status_reason; ALTER TABLE nodes DROP COLUMN status; PRAGMA user_version=9;'); }
  finally { db.close(); }
  const migrated = ok(f, f.db, ['init']);
  assert.equal(migrated.store_id, original.store_id);
  assert.equal(migrated.schema_version, 10);
  assert.deepEqual(ok(f, f.db, ['open', 'launch']), ok(f, f.db, ['open', 'launch', '1']));
  const scope = ['--scope', 'yard/main'];
  const discover = ok(f, f.db, ['tools', ...scope]);
  for (const name of ['memory_tools', 'work_note', 'work_task', 'work_followup', 'work_workflow']) {
    assert.ok(discover.tools.some(item => item.name === name));
    assert.match(discover.instructions, new RegExp(name));
  }
  const writer = await peer(t, f, [...scope, '--working-write']);
  const reader = await peer(t, f, scope);
  const other = await peer(t, f, ['--scope', 'yard/archive']);
  const follow = (action, args = {}, pass = true) => writer.call('work_followup', { action, ...args }, pass);
  await writer.call('work_note', { action: 'put', id: 'outline', expected_revision: 0, body: 'Visitor notes.' });
  const reminder = { id: 'call-owner', expected_revision: 0, body: 'Call the site owner when available.' };
  assert.equal((await reader.call('work_followup', { action: 'put', ...reminder }, false)).error.code, 'read_only');
  await writer.call('work_task', { action: 'add', id: 'access', title: 'Access', goal: 'Confirm access.' });
  const entry = await follow('put', { ...reminder, task_id: 'access', task_revision: 1 });
  assert.equal(entry.kind, 'followup');
  assert.deepEqual((await follow('list')).hits.map(item => item.id), ['call-owner']);
  assert.equal((await other.call('work_followup', { action: 'read', id: entry.id }, false)).error.code, 'not_found');
  assert.equal((await follow('archive', { id: 'outline', expected_revision: 1 }, false)).error.code, 'not_found');
  await follow('archive', { id: entry.id, expected_revision: 1 });
  assert.deepEqual((await follow('list')).hits, []);
  assert.equal((await writer.call('work_task', { action: 'read', id: 'access' })).status, 'open');
});

test('identity review holds ambiguous nodes and blocks a fresh workflow until promotion', t => {
  const f=fixture(t);
  ok(f,f.db,['init']);
  const put = args => ok(f,f.db,['plan'],args);
  const original={...create(),assertion:'Visitors must use the riverside entrance after sunset.'};
  apply(f,put(original));
  const candidate=put({...original,id:'alternative',assertion:'Visitors must use the riverside entrance after sunset!'});
  assert.equal(candidate.hold.status,'needs_review');
  apply(f,candidate);
  assert.equal(invoke(f,'memory_open',{id:'alternative'}).status,'needs_review');
  const id='review-site', steps=[{id:'check',action:'Check the notice.',acceptance:'The notice is current.',uses:['alternative']}];
  invoke(f,'work_task',{action:'add',id,title:'Check guidance',goal:'Check the entrance.',stages:[{id:'check',acceptance:steps[0].acceptance}]},workFlags);
  const request=(revision, pass=true)=>invoke(f,'work_workflow',{action:'propose',id,expected_revision:1,
    rationale:'Review the current notice.',working_rules:'Check the source.',keep:0,steps,sources:[{id:'alternative',revision}]},workFlags,pass);
  assert.equal(request(1,false).error.code,'guidance_changed');
  apply(f,put({action:'promote',id:'alternative',expected_revision:1,status:'active',status_reason:'Separate notices for different sites.'}));
  assert.ok(request(2).plan_id);
  const link={id:'depends',expected_revision:0,type:'depends-on',from:'alternative',from_revision:2,to:'launch',to_revision:1,
    reason:'This notice depends on the original.',source:'fixture:notice/page-2'};
  assert.equal(invoke(f,'memory_edge_plan',{...link,type:'requires-before'},[],false).error.code,'invalid_input');
  apply(f,invoke(f,'memory_edge_plan',link));
  apply(f,put({...original,expected_revision:1,assertion:'Use the west entrance.'}));
  assert.equal(request(2,false).error.code,'guidance_changed');
});
