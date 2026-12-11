import { once } from 'node:events';
import { stdin, stdout, stderr } from 'node:process';
import { connect } from './store.mjs';
import { fail, MemoryError, objectSchema } from './contract.mjs';
import { graphSchemas } from './graph.mjs';
import { parseScope, workSchemas } from './work.mjs';
import { workflowSchema } from './workflow.mjs';
import { briefingSchema, ruleSchema } from './collaboration.mjs';
import { playbookSchema } from './playbook.mjs';
import { reasoning, reasoningSchema } from './reasoning.mjs';
import { modelStatus, semantic, semanticSchema } from './qmd.mjs';

const cap = 128 * 1024;
import { coachSchema, sessionProfileSchema } from './session-profile.mjs';
import { prepareSchema, commitSchema, reviewInput, reviewSchema } from './review.mjs';
import { packetSchema } from './task-evidence.mjs';
import { maintenanceSchema } from './knowledge-maintenance.mjs';
import { portableSchema } from './portable-exchange.mjs';
import { componentsSchema } from './blocks.mjs';
import { codemodeSchema, memoryCodemode } from './codemode.mjs';
import { decisionSchema } from './decision.mjs';
import { memoryToolsSchema, nodeTools } from './memory-tools.mjs';
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const info = { name: 'memory', version: '0.2.0' };
function runtime(store, profile, operator, shared) {
  let definitions = [
    ['memory_status', 'Read the collection, work scope, and enabled working access.', objectSchema({}), args => {
      if (Object.keys(args).length) fail('invalid_input', 'Status takes no arguments.');
      return store.state;
    }],
    ['memory_search', 'Call when the user refers to earlier work and a named fact is missing. Find nodes by literal text; narrow by type, space, or status. Open the relevant revision before relying on it.', graphSchemas.search, store.graph.search],
    ['memory_semantic_search', 'Use local QMD for hybrid retrieval over active knowledge nodes.', semanticSchema, args => semantic(store, args)],
    ['memory_qmd_status', 'Inspect QMD model roles and explain how the operator can select local GGUF files. Does not change settings.', objectSchema({}), modelStatus],
    ['memory_open', 'Open a node by ID for its contents and source. Pass a revision for a pinned reference. Omitted status means active; needs_review is not evidence of continued applicability.', graphSchemas.open, store.graph.open],
    ['memory_tools', 'For durable graph knowledge: write creates, patch edits selected fields, delete retires, and promote changes status only. Open the current revision before changing a node. Returns a review; show it to the operator and use a separate operator connection to commit.', memoryToolsSchema, nodeTools(store)],
    ['memory_plan', 'Prepare a reviewed node change. This saves nothing.', graphSchemas.plan, store.graph.plan],
    ['memory_related', 'Read one hop of typed relationships with pinned endpoint revisions.', graphSchemas.related, store.graph.related],
    ['memory_edge_open', 'Read a relationship by ID and optional revision.', graphSchemas.edgeOpen, store.graph.edgeOpen],
    ['memory_edge_plan', 'Prepare a reviewed relationship change. This saves nothing.', graphSchemas.edgePlan, store.graph.edgePlan],
    ['memory_review_schema', 'Read the payload schema for a reviewed operation.', reviewSchema, reviewInput],
    ['memory_prepare', 'Validate and preview a change for operator review. Saves nothing.', prepareSchema, store.review.prepare],
    ['work_task', 'List pending work or record task stages, blockers, and completion in this project and branch. Writes require working-write and the current task revision; a required check needs an operator receipt.', workSchemas.task, store.work.task, true],
    ['work_note', 'Store working context or a checkpoint, not durable guidance. For a checkpoint use checkpoint-<task_id>, task_id, and the current task_revision. Writes require working-write. Use work_followup for reminders.', workSchemas.note, store.work.note, true],
    ['work_followup', 'List reminders when resuming a scope. Put a pending next action; archive it after resolution. To link a task, supply its current revision. Put and archive require working-write. This does not change the task or graph.', workSchemas.followup, store.work.followup, true],
    ['work_recover', 'Call after interruption or when asked to continue. With no ID, list open and waiting tasks; with an ID, read its checkpoint, stage, and next route. On wait or stop, do not replay work.', workSchemas.recover, store.work.recover],
    ['work_workflow', 'Use context before planning, reason for an observed analytical gap, or propose with the current task revision. A proposal changes nothing until a separate operator reviews and commits it.', workflowSchema, store.work.workflow],
    ['working_rule', 'List or open confirmed collaboration rules in the connected scope.', ruleSchema, store.work.workingRules],
    ['work_briefing', 'Recommend one collaboration intervention from task state and observed context.', briefingSchema, store.work.briefing],
    ['work_context', 'Read a bounded task briefing and references to matching adopted guidance.', briefingSchema, store.work.taskContext],
    ['session_profile', 'Offer optional setup or read confirmed coaching and voice preferences.', sessionProfileSchema, store.work.profile],
    ['work_coach', 'Offer one collaboration tip when observed task conditions warrant it.', coachSchema, store.work.coach],
    ['work_playbook', 'Inspect adopted guidance or propose a reviewed workflow from a matching playbook.', playbookSchema, store.work.playbook],
    ['work_components', 'Find, read, or assemble versioned reusable blocks into a checked workflow proposal.', componentsSchema, store.work.components],
    ['memory_account', 'Read a source-backed account or call impact before proposing retirement. Inspect linked records and their exact revisions before deciding what should change.', maintenanceSchema, store.maintenance.inspect],
    ['memory_portable', 'Read the neutral starter pack or export a current plan without task evidence.', portableSchema, store.exchange.inspect],
    ['memory_decision', 'Prepare selected evidence for a local decision model or check the shape and current citations of its advisory output. Does not run the model or grant authority.', decisionSchema, store.decision],
    ['work_evidence', 'Read a bounded task packet with required revisions, block evidence state, and optional discovery.', packetSchema, args => {
      const { query, ...input } = args;
      const packet = store.work.evidencePacket(input);
      const cap = 8192;
      let result = packet;
      if (Buffer.byteLength(JSON.stringify(packet)) > cap) {
        const { stages, ...rest } = packet;
        result = { ...rest, omitted_stages: stages.length, instruction: 'Open work_recover or work_workflow for stage details.' };
      }
      if (query === undefined) return result;
      try {
        const { hits } = semantic(store, { query, limit: 4 });
        const must = new Set([...result.required, ...result.workflow].map(item => item.id));
        const suggestions = hits.filter(hit => !must.has(hit.id)).map(({ id, revision, score }) => ({ id, revision, score }));
        const withSuggestions = { ...result, discovery: { state: 'ranked', suggestions } };
        return Buffer.byteLength(JSON.stringify(withSuggestions)) <= cap ? withSuggestions : { ...result, discovery: { state: 'omitted' } };
      } catch (error) {
        if (error instanceof MemoryError && error.code === 'invalid_input') throw error;
        return { ...result, discovery: { state: 'unavailable' } };
      }
    }],
    ['reasoning', 'Inspect a reasoning profile, prepare or check a record, or request an effort recommendation.', reasoningSchema, reasoning(profile)],
  ];
  if (shared) {
    const allowed = new Set(['memory_status', 'memory_search', 'memory_open', 'memory_related', 'memory_edge_open', 'memory_account']);
    definitions = definitions.filter(([name]) => allowed.has(name));
  }
  if (!shared && !operator) definitions.push(['memory_recipe', 'Discover or compose bounded read-only Memory calls. Returns only the selected result.',
    codemodeSchema, memoryCodemode(definitions, store.readSnapshot)]);
  if (operator) definitions.push(['memory_commit', 'Commit the exact payload approved by the operator.',
    commitSchema, store.review.commit, 'operator']);
  return {
    instructions: shared
      ? 'This connection reads shared graph records only. Search by the named subject, then open the exact relevant node revision.'
      : 'Start with memory_status to confirm the collection and scope. When continuing work, call work_recover; wait on blockers and inspect live effects before retrying. Use work_task for progress, work_note for context, and work_followup for reminders. When a request refers to earlier work, search for the named fact and open its revision. Use work_workflow for reviewed plans and memory_tools for durable node changes. Only an operator commit can adopt guidance or commit a reviewed graph change. No skill or hook is required.',
    tools: definitions.map(([name, description, inputSchema, _run, workMutation]) => ({
      name, description, inputSchema, annotations: { readOnlyHint: !(workMutation === 'operator' || (workMutation && store.state.working_write)), openWorldHint: false },
    })),
    dispatch: new Map(definitions.map(([name, _description, _schema, run]) => [name, run])),
  };
}
const decode = new TextDecoder('utf-8', { fatal: true });
const encode = value => JSON.stringify(value);
const errorDetails = e => e instanceof MemoryError
  ? { code: e.code, message: e.message }
  : { code: 'unavailable', message: 'The local store could not complete the operation. Check the store and its permissions.' };
const usage = 'Usage: node memory.mjs <init|backup ABSOLUTE_PATH|mcp|tools|call TOOL|codemode|search QUERY [LIMIT [AFTER]]|open ID [REVISION]|plan|apply PLAN_ID|receipt|workflow-apply PLAN_ID|rule-set|guidance-set|profile-set> --db ABSOLUTE_PATH [--scope PROJECT/BRANCH] [--working-write] [--shared-read] [--operator (mcp only)] [--profile ABSOLUTE_JSON]';
async function emit(value) {
  if (!stdout.write(encode(value) + '\n')) await once(stdout, 'drain');
}
async function jsonInput() {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stdin) {
    bytes += chunk.length;
    if (bytes > cap) fail('invalid_input', 'JSON input exceeds 128 KiB.');
    chunks.push(chunk);
  }
  try { return JSON.parse(decode.decode(Buffer.concat(chunks, bytes))); }
  catch { fail('invalid_input', 'Supply one UTF-8 JSON value on stdin.'); }
}
async function* messages() {
  let pending = [];
  let bytes = 0;
  for await (const chunk of stdin) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      bytes += end - start;
      if (bytes > cap) fail('invalid_input', 'MCP frame exceeds 128 KiB.');
      pending.push(chunk.subarray(start, end));
      if (newline >= 0) {
        yield Buffer.concat(pending, bytes);
        pending = [];
        bytes = 0;
      }
      start = end + 1;
    }
  }
}
function protocol(api) {
  let version;
  let ready = false;
  return async function dispatch(message) {
    const id = message?.id;
    const err = (code, text) => ({ jsonrpc: '2.0', id: typeof id === 'string' || Number.isInteger(id) ? id : null, error: { code, message: text } });
    const ok = result => ({ jsonrpc: '2.0', id, result });
    if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || (id !== undefined && typeof id !== 'string' && !Number.isInteger(id))) {
      return err(-32600, 'Invalid request');
    }
    if (id === undefined) {
      if (message.method === 'notifications/initialized' && version) ready = true;
      return undefined;
    }
    const { method, params } = message;
    if (method === 'ping') return ok({});
    if (method === 'initialize') {
      if (version || typeof params?.protocolVersion !== 'string') return err(-32602, 'Invalid initialize parameters');
      version = versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0];
      return ok({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: info, instructions: api.instructions });
    }
    if (!ready) return err(-32002, 'Initialize the connection first');
    if (method === 'tools/list') return ok({ tools: api.tools });
    if (method !== 'tools/call') return err(-32601, 'Method not found');
    if (typeof params?.name !== 'string') return err(-32602, 'A tool name is required');
    const tool = api.dispatch.get(params.name);
    function result(data, isError = false) {
      return ok({ content: [{ type: 'text', text: encode(data) }], isError,
        ...(version >= '2025-06-18' && !isError ? { structuredContent: data } : {}) });
    }
    if (!tool) return result({ error: { code: 'unknown_tool', message: 'This connection does not expose that tool.' } }, true);
    try { return result(await tool(params.arguments === undefined ? {} : params.arguments)); }
    catch (error) { return result({ error: errorDetails(error) }, true); }
  };
}
async function serve(api) {
  const dispatch = protocol(api);
  for await (const line of messages()) {
    let request;
    try { request = JSON.parse(decode.decode(line)); }
    catch {
      await emit({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Cannot parse JSON' } });
      continue;
    }
    let reply;
    if (Array.isArray(request) && request.length > 16) {
      reply = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Use up to sixteen batch elements' } };
    } else if (Array.isArray(request) && request.length > 0) {
      reply = [];
      for (const message of request) {
        const response = await dispatch(message);
        if (response) reply.push(response);
      }
    } else {
      reply = await dispatch(request);
    }
    if (reply && (!Array.isArray(reply) || reply.length)) await emit(reply);
  }
}

const [command, ...args] = process.argv.slice(2);
const counts = new Map([['init', [0, 0]], ['backup', [1, 1]], ['mcp', [0, 0]], ['tools', [0, 0]], ['call', [1, 1]], ['codemode', [0, 0]],
  ['search', [1, 3]], ['open', [1, 2]], ['plan', [0, 0]], ['apply', [1, 1]], ['receipt', [0, 0]], ['workflow-apply', [1, 1]], ['rule-set', [0, 0]], ['guidance-set', [0, 0]], ['profile-set', [0, 0]]]);
function integerArg(arg) {
  if (!/^\d+$/.test(arg)) fail('invalid_input', 'Use a decimal integer.');
  return Number(arg);
}
function flags() {
  const positionals = [], options = new Map();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) { positionals.push(arg); continue; }
    if (!['--db', '--scope', '--profile', '--working-write', '--operator', '--shared-read'].includes(arg) || options.has(arg)) fail('invalid_input', usage);
    if (arg === '--working-write' || arg === '--operator' || arg === '--shared-read') { options.set(arg, true); continue; }
    if (!args[i + 1] || args[i + 1].startsWith('--')) fail('invalid_input', usage);
    options.set(arg, args[++i]);
  }
  return { positionals, options };
}
async function main() {
  if (command === '--help' || command === undefined) { stdout.write(usage + '\n'); return; }
  const { positionals, options } = flags();
  const [min, max] = counts.get(command) ?? [-1, -1];
  if (!options.has('--db') || positionals.length < min || positionals.length > max) fail('invalid_input', usage);
  const workingWrite = options.has('--working-write');
  const operatorConnection = options.has('--operator');
  const shared = options.has('--shared-read');
  if (command === 'backup' && options.size !== 1) fail('invalid_input', 'Use backup with only --db and the destination path. It copies the whole collection.');
  if (shared && (workingWrite || operatorConnection || !['mcp', 'tools', 'call'].includes(command))) {
    fail('invalid_input', 'Use --shared-read only for a read-only MCP or tool connection.');
  }
  if (operatorConnection && (command !== 'mcp' || workingWrite)) fail('invalid_input', 'Use --operator only on a separate MCP connection without --working-write.');
  if ((operatorConnection || workingWrite || ['receipt', 'workflow-apply', 'rule-set', 'guidance-set', 'profile-set'].includes(command)) && !options.has('--scope')) fail('invalid_input', 'An explicit project/branch scope is required for working changes.');
  const [a, b, c] = positionals;
  const store = connect(options.get('--db'), { scope: parseScope(options.get('--scope') ?? 'default/main'),
    init: command === 'init', apply: operatorConnection || command === 'apply', operator: operatorConnection || ['receipt', 'workflow-apply', 'rule-set', 'guidance-set', 'profile-set'].includes(command), workingWrite, shared });
  try {
    if (command === 'init') return await emit(store.state);
    if (command === 'backup') return await emit(await store.backup(a));
    if (command === 'apply') return await emit(store.graph.apply(await jsonInput(), a));
    if (command === 'receipt') return await emit(store.work.receipt(await jsonInput()));
    if (command === 'workflow-apply') return await emit(store.work.workflowApply(await jsonInput(), a));
    if (command === 'rule-set') return await emit(store.work.ruleSet(await jsonInput()));
    if (command === 'guidance-set') return await emit(store.work.guidanceSet(await jsonInput()));
    if (command === 'profile-set') return await emit(store.work.profileSet(await jsonInput()));
    if (command === 'search') return await emit(store.graph.search({ query: a, limit: b === undefined ? undefined : integerArg(b), after: c }));
    if (command === 'open') return await emit(store.graph.open({ id: a, revision: b === undefined ? undefined : integerArg(b) }));
    if (command === 'plan') return await emit(store.graph.plan(await jsonInput()));
    const api = runtime(store, options.get('--profile'), operatorConnection, shared);
    if (command === 'mcp') return await serve(api);
    if (command === 'tools') return await emit({ instructions: api.instructions, tools: api.tools });
    if (command === 'codemode') return await emit(api.dispatch.get('memory_recipe')(await jsonInput()));
    const handler = api.dispatch.get(a);
    if (!handler) fail('unknown_tool', 'Choose a tool from the tools command.');
    return await emit(handler(await jsonInput()));
  } finally { store.close(); }
}
try { await main(); }
catch (error) {
  process.exitCode = 2;
  const output = { error: errorDetails(error) };
  if (command === 'mcp') stderr.write(encode(output) + '\n');
  else await emit(output);
}
