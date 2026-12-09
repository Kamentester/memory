import { enumSchema, fail, fields, hash, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, selected, stringSchema as str, text, transaction } from './contract.mjs';
import { audienceOf, audiences, graphBatchLimit, graphSchemas } from './graph.mjs';

export const maintenanceDDL = `CREATE TABLE knowledge_accounts (
  id TEXT NOT NULL, revision INTEGER NOT NULL, current INTEGER NOT NULL CHECK (current IN (0,1)),
  audience TEXT NOT NULL CHECK (audience IN ('private','shared')),
  retired INTEGER NOT NULL CHECK (retired IN (0,1)), snapshot TEXT NOT NULL,
  PRIMARY KEY (id,revision)
) STRICT;
CREATE UNIQUE INDEX knowledge_account_head ON knowledge_accounts(id) WHERE current=1;`;
const accountLimit = 10000;
const memberLimit = 32;
const impactLimit = 20;
const ref = { id: idSchema, revision: int(1) };
const refSchema = object(ref, Object.keys(ref));
const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const sourceSchema = object({ ...ref, uri: str(2048), sha256: digest }, ['id', 'revision', 'uri', 'sha256']);
const list = (items, maxItems, minItems = 0) => ({ type: 'array', items, maxItems, minItems });
const accountRecord = { action: enumSchema('put', 'retire'), id: idSchema, expected_revision: int(0) };
const audienceSchema = enumSchema(...audiences);
const accountSchema = object({ ...accountRecord, audience: audienceSchema, source: sourceSchema,
  members: { ...list(refSchema, memberLimit, 1), uniqueItems: true } }, ['id', 'expected_revision']);
export const batchSchema = object({ nodes: list(graphSchemas.plan, graphBatchLimit), edges: list(graphSchemas.edgePlan, graphBatchLimit),
  accounts: list(accountSchema, graphBatchLimit) });
const targets = ['node', 'relationship', 'account'];
export const maintenanceSchema = object({ action: enumSchema('read', 'impact'), target: enumSchema(...targets),
  ...ref, audience: audienceSchema }, ['action', 'id']);

function cite(value) {
  fields(value, ['id', 'revision']);
  return { id: id(value.id), revision: number(value.revision, 'node revision', 1) };
}
function sourceRef(value) {
  fields(value, Object.keys(sourceSchema.properties));
  const { uri, sha256, ...node } = value;
  const original = text(uri, 'original URI', 2048, true);
  if (!/^[a-z][a-z0-9+.-]*:/i.test(original) || /\s/u.test(original) || !URL.canParse(original)) invalid('Supply an absolute original URI.');
  if (typeof sha256 !== 'string' || sha256.length !== 64 || !/^[a-f0-9]{64}$/.test(sha256)) invalid('Supply a lowercase SHA-256 digest.');
  return { ...cite(node), uri: original, sha256 };
}
function memberRefs(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > memberLimit) invalid(`Supply one to ${memberLimit} member references.`);
  const result = Array.from(value, cite);
  if (new Set(result.map(item => `${item.id}@${item.revision}`)).size !== result.length) invalid('Each member reference must be distinct.');
  return result;
}
const parsed = row => row ? JSON.parse(row.snapshot) : null;
const pointer = row => ({ id: row.id, revision: row.revision, audience: audienceOf(row) });
const indexed = entries => new Map(entries.map(({ after }) => [after.id, after]));
const refsIn = account => [account.source, ...account.members];
const outcome = (row, otherwise) => !row ? otherwise : row.retired ? 'retired' : 'updated';
function summarize(rows) {
  const hits = rows.slice(0, impactLimit);
  const omitted = rows.slice(impactLimit);
  // Bind the whole impact to review even when only the first page fits in the envelope.
  return { count: rows.length, hits, omitted: omitted.length, ...(omitted.length ? { omitted_hash: hash(omitted) } : {}) };
}
function graphLookup(open, args) {
  try { return open(args); }
  catch (error) { if (error.code === 'not_found') return null; throw error; }
}

export function knowledgeMaintenance(db, graph, { operator = false, shared = false } = {}) {
  const head = key => parsed(db.prepare('SELECT snapshot FROM knowledge_accounts WHERE id=? AND current=1').get(key));
  const missingAccount = () => fail('not_found', 'No account matches the requested audience and revision.');
  function accountVisible(account) {
    return account?.audience === 'shared' && !account.retired && refsIn(account).every(({ id, revision }) => {
      const current = graphLookup(graph.open, { id });
      if (current?.audience !== 'shared') return false;
      const pinned = current.revision === revision ? current : graphLookup(graph.open, { id, revision });
      return pinned?.audience === 'shared' && !pinned.retired;
    });
  }
  function readAccount(key, revision, audience) {
    if (shared && audience !== 'shared') missingAccount();
    const current = head(key);
    if (current?.audience !== audience || (shared && !accountVisible(current))) missingAccount();
    if (revision === undefined || revision === current.revision) {
      if (revision === undefined && current.retired) missingAccount();
      return current;
    }
    const snapshot = parsed(db.prepare('SELECT snapshot FROM knowledge_accounts WHERE id=? AND revision=? AND audience=?').get(key, revision, audience));
    if (!snapshot || (shared && !accountVisible(snapshot))) missingAccount();
    return snapshot;
  }
  function changeAccount(args, before, nextNodes) {
    const action = selected(args?.action ?? 'put', ['put', 'retire'], 'account action');
    fields(args, Object.keys((action === 'retire' ? accountRecord : accountSchema.properties)));
    const key = id(args.id), expected = number(args.expected_revision, 'expected_revision', 0);
    if ((before?.revision ?? 0) !== expected) fail('conflict', 'Read the current account revision and prepare a fresh change.');
    if (expected === Number.MAX_SAFE_INTEGER) fail('capacity', 'This account has reached its revision limit.');
    const revision = expected + 1;
    if (action === 'retire') {
      if (!before || before.retired) fail('not_found', 'Retirement requires an active account.');
      return { ...before, revision, retired: true };
    }
    const audience = args.audience === undefined ? audienceOf(before) : selected(args.audience, audiences, 'audience');
    if (before && before.audience !== audience) invalid('Audience is immutable; use a new ID for a different audience.');
    const source = sourceRef(args.source), members = memberRefs(args.members);
    function verify({ id, revision }) {
      const current = nextNodes.get(id) ?? graphLookup(graph.open, { id });
      const pinned = current && !current.retired && (current.revision === revision ? current : graphLookup(graph.open, { id, revision }));
      if (!pinned || pinned.retired) fail('endpoint_changed', 'Account references must pin active node revisions with active projected heads.');
      if (audience === 'shared' && (current.audience !== 'shared' || pinned.audience !== 'shared')) invalid('A shared account requires shared source and member nodes.');
      return pinned;
    }
    if (verify(source).kind !== 'source') invalid('An account source must reference a node of kind source.');
    for (const member of members) verify(member);
    return { id: key, revision, audience, source, members, retired: false };
  }
  function impact(target, record, nextEdges = new Map(), nextAccounts = new Map()) {
    let edges = [], accounts = [];
    if (target === 'node') {
      edges = db.prepare(`SELECT r.id,r.revision,r.audience,r.type,r.from_id,r.from_revision,r.to_id,r.to_revision FROM relationships r
        JOIN nodes a ON a.id=r.from_id JOIN nodes b ON b.id=r.to_id
        WHERE r.retired=0 AND (r.from_id=? OR r.to_id=?)
        ${shared ? "AND r.audience='shared' AND a.audience='shared' AND b.audience='shared' AND a.retired=0 AND b.retired=0" : ''}
        ORDER BY r.id`).all(record.id, record.id).map(row => ({ ...row, disposition: outcome(nextEdges.get(row.id), 'stale') }));
      accounts = db.prepare(`SELECT snapshot FROM knowledge_accounts k WHERE current=1 AND retired=0
        AND (json_extract(k.snapshot,'$.source.id')=? OR EXISTS (SELECT 1 FROM json_each(k.snapshot,'$.members') m WHERE json_extract(m.value,'$.id')=?))
        ${shared ? `AND k.audience='shared'
          AND EXISTS (SELECT 1 FROM nodes n WHERE n.id=json_extract(k.snapshot,'$.source.id') AND n.retired=0 AND n.audience='shared')
          AND NOT EXISTS (SELECT 1 FROM json_each(k.snapshot,'$.members') m LEFT JOIN nodes n ON n.id=json_extract(m.value,'$.id')
            WHERE n.id IS NULL OR n.retired=1 OR n.audience<>'shared')` : ''}
        ORDER BY k.id`).all(record.id, record.id).map(row => {
        const account = parsed(row);
        return { ...pointer(account), ...(account.source.id === record.id ? { source_revision: account.source.revision } : {}),
          member_revisions: account.members.filter(member => member.id === record.id).map(member => member.revision),
          disposition: outcome(nextAccounts.get(account.id), 'reference_retired') };
      });
    }
    return { target, record: pointer(record), edges: summarize(edges), accounts: summarize(accounts) };
  }
  return {
    inspect(args) {
      fields(args, Object.keys(maintenanceSchema.properties));
      const action = selected(args.action, ['read', 'impact'], 'maintenance action');
      const key = id(args.id);
      const audience = () => args.audience === undefined ? (shared ? 'shared' : 'private') : selected(args.audience, audiences, 'audience');
      return transaction(db, () => {
        if (action === 'read') {
          fields(args, ['action', 'id', 'revision', 'audience']);
          const revision = args.revision === undefined ? undefined : number(args.revision, 'revision', 1);
          return readAccount(key, revision, audience());
        }
        const target = selected(args.target, targets, 'impact target');
        fields(args, target === 'account' ? ['action', 'target', 'id', 'audience'] : ['action', 'target', 'id']);
        const record = target === 'node' ? graph.open({ id: key }) : target === 'relationship' ? graph.edgeOpen({ id: key }) : readAccount(key, undefined, audience());
        if (shared && (record.audience !== 'shared' || (target === 'relationship' && ![record.from_id, record.to_id]
          .every(id => graphLookup(graph.open, { id })?.audience === 'shared')))) fail('not_found', 'No matching shared record.');
        return impact(target, record);
      }, false);
    },
    set(args, preview = false) {
      if (shared || (!preview && !operator)) fail('read_only', 'Use the operator connection to apply knowledge maintenance.');
      fields(args, Object.keys(batchSchema.properties));
      const entries = name => args[name] === undefined ? [] : args[name];
      const nodes = entries('nodes'), edges = entries('edges'), accounts = entries('accounts');
      const groups = [nodes, edges, accounts];
      if (!groups.every(Array.isArray) || !groups.some(group => group.length) || groups.reduce((n, group) => n + group.length, 0) > graphBatchLimit) {
        invalid(`Supply one to ${graphBatchLimit} total node, edge, and account changes.`);
      }
      return transaction(db, () => {
        const hasGraph = nodes.length || edges.length;
        const changes = hasGraph ? graph.batch({ nodes, edges }, true) : { nodes: [], edges: [] };
        const nextNodes = indexed(changes.nodes);
        const accountChanges = new Map();
        let added = 0;
        for (const entry of accounts) {
          const key = id(entry?.id);
          if (accountChanges.has(key)) invalid('A batch may change a given account ID only once.');
          const before = head(key);
          accountChanges.set(key, { before, after: changeAccount(entry, before, nextNodes) });
          if (!before) added++;
        }
        if (added && db.prepare('SELECT count(*) AS n FROM knowledge_accounts WHERE current=1').get().n + added > accountLimit) {
          fail('capacity', 'This collection has reached its account record limit.');
        }
        changes.accounts = [...accountChanges.values()];
        const nextEdges = indexed(changes.edges), nextAccounts = indexed(changes.accounts);
        const retirements = [['node', changes.nodes], ['relationship', changes.edges], ['account', changes.accounts]]
          .flatMap(([target, entries]) => entries.filter(({ after }) => after.retired).map(({ before }) => impact(target, before, nextEdges, nextAccounts)));
        if (!preview) {
          if (hasGraph) graph.batch({ nodes, edges });
          for (const { before, after } of changes.accounts) {
            if (before) db.prepare('UPDATE knowledge_accounts SET current=0 WHERE id=? AND current=1').run(after.id);
            db.prepare('INSERT INTO knowledge_accounts VALUES (?,?,1,?,?,?)')
              .run(after.id, after.revision, after.audience, Number(after.retired), JSON.stringify(after));
          }
        }
        return { ...changes, retirements };
      }, !preview);
    },
  };
}
