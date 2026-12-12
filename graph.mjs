import { enumSchema, fail, fields, hash, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, selected, stringSchema as str, text, transaction } from './contract.mjs';

export const kinds = ['claim', 'observation', 'assumption', 'principle', 'doctrine', 'decision', 'procedure', 'action', 'source', 'model'];
export const relations = ['supports', 'challenges', 'depends-on', 'supersedes', 'applies-under', 'requires-before', 'contains'];
const spaces = ['facts', 'learnings', 'hypotheses'];
export const audiences = ['private', 'shared'];
export const nodeStatuses = ['active', 'needs_review', 'satisfied'];
export const audienceOf = row => row?.audience ?? 'private';
export const graphBatchLimit = 16;
const record = { action: enumSchema('put', 'retire'), id: idSchema, expected_revision: int(0) };
export const nodeFields = { kind: enumSchema(...kinds), title: str(160), assertion: str(1000), body: str(8192), source: str(1024),
  space: enumSchema(...spaces), authority: str(1024), applicability: str(2048), attribution: str(512) };
const edgeFields = { type: enumSchema(...relations), from: idSchema, from_revision: int(1), to: idSchema, to_revision: int(1), reason: str(2048), source: str(1024) };
export const graphSchemas = {
  search: object({ query: str(200), kind: enumSchema(...kinds), space: enumSchema(...spaces), status: enumSchema(...nodeStatuses), limit: int(1, 20), after: idSchema }, ['query']),
  open: object({ id: idSchema, revision: int(1) }, ['id']),
  plan: object({ ...record, action: enumSchema('put', 'retire', 'promote'), ...nodeFields, audience: enumSchema(...audiences),
    status: enumSchema(...nodeStatuses), status_reason: str(1000) }, ['id', 'expected_revision']),
  edgeOpen: object({ id: idSchema, revision: int(1) }, ['id']),
  edgePlan: object({ ...record, ...edgeFields, audience: enumSchema(...audiences) }, ['id', 'expected_revision']),
  related: object({ id: idSchema, type: enumSchema(...relations), direction: enumSchema('in', 'out', 'both'), include_stale: { type: 'boolean' }, limit: int(1, 20), after: idSchema }, ['id']),
};
export const graphDDL = `
CREATE TABLE nodes (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN (${kinds.map(x => `'${x}'`).join(',')})),
  title TEXT NOT NULL, assertion TEXT NOT NULL CHECK (instr(assertion, char(10))=0 AND instr(assertion, char(13))=0),
  body TEXT NOT NULL, source TEXT NOT NULL, space TEXT, authority TEXT, applicability TEXT, attribution TEXT,
  retired INTEGER NOT NULL CHECK (retired IN (0,1))
) STRICT;
CREATE TABLE node_versions (
  id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(id,revision)
) STRICT;
CREATE TABLE relationships (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL, type TEXT NOT NULL CHECK (type IN (${relations.map(x => `'${x}'`).join(',')})),
  from_id TEXT NOT NULL REFERENCES nodes(id), from_revision INTEGER NOT NULL,
  to_id TEXT NOT NULL REFERENCES nodes(id), to_revision INTEGER NOT NULL,
  reason TEXT NOT NULL, source TEXT NOT NULL, retired INTEGER NOT NULL CHECK (retired IN (0,1)),
  FOREIGN KEY(from_id,from_revision) REFERENCES node_versions(id,revision),
  FOREIGN KEY(to_id,to_revision) REFERENCES node_versions(id,revision)
) STRICT;
CREATE INDEX relation_from ON relationships(from_id,id);
CREATE INDEX relation_to ON relationships(to_id,id);
CREATE TABLE graph_receipts (
  plan_id TEXT PRIMARY KEY, target TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL
) STRICT;
CREATE TABLE relationship_versions (
  id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(id,revision)
) STRICT;`;

// Run once on both fresh and upgraded stores. Missing audience in old snapshots is private.
export const audienceMigration = ['nodes', 'relationships'].map(table => `
ALTER TABLE ${table} ADD COLUMN audience TEXT NOT NULL DEFAULT 'private' CHECK (audience IN ('private','shared'));
CREATE TRIGGER ${table}_audience_immutable BEFORE UPDATE OF audience ON ${table}
WHEN NEW.audience <> OLD.audience BEGIN SELECT RAISE(ABORT, 'Graph audience is immutable'); END;`).join('\n');
export const nodeStatusMigration = `
  ALTER TABLE nodes ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','needs_review','satisfied'));
  ALTER TABLE nodes ADD COLUMN status_reason TEXT;
`;

function classify(target, args) {
  fields(args, Object.keys((target === 'node' ? graphSchemas.plan : graphSchemas.edgePlan).properties));
  const action = selected(args.action ?? 'put', target === 'node' ? ['put', 'retire', 'promote'] : ['put', 'retire'], 'action');
  const base = { action, id: id(args.id), expected_revision: number(args.expected_revision, 'expected_revision', 0) };
  if (action === 'retire') { fields(args, Object.keys(record)); return base; }
  if (action === 'promote') {
    fields(args, ['action', 'id', 'expected_revision', 'status', 'status_reason']);
    return { ...base, status: selected(args.status, nodeStatuses, 'node status'),
      status_reason: text(args.status_reason, 'status reason', 1000) };
  }
  if (target === 'node' && (args.status !== undefined || args.status_reason !== undefined)) invalid('Use a status-only promotion to change node status.');
  if (args.audience !== undefined) base.audience = selected(args.audience, audiences, 'audience');
  if (target === 'relationship') {
    const from = id(args.from), to = id(args.to);
    if (from === to) invalid('A relationship needs two distinct endpoints.');
    return { ...base, type: selected(args.type, relations, 'relation type'), from_id: from, to_id: to,
      from_revision: number(args.from_revision, 'from_revision', 1), to_revision: number(args.to_revision, 'to_revision', 1),
      reason: text(args.reason, 'reason', 2048), source: text(args.source, 'source', 1024, true) };
  }
  const kind = selected(args.kind ?? 'observation', kinds, 'node kind');
  const title = text(args.title, 'title', 160, true);
  return { ...base, kind, title, assertion: text(args.assertion ?? title, 'assertion', 1000, true),
    body: text(args.body, 'body', 8192), source: text(args.source, 'source', 1024, true),
    space: args.space == null ? null : selected(args.space, spaces, 'space'),
    authority: args.authority == null && !['principle', 'doctrine'].includes(kind) ? null : text(args.authority, 'authority reference', 1024, true),
    applicability: args.applicability == null ? null : text(args.applicability, 'applicability', 2048),
    attribution: args.attribution == null ? null : text(args.attribution, 'attribution', 512, true) };
}
function forWire(target, change) {
  if (target === 'relationship' && change.action === 'put') {
    const { from_id, to_id, ...rest } = change;
    return { ...rest, from: from_id, to: to_id };
  }
  return change;
}
function view(row) {
  if (!row) return null;
  const result = { ...row, retired: Boolean(row.retired) };
  // Preserve the existing wire shape and v2 plan seals for default/private records.
  if (result.audience === 'private') delete result.audience;
  if (result.status_reason == null) {
    delete result.status_reason;
    if (result.status === 'active') delete result.status;
  }
  return result;
}
const kindsSQL = { node: ['nodes', 'node_versions'], relationship: ['relationships', 'relationship_versions'] };
const capacities = { node: 10000, relationship: 40000 };
const activeShared = row => row && !row.retired && row.audience === 'shared';

export function graph(db, store_id, canApply, shared = false) {
  const current = (target, key) => view(db.prepare(`SELECT * FROM ${kindsSQL[target][0]} WHERE id=?`).get(key));
  const node = key => current('node', key);
  const visible = (target, row) => activeShared(row) && (target === 'node' || (activeShared(node(row.from_id)) && activeShared(node(row.to_id))));
  function open(target, args) {
    fields(args, ['id', 'revision']);
    const key = id(args.id);
    const revision = args.revision === undefined ? undefined : number(args.revision, 'revision', 1);
    const missing = () => fail('not_found', 'No matching record in this collection.');
    const read = () => {
      if (shared || revision === undefined) {
        const head = current(target, key);
        if (!head || head.retired || (shared && !visible(target, head))) missing();
        if (revision === undefined) return head;
      }
      const row = db.prepare(`SELECT snapshot FROM ${kindsSQL[target][1]} WHERE id=? AND revision=?`).get(key, revision);
      if (!row) missing();
      const snapshot = JSON.parse(row.snapshot);
      if (shared && !visible(target, snapshot)) missing();
      return snapshot;
    };
    return shared ? transaction(db, read, false) : read();
  }
  function check(target, change, before, endpoint = node) {
    const revision = before?.revision ?? 0;
    if (revision !== change.expected_revision) fail('conflict', `Current revision: ${revision}. Read it and prepare a fresh plan.`);
    if (revision === Number.MAX_SAFE_INTEGER) fail('capacity', 'This record has reached its revision limit.');
    if (change.action === 'retire' && (!before || before.retired)) fail('not_found', 'Retirement requires an active record.');
    if (change.action === 'promote') {
      if (!before || before.retired) fail('not_found', 'Promotion requires a non-retired node.');
      if ((before.status ?? 'active') === change.status) invalid('Choose a different node status.');
    }
    if (before && change.audience !== undefined && change.audience !== audienceOf(before)) {
      invalid('Audience is immutable; use a new ID for a different audience.');
    }
    if (target === 'relationship' && change.action === 'put') {
      if (before && (before.from_id !== change.from_id || before.to_id !== change.to_id)) invalid('Use a new relationship ID for different endpoints.');
      const left = endpoint(change.from_id), right = endpoint(change.to_id);
      if (!left || !right || left.retired || right.retired || left.revision !== change.from_revision || right.revision !== change.to_revision) {
        fail('endpoint_changed', endpoint === node ? 'Open both active endpoints and plan against their current revisions.'
          : 'Plan against both projected active endpoint revisions.');
      }
      if (change.type === 'requires-before' && (left.kind !== 'action' || right.kind !== 'action')) invalid('Ordering requires two actions.');
      if (change.type === 'contains' && left.kind !== 'procedure') invalid('Only procedures contain workflow members.');
      if (['requires-before','depends-on','contains','applies-under'].includes(change.type) &&
          [left,right].some(n => n.status === 'needs_review')) invalid('Review both workflow endpoints first.');
      if ((change.audience ?? audienceOf(before)) === 'shared' && (!activeShared(left) || !activeShared(right))) {
        invalid('A shared relationship requires two shared nodes.');
      }
    }
  }
  function identityHold(target, change, before, projected = new Map()) {
    if (target !== 'node' || change.action !== 'put' || before?.assertion === change.assertion) return;
    const terms = value => new Set(value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu));
    const tokens = terms(change.assertion);
    if (tokens.size < 5) return;
    const audience = change.audience ?? audienceOf(before);
    const rows = db.prepare('SELECT id,revision,assertion FROM nodes WHERE retired=0 AND audience=? AND kind=? ORDER BY id').iterate(audience,change.kind);
    function* candidates() {
      for (const row of rows) if (!projected.has(row.id)) yield row;
      for (const {after} of projected.values()) if (!after.retired && after.kind === change.kind && audienceOf(after) === audience) yield after;
    }
    for (const row of candidates()) {
      if (row.id === change.id) continue;
      const other = terms(row.assertion);
      let common = 0;
      for (const token of tokens) if (other.has(token)) common++;
      if (common >= 0.85 * (tokens.size + other.size - common)) {
        return { status:'needs_review', status_reason:'Compare with ' + row.id + ' at revision ' + row.revision + ' before promotion.' };
      }
    }
  }
  function seal(target, change, before, hold = identityHold(target,change,before)) {
    const envelope = { version: 2, store_id, target, change: forWire(target, change), before, ...(hold ? { hold } : {}) };
    return { ...envelope, plan_id: hash(envelope) };
  }
  function plan(target, args) {
    if (shared) fail('read_only', 'This connection only reads shared knowledge.');
    const change = classify(target, args);
    return transaction(db, () => {
      const before = current(target, change.id);
      check(target, change, before);
      return seal(target, change, before);
    }, false);
  }
  function checkCapacity(target, added) {
    if (added && db.prepare(`SELECT count(*) AS n FROM ${kindsSQL[target][0]}`).get().n + added > capacities[target]) {
      fail('capacity', 'This collection has reached its graph record limit.');
    }
  }
  function project(change, before) {
    const retired = change.action === 'retire';
    const status = change.action === 'promote' ? { status: change.status, status_reason: change.status_reason }
      : before?.status === undefined ? {} : { status: before.status, status_reason: before.status_reason };
    const { action: _action, expected_revision: _expected, ...data } = retired || change.action === 'promote' ? before : change;
    return view({ ...data, ...status, revision: change.expected_revision + 1, retired, audience: change.audience ?? audienceOf(before) });
  }
  function save(target, row) {
    const [table, versions] = kindsSQL[target];
    const featureColumns = target === 'node'
      ? ['kind', 'title', 'assertion', 'body', 'source', 'space', 'authority', 'applicability', 'attribution', 'status', 'status_reason']
      : ['type', 'from_id', 'from_revision', 'to_id', 'to_revision', 'reason', 'source'];
    const keys = ['id', 'revision', ...featureColumns, 'retired', 'audience'];
    const values = { ...row, retired: Number(row.retired), audience: audienceOf(row), status: row.status ?? 'active', status_reason: row.status_reason ?? null };
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})
      ON CONFLICT(id) DO UPDATE SET ${keys.slice(1).map(key => `${key}=excluded.${key}`).join(',')}`).run(...keys.map(key => values[key]));
    db.prepare(`INSERT INTO ${versions} VALUES (?,?,?)`).run(row.id, row.revision, JSON.stringify(row));
  }
  function batch(args, preview = false) {
    if (shared || (!preview && !canApply)) fail('read_only', 'Use the operator connection to apply a graph batch.');
    fields(args, ['nodes', 'edges']);
    const nodes = args.nodes === undefined ? [] : args.nodes, edges = args.edges === undefined ? [] : args.edges;
    if (!Array.isArray(nodes) || !Array.isArray(edges) || nodes.length + edges.length < 1 || nodes.length + edges.length > graphBatchLimit) {
      invalid(`Supply one to ${graphBatchLimit} total node and edge changes.`);
    }
    return transaction(db, () => {
      function changes(target, entries, endpoint) {
        const result = new Map();
        let added = 0;
        for (const entry of entries) {
          const change = classify(target, entry);
          if (result.has(change.id)) invalid('A batch may change a given record ID only once per record type.');
          const before = current(target, change.id);
          check(target, change, before, endpoint);
          result.set(change.id, { before, after: { ...project(change, before), ...identityHold(target,change,before,result) } });
          if (!before) added++;
        }
        checkCapacity(target, added);
        return result;
      }
      const nodeChanges = changes('node', nodes);
      const edgeChanges = changes('relationship', edges, key => nodeChanges.get(key)?.after ?? node(key));
      const result = { nodes: [...nodeChanges.values()], edges: [...edgeChanges.values()] };
      if (!preview) {
        for (const { after } of result.nodes) save('node', after);
        for (const { after } of result.edges) save('relationship', after);
      }
      return result;
    }, !preview);
  }
  const bounds = args => ({ limit: number(args.limit === undefined ? 10 : args.limit, 'limit', 1, 20), after: args.after === undefined ? '' : id(args.after) });
  const page = (rows, limit) => ({ hits: rows.slice(0, limit), next_after: rows.length > limit ? rows[limit - 1].id : null });
  return {
    semanticRows() {
      return db.prepare(`SELECT id,revision,kind,title,assertion,body,source,applicability FROM nodes
        WHERE retired=0 ${shared ? "AND audience='shared'" : ''} ORDER BY id`).all();
    },
    search(args) {
      fields(args, Object.keys(graphSchemas.search.properties));
      const query = text(args.query, 'query', 200).trim();
      const { limit, after } = bounds(args);
      const kind = args.kind === undefined ? null : selected(args.kind, kinds, 'node kind');
      const space = args.space === undefined ? null : selected(args.space, spaces, 'space');
      const status = args.status === undefined ? null : selected(args.status, nodeStatuses, 'node status');
      const rows = db.prepare(`SELECT id,revision,kind,title,assertion,source,status FROM nodes
        WHERE id > ? AND retired=0 ${shared ? "AND audience='shared'" : ''} AND (? IS NULL OR kind=?) AND (? IS NULL OR space=?) AND
          (? IS NULL OR status=?) AND (instr(lower(id),lower(?)) OR instr(lower(title),lower(?)) OR instr(lower(assertion),lower(?)) OR instr(lower(body),lower(?)))
        ORDER BY id LIMIT ?`).all(after, kind, kind, space, space, status, status, query, query, query, query, limit + 1);
      return page(rows.map(({ status, ...row }) => status === 'active' ? row : { ...row, status }), limit);
    },
    open: args => open('node', args), edgeOpen: args => open('relationship', args),
    plan: args => plan('node', args), edgePlan: args => plan('relationship', args), batch,
    related(args) {
      fields(args, Object.keys(graphSchemas.related.properties));
      const key = id(args.id);
      const direction = selected(args.direction ?? 'both', ['in', 'out', 'both'], 'direction');
      const relation = args.type === undefined ? null : selected(args.type, relations, 'relation type');
      if (args.include_stale !== undefined && typeof args.include_stale !== 'boolean') invalid('Use a boolean include_stale.');
      const { limit, after } = bounds(args);
      return transaction(db, () => {
        const head = node(key);
        if (!head || head.retired || (shared && !activeShared(head))) fail('not_found', 'Open an active node before reading its relationships.');
        const stale = "(a.status='needs_review' OR b.status='needs_review' OR a.retired=1 OR b.retired=1 OR a.revision<>r.from_revision OR b.revision<>r.to_revision)";
        const matches = direction === 'in' ? 'r.to_id = ?' : direction === 'out' ? 'r.from_id = ?' : '(r.from_id = ? OR r.to_id = ?)';
        const ids = direction === 'both' ? [key, key] : [key];
        const rows = db.prepare(`SELECT r.*,${stale} AS stale FROM relationships r
          JOIN nodes a ON r.from_id=a.id JOIN nodes b ON r.to_id=b.id
          WHERE r.id > ? AND r.retired=0 AND ${matches} AND (? IS NULL OR r.type=?) AND (? OR NOT ${stale})
          ${shared ? "AND r.audience='shared' AND a.audience='shared' AND b.audience='shared' AND a.retired=0 AND b.retired=0" : ''}
          ORDER BY r.id LIMIT ?`).all(after, ...ids, relation, relation, Number(args.include_stale ?? false), limit + 1);
        return { node: { id: key, revision: head.revision }, ...page(rows.map(row => ({ ...view(row), stale: Boolean(row.stale) })), limit) };
      }, false);
    },
    apply(args, approved) {
      if (!canApply || shared) fail('read_only', 'Use the operator CLI to apply a plan.');
      fields(args, ['version', 'store_id', 'target', 'change', 'before', 'hold', 'plan_id']);
      if (args.store_id !== store_id) fail('wrong_store', 'Use the database that produced this plan.');
      const target = selected(args.target, Object.keys(kindsSQL), 'plan target');
      const change = classify(target, args.change);
      if (args.version !== 2 || typeof approved !== 'string' || args.plan_id !== approved || seal(target, change, args.before, args.hold ?? null).plan_id !== approved) {
        fail('plan_mismatch', 'Use the original plan and its exact approved plan ID.');
      }
      return transaction(db, () => {
        const already = db.prepare('SELECT target,id,revision FROM graph_receipts WHERE plan_id=?').get(approved);
        if (already) return { ...already, plan_id: approved, already_applied: true };
        const before = current(target, change.id);
        check(target, change, before);
        if (seal(target, change, before).plan_id !== approved) fail('plan_mismatch', 'The approved plan differs from the current record.');
        checkCapacity(target, before ? 0 : 1);
        const row = { ...project(change, before), ...identityHold(target,change,before) };
        save(target, row);
        db.prepare('INSERT INTO graph_receipts VALUES (?,?,?,?)').run(approved, target, row.id, row.revision);
        return { target, id: row.id, revision: row.revision, plan_id: approved, already_applied: false };
      });
    },
  };
}
