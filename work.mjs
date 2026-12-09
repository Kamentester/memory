import { enumSchema, fail, fields, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, selected, stringSchema as str, text, transaction } from './contract.mjs';
import { workflows, workflowSchema } from './workflow.mjs';
import { collaboration } from './collaboration.mjs';
import { adoptions, boundedContext, methodSignals, playbookSchema } from './playbook.mjs';
import { sessionProfiles, coachSchema } from './session-profile.mjs';
import { componentRegistry, componentsSchema } from './blocks.mjs';
import { artifactProof, checkLinked, consumeReuse, parseLinks, proofSchema, reconcileEvidence, sourceStatus, taskEvidence } from './task-evidence.mjs';
import { acceptContribution, contributionSchema, inquiryRoute } from './inquiry.mjs';

const statuses = ['open', 'waiting', 'done'];
const noteKinds = ['note', 'checkpoint', 'followup'];
const taskActions = ['list', 'read', 'add', 'wait', 'resume', 'advance', 'rewind', 'done'];
const paging = { limit: int(1, 20), after: idSchema };
const stage = object({ id: idSchema, acceptance: str(500), check: idSchema }, ['id', 'acceptance']);
export const workSchemas = {
  task: object({ action: enumSchema(...taskActions), id: idSchema, expected_revision: int(1), title: str(160), goal: str(2000),
    stages: { type: 'array', maxItems: 8, items: stage }, knowledge_ids: { type: 'array', maxItems: 8, items: idSchema },
    method_signals: { type: 'array', maxItems: 8, uniqueItems: true, items: idSchema }, analysis: contributionSchema,
    status: enumSchema(...statuses), stage: idSchema, detail: str(2000), evidence: str(2000), cleanup: str(2000), ...paging }, ['action']),
  note: object({ action: enumSchema('list', 'read', 'put', 'archive'), id: idSchema, expected_revision: int(0), kind: enumSchema(...noteKinds),
    body: str(8192), task_id: idSchema, task_revision: int(1), ...paging }, ['action']),
  followup: object({ action: enumSchema('list', 'read', 'put', 'archive'), id: idSchema, expected_revision: int(0),
    body: str(8192), task_id: idSchema, task_revision: int(1), ...paging }, ['action']),
  recover: object({ id: idSchema, ...paging }),
  receipt: object({ id: idSchema, expected_revision: int(1), stage: idSchema, check: idSchema, success: { type: 'boolean' }, evidence: str(2000), artifacts: proofSchema },
    ['id', 'expected_revision', 'stage', 'check', 'success', 'evidence']),
};
export const workDDL = `
CREATE TABLE work_tasks (
  scope TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('open','waiting','done')), snapshot TEXT NOT NULL,
  PRIMARY KEY(scope,id)
) STRICT;
CREATE TABLE work_events (
  scope TEXT NOT NULL, task_id TEXT NOT NULL, revision INTEGER NOT NULL, event TEXT NOT NULL,
  snapshot TEXT NOT NULL, PRIMARY KEY(scope,task_id,revision), FOREIGN KEY(scope,task_id) REFERENCES work_tasks(scope,id)
) STRICT;
CREATE TABLE work_notes (
  scope TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL,
  body TEXT NOT NULL, task_id TEXT, task_revision INTEGER, archived INTEGER NOT NULL CHECK(archived IN (0,1)),
  PRIMARY KEY(scope,id), FOREIGN KEY(scope,task_id) REFERENCES work_tasks(scope,id)
) STRICT;
CREATE TABLE check_receipts (
  scope TEXT NOT NULL, task_id TEXT NOT NULL, task_revision INTEGER NOT NULL, stage TEXT NOT NULL,
  check_id TEXT NOT NULL, attempt INTEGER NOT NULL, success INTEGER NOT NULL CHECK(success IN (0,1)), evidence TEXT NOT NULL,
  PRIMARY KEY(scope,task_id,task_revision,stage,check_id,attempt), FOREIGN KEY(scope,task_id) REFERENCES work_tasks(scope,id)
) STRICT;`;

export function parseScope(value) {
  const parts = value.split('/');
  if (parts.length !== 2) invalid('Use a project/branch scope.');
  return parts.map(id).join('/');
}
const summary = task => ({ id: task.id, title: task.title, revision: task.revision, status: task.status, current_stage: task.stages[task.current]?.id ?? null });
const noteView = row => row ? { ...row, archived: Boolean(row.archived) } : null;
const bounds = args => ({ limit: number(args.limit === undefined ? 10 : args.limit, 'limit', 1, 20), after: args.after === undefined ? '' : id(args.after) });
const page = (rows, limit) => ({ hits: rows.slice(0, limit), next_after: rows.length > limit ? rows[limit - 1].id : null });
const stageView = (task, index) => task.stages[index]?.id ?? null;
function revisions(expected, actual, min = 0) {
  if (number(expected, 'expected_revision', min) !== actual) fail('conflict', `Current revision: ${actual}. Read it before changing this record.`);
}
function array(value, max, field) {
  if (!Array.isArray(value) || value.length > max) invalid(`Use an array of up to ${max} ${field}.`);
  return value;
}
export function work(db, scope, writable, operator, storeId) {
  const components = componentRegistry(db, scope, operator);
  const workflow = workflows(db, scope, storeId, components);
  const model = collaboration(db, scope, operator, storeId);
  const guidance = adoptions(db, scope, operator);
  const profiles = sessionProfiles(db, scope, operator);
  const requireWrite = () => { if (!writable) fail('read_only', 'Start with --working-write to change this scope.'); };
  function read(key, needed = true) {
    const row = db.prepare('SELECT snapshot FROM work_tasks WHERE scope=? AND id=?').get(scope, key);
    if (!row && needed) fail('not_found', 'No task with that ID in the connected scope.');
    return row ? JSON.parse(row.snapshot) : null;
  }
  const getNote = key => noteView(db.prepare('SELECT id,revision,kind,body,task_id,task_revision,archived FROM work_notes WHERE scope=? AND id=?').get(scope, key));
  function recentReceipt(task, current) {
    if (!current?.check) return null;
    const row = db.prepare(`SELECT attempt,success,evidence,artifacts FROM check_receipts
      WHERE scope=? AND task_id=? AND task_revision=? AND stage=? AND check_id=? ORDER BY attempt DESC LIMIT 1`)
      .get(scope, task.id, task.revision, current.id, current.check);
    if (!row) return null;
    const { artifacts, ...rest } = row;
    return { ...rest, success: Boolean(row.success), check: current.check, task_revision: task.revision,
      ...(artifacts ? { artifacts: JSON.parse(artifacts) } : {}) };
  }
  function save(task, action) {
    const snapshot = JSON.stringify(task);
    db.prepare(`INSERT INTO work_tasks VALUES (?,?,?,?,?) ON CONFLICT(scope,id) DO UPDATE
      SET revision=excluded.revision,status=excluded.status,snapshot=excluded.snapshot`).run(scope, task.id, task.revision, task.status, snapshot);
    db.prepare('INSERT INTO work_events VALUES (?,?,?,?,?)').run(scope, task.id, task.revision, action, snapshot);
    return { scope, ...task };
  }
  function scan(args, status) {
    const { limit, after } = bounds(args);
    const rows = db.prepare(`SELECT snapshot FROM work_tasks WHERE scope=? AND id > ?
      AND (? IS NULL OR status=?) ORDER BY id LIMIT ?`).all(scope, after, status, status, limit + 1);
    return { scope, ...page(rows.map(row => summary(JSON.parse(row.snapshot))), limit) };
  }
  function checkpointState(task) {
    const stored = getNote(`checkpoint-${task.id}`);
    const checkpoint = stored?.archived ? null : stored;
    return { checkpoint, status: !checkpoint ? 'missing' : checkpoint.task_revision === task.revision ? 'current' : 'stale' };
  }
  function workflowRoute(task) {
    const base = task.workflow ? workflow.context(task) : null;
    const required = sourceStatus(db, task.required_sources ?? []);
    if (!required.some(item => item.state === 'stale')) return base;
    return { ...base, source_state: base?.source_state ?? [], required_sources: required, next: null,
      action: task.status === 'open' ? 'review_plan' : (base?.action ?? 'review_plan') };
  }
  function taskPacket(args, task) {
    const checkpoint = checkpointState(task).status;
    const stage = task.stages[task.current];
    const receipt = recentReceipt(task, stage);
    const route = workflowRoute(task);
    const brief = model.brief(args, task, { route, receipt, checkpoint });
    return boundedContext({
      scope, id: task.id, revision: task.revision, status: task.status, current_stage: stage?.id ?? null,
      checkpoint, workflow_playbook: task.workflow?.playbook ?? null, workflow_recipe: task.workflow?.composition?.recipe ?? null,
    }, brief, guidance.select(args.signals), () => components.inspect({ action: 'route', signals: args.signals }));
  }
  const api = {
    evidencePacket(args) {
      fields(args, ['id']);
      return transaction(db, () => {
        const task = read(id(args.id));
        return { scope, ...taskEvidence(db, task, checkpointState(task).status,
          recentReceipt(task, task.stages[task.current]), workflowRoute(task)) };
      }, false);
    },
    evidenceSet(args, preview = false) {
      if (!preview && !operator) fail('read_only', 'Review task source changes on the operator connection.');
      return transaction(db, () => {
        const task = read(id(args?.id));
        if (task.status === 'done') fail('wrong_state', 'A completed task cannot change its required sources.');
        revisions(args.expected_revision, task.revision, 1);
        const required_sources = parseLinks(db, task, args);
        let next = { ...task, revision: task.revision + 1, required_sources };
        if (JSON.stringify(task.required_sources ?? []) !== JSON.stringify(required_sources)) {
          next = reconcileEvidence(task, { ...next, current: 0, accepted: [], reusable: [] });
        }
        if (preview) return { before: task, after: next };
        return save(next, 'evidence-bind');
      }, !preview);
    },
    blockSet: (args, preview) => components.set('block', args, preview),
    recipeSet: (args, preview, overlay) => components.set('recipe', args, preview, overlay),
    components(args) {
      fields(args, Object.keys(componentsSchema.properties));
      const action = selected(args.action, ['list', 'read', 'route', 'compose'], 'component action');
      return transaction(db, () => {
        if (action !== 'compose') return components.inspect(args);
        const task = read(id(args.task_id));
        const proposal = components.draft(args, task);
        const { principles, omitted } = guidance.select(args.signals);
        if (omitted.principles || principles.some(item => item.state !== 'current')) {
          fail('review_guidance', 'Review stale or excess adopted principles before composing.');
        }
        if (principles.length) {
          proposal.adopted_principles = principles.map(({ id, revision }) => ({ id, revision }));
          proposal.sources = principles.map(({ id, source_revision }) => ({ id, revision: source_revision }));
          proposal.steps = proposal.steps.map(step => ({ ...step, uses: principles.map(item => item.id) }));
        }
        return workflow.propose(task, proposal);
      }, false);
    },
    guidanceSet: guidance.set,
    playbook(args) {
      fields(args, Object.keys(playbookSchema.properties));
      const action = selected(args.action, ['list', 'read', 'propose', 'candidate'], 'playbook action');
      return transaction(db, () => {
        if (action === 'candidate') return guidance.candidate(args, read);
        if (action !== 'propose') return guidance.read(args);
        const task = read(id(args.task_id));
        return workflow.propose(task, guidance.draft(args, task));
      }, false);
    },
    profile: profiles.get,
    profileSet: profiles.set,
    coach(args) {
      fields(args, Object.keys(coachSchema.properties));
      const { observations, seen_tip, ...brief } = args;
      return transaction(db, () => {
        const task = read(id(brief.id));
        return profiles.coach(args, task, taskPacket(brief, task));
      }, false);
    },
    taskContext(args) {
      return transaction(db, () => taskPacket(args, read(id(args?.id))), false);
    },
    workingRules: model.rules,
    ruleSet: model.set,
    briefing(args) {
      return transaction(db, () => {
        const task = read(id(args?.id));
        return model.brief(args, task, {
          route: workflowRoute(task),
          receipt: recentReceipt(task, task.stages[task.current]),
          checkpoint: checkpointState(task).status,
        });
      }, false);
    },
    workflow(args) {
      fields(args, Object.keys(workflowSchema.properties));
      const action = selected(args.action, ['context', 'propose', 'reason'], 'workflow action'), key = id(args.id);
      return transaction(db, () => {
        const task = read(key);
        if (action === 'reason') return inquiryRoute(task, workflowRoute(task) ?? workflow.context(task), args);
        if (action === 'context') {
          fields(args, ['action', 'id']);
          return { ...(workflowRoute(task) ?? workflow.context(task)), required_sources: sourceStatus(db, task.required_sources ?? []), receipt: recentReceipt(task, task.stages[task.current]) };
        }
        return workflow.propose(task, args);
      }, false);
    },
    workflowApply(args, approved, preview = false) {
      if (!preview && !operator) fail('read_only', 'Bind a reviewed workflow through the operator CLI.');
      return transaction(db, () => {
        const task = read(id(args?.id));
        checkLinked(db, task);
        const proposed = workflow.apply(task, args, approved);
        if (proposed && task.required_sources?.some(ref => ref.stage && !proposed.stages.some(stage => stage.id === ref.stage))) {
          fail('required_source', 'Review source links before removing a stage that owns required evidence.');
        }
        const next = proposed && task.workflow?.composition ? reconcileEvidence(task, { ...proposed, reusable: [] }) : proposed;
        if (preview) return { before: task, after: next ?? task };
        if (!next) return { scope, id: task.id, revision: task.revision, plan_id: approved, already_bound: true };
        save(next, 'workflow-bind');
        return { scope, id: task.id, revision: next.revision, plan_id: approved, already_bound: false };
      }, !preview);
    },
    task(args) {
      fields(args, Object.keys(workSchemas.task.properties));
      const action = selected(args.action, taskActions, 'task action');
      if (action === 'list') {
        fields(args, ['action', 'status', 'limit', 'after']);
        return scan(args, args.status === undefined ? null : selected(args.status, statuses, 'status'));
      }
      const key = id(args.id);
      if (action === 'read') {
        fields(args, ['action', 'id']);
        return transaction(db, () => {
          const task = read(key);
          return { scope, ...task, receipt: recentReceipt(task, task.stages[task.current]) };
        }, false);
      }
      requireWrite();
      return transaction(db, () => {
        if (action === 'add') {
          fields(args, ['action', 'id', 'title', 'goal', 'stages', 'knowledge_ids']);
          if (key.length > 69) invalid('Use a task ID within 69 characters so it can identify its checkpoint.');
          if (read(key, false)) fail('conflict', 'This scope already has that task ID. Read it before changing it.');
          if (db.prepare('SELECT count(*) AS n FROM work_tasks WHERE scope=?').get(scope).n >= 10000) fail('capacity', 'This scope has reached its task limit.');
          const stages = array(args.stages ?? [], 8, 'stages').map(value => {
            fields(value, ['id', 'acceptance', 'check']);
            return { id: id(value.id), acceptance: text(value.acceptance, 'acceptance', 500), ...(value.check === undefined ? {} : { check: id(value.check) }) };
          });
          if (new Set(stages.map(s => s.id)).size !== stages.length) invalid('Use distinct stage IDs.');
          const knowledge_ids = [...new Set(array(args.knowledge_ids ?? [], 8, 'node IDs').map(id))];
          return save({ id: key, title: text(args.title, 'title', 160, true), goal: text(args.goal, 'goal', 2000), stages,
            knowledge_ids, current: 0, accepted: [], status: 'open', revision: 1 }, action);
        }
        const task = read(key);
        revisions(args.expected_revision, task.revision, 1);
        const next = { ...task, revision: task.revision + 1 };
        if (action === 'resume') {
          fields(args, ['action', 'id', 'expected_revision', 'evidence']);
          if (task.status !== 'waiting') fail('wrong_state', 'Resume requires a waiting task.');
          next.status = 'open';
          next.resume_evidence = text(args.evidence, 'resume evidence', 2000);
          delete next.blocker;
        } else {
          if (task.status !== 'open') fail('wrong_state', 'This action requires an open task.');
          if (action === 'wait') {
            fields(args, ['action', 'id', 'expected_revision', 'detail']);
            next.status = 'waiting';
            next.blocker = text(args.detail, 'blocker', 2000);
          } else if (action === 'advance') {
            checkLinked(db, task);
            workflow.check(task);
            fields(args, ['action', 'id', 'expected_revision', 'stage', 'evidence', 'analysis']);
            const current = task.stages[task.current];
            if (!current || id(args.stage) !== current.id) fail('wrong_stage', 'Advance only the current stage.');
            const receipt = recentReceipt(task, current);
            if (current.check && !receipt?.success) fail('verification_required', 'Record a successful current check before advancing.');
            const analysis = acceptContribution(task, current, args.analysis);
            next.current++;
            next.accepted = [...task.accepted, { stage: current.id, evidence: text(args.evidence, 'stage evidence', 2000), ...(receipt ? { receipt } : {}), ...analysis }];
          } else if (action === 'rewind') {
            fields(args, ['action', 'id', 'expected_revision', 'stage', 'evidence']);
            const index = task.stages.findIndex(item => item.id === id(args.stage));
            if (index < 0 || index >= task.current) fail('wrong_stage', 'Rewind to a previously accepted stage.');
            next.current = index;
            next.accepted = task.accepted.slice(0, index);
            next.reusable = [];
            next.rewind_evidence = text(args.evidence, 'invalidation evidence', 2000);
          } else {
            fields(args, ['action', 'id', 'expected_revision', 'evidence', 'cleanup', 'method_signals']);
            if (task.current < task.stages.length) fail('wrong_stage', 'Complete the required stages first.');
            checkLinked(db, task);
            workflow.check(task);
            next.status = 'done';
            next.completion = { evidence: text(args.evidence, 'completion evidence', 2000), cleanup: text(args.cleanup, 'cleanup account', 2000) };
            if (args.method_signals !== undefined) next.method_signals = methodSignals(args.method_signals);
          }
        }
        const saved = save(action === 'advance' ? consumeReuse(next) : next, action);
        const candidate = action === 'done' ? guidance.observeCompletion(next) : null;
        return candidate ? { ...saved, playbook_candidate: candidate } : saved;
      });
    },
    followup(args) {
      fields(args, Object.keys(workSchemas.followup.properties));
      return api.note(args, 'followup');
    },
    note(args, onlyKind) {
      fields(args, Object.keys(workSchemas.note.properties));
      const action = selected(args.action, ['list', 'read', 'put', 'archive'], 'note action');
      if (action === 'list') {
        fields(args, ['action', 'kind', 'limit', 'after']);
        const kind = onlyKind ?? (args.kind === undefined ? null : selected(args.kind, noteKinds, 'note kind'));
        const { limit, after } = bounds(args);
        return { scope, ...page(db.prepare(`SELECT id,revision,kind,task_id,task_revision FROM work_notes
          WHERE scope=? AND id > ? AND archived=0 AND (? IS NULL OR kind=?) ORDER BY id LIMIT ?`).all(scope, after, kind, kind, limit + 1), limit) };
      }
      const key = id(args.id);
      if (action === 'read') {
        fields(args, ['action', 'id']);
        const note = getNote(key);
        if (!note || (onlyKind && note.kind !== onlyKind)) fail('not_found', 'No matching working record in this scope.');
        return { scope, ...note };
      }
      requireWrite();
      return transaction(db, () => {
        const before = getNote(key);
        if (onlyKind && before && before.kind !== onlyKind) fail('not_found', 'No matching working record in this scope.');
        const revision = (before?.revision ?? 0) + 1;
        revisions(args.expected_revision, revision - 1);
        if (action === 'archive') {
          fields(args, ['action', 'id', 'expected_revision']);
          if (!before || before.archived) fail('not_found', 'Archive requires a current note.');
          db.prepare('UPDATE work_notes SET archived=1,revision=? WHERE scope=? AND id=?').run(revision, scope, key);
        } else {
          fields(args, ['action', 'id', 'expected_revision', 'kind', 'body', 'task_id', 'task_revision']);
          if (!before && db.prepare('SELECT count(*) AS n FROM work_notes WHERE scope=?').get(scope).n >= 10000) fail('capacity', 'This scope has reached its note limit.');
          const kind = onlyKind ?? selected(args.kind ?? 'note', noteKinds, 'note kind');
          if (before && before.kind !== kind) invalid('Use a new ID for a different note kind.');
          const taskId = args.task_id === undefined ? null : id(args.task_id);
          if (kind === 'checkpoint' && (taskId === null || key !== `checkpoint-${taskId}`)) {
            invalid('Use the ID checkpoint-<task_id> for the task’s current checkpoint.');
          }
          if (kind !== 'checkpoint' && key.startsWith('checkpoint-')) {
            invalid('IDs beginning with checkpoint- are reserved for task checkpoints.');
          }
          if (taskId !== null) revisions(args.task_revision, read(taskId).revision, 1);
          else if (args.task_revision !== undefined) invalid('Supply task_id with task_revision.');
          db.prepare(`INSERT INTO work_notes VALUES (?,?,?,?,?,?,?,0) ON CONFLICT(scope,id) DO UPDATE SET
            revision=excluded.revision,body=excluded.body,task_id=excluded.task_id,task_revision=excluded.task_revision,archived=0`)
            .run(scope, key, revision, kind, text(args.body, 'body', 8192), taskId, args.task_revision ?? null);
        }
        return { scope, ...getNote(key) };
      });
    },
    recover(args) {
      fields(args, ['id', 'limit', 'after']);
      if (args.id === undefined) {
        const { limit, after } = bounds(args);
        const rows = db.prepare(`SELECT snapshot FROM work_tasks WHERE scope=? AND id > ? AND status IN ('open','waiting')
          ORDER BY id LIMIT ?`).all(scope, after, limit + 1);
        return { scope, ...page(rows.map(row => summary(JSON.parse(row.snapshot))), limit), instruction: 'Select an explicit task ID before continuing.' };
      }
      fields(args, ['id']);
      return transaction(db, () => {
        const task = read(id(args.id));
        const { checkpoint, status: checkpoint_status } = checkpointState(task);
        const route = workflowRoute(task);
        return { scope, task, checkpoint, checkpoint_status, current_stage: task.stages[task.current] ?? null, receipt: recentReceipt(task, task.stages[task.current]),
          ...(route ? { workflow_route: { plan_id: route.workflow?.plan_id ?? null, source_state: route.source_state, required_sources: route.required_sources, next: route.next } } : {}),
          action: task.status === 'done' ? 'stop' : task.status === 'waiting' ? 'wait' : route?.action === 'review_plan' ? 'review_plan' : 'inspect_live_state',
          instruction: 'Check current authority, task state, and live effects before taking action. Recovery never replays operations.' };
      }, false);
    },
    receipt(args, preview = false) {
      if (!preview && !operator) fail('read_only', 'Record check receipts through the operator CLI.');
      fields(args, Object.keys(workSchemas.receipt.properties));
      return transaction(db, () => {
        const task = read(id(args.id));
        const current = task.stages[task.current];
        revisions(args.expected_revision, task.revision, 1);
        if (task.status !== 'open' || !current?.check || current.id !== args.stage || current.check !== args.check) {
          fail('wrong_stage', `This receipt must match the declared check for current stage ${stageView(task, task.current) ?? '(none)'}.`);
        }
        if (typeof args.success !== 'boolean') invalid('Use a boolean success value.');
        const before = recentReceipt(task, current);
        const attempt = (before?.attempt ?? 0) + 1;
        const evidence = text(args.evidence, 'check evidence', 2000);
        checkLinked(db, task);
        if (task.workflow?.composition) workflow.check(task);
        const artifacts = args.artifacts === undefined ? null : artifactProof(task, current, args.artifacts);
        if (preview) return { before, after: { id: task.id, stage: current.id, check: current.check,
          task_revision: task.revision, attempt, success: args.success, evidence, ...(artifacts ? { artifacts } : {}) } };
        db.prepare('INSERT INTO check_receipts (scope, task_id, task_revision, stage, check_id, attempt, success, evidence, artifacts) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(scope, task.id, task.revision, current.id, current.check, attempt, Number(args.success), evidence, artifacts ? JSON.stringify(artifacts) : null);
        return { scope, id: task.id, stage: current.id, ...recentReceipt(task, current) };
      }, !preview);
    },
  };
  return api;
}
