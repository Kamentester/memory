import { enumSchema, fail, fields, hash, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, selected, text, transaction } from './contract.mjs';

export const occurrenceDDL = `CREATE TABLE method_occurrences (
  scope TEXT NOT NULL, fingerprint TEXT NOT NULL, task_id TEXT NOT NULL, task_revision INTEGER NOT NULL,
  offered INTEGER NOT NULL CHECK(offered IN (0,1)), PRIMARY KEY(scope, fingerprint),
  FOREIGN KEY(scope, task_id) REFERENCES work_tasks(scope, id)
) STRICT;`;
export const adoptionDDL = `CREATE TABLE adoptions (
  scope TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, current INTEGER NOT NULL CHECK(current IN (0,1)),
  snapshot TEXT NOT NULL, PRIMARY KEY(scope,id,revision)
) STRICT;
CREATE UNIQUE INDEX adoption_head ON adoptions(scope,id) WHERE current=1;`;
const signalSchema = { type: 'array', maxItems: 8, uniqueItems: true, items: idSchema };
export const adoptionRef = object({ id: idSchema, revision: int(1) }, ['id', 'revision']);
export const playbookSchema = object({ action: enumSchema('list', 'read', 'propose', 'candidate'), id: idSchema, revision: int(1), task_id: idSchema,
  expected_revision: int(1), signals: signalSchema, keep: int(0, 8), task_ids: { type: 'array', minItems: 2, maxItems: 2, uniqueItems: true, items: idSchema } }, ['action']);
export const contextBudget = 4096;
export const defaultPrinciples = Object.freeze([
  { id: 'read-on-demand', text: 'Load only the sources that could change the current decision. Open references as needed.' },
  { id: 'one-checkpoint', text: 'Keep one current checkpoint per active task. After interruption, inspect live effects before retrying.' },
  { id: 'preserve-authority', text: 'Use current instructions and verified evidence. Obtain approval at the boundary that governs the action.' },
]);
const list = (value, min, max, name) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(`Supply ${min} to ${max} ${name}.`);
  return value;
};
const unique = (values, key, name) => {
  if (new Set(values.map(key)).size !== values.length) invalid(`Use distinct ${name}.`);
  return values;
};
const keys = (value, minimum = 0) => unique(list(value, minimum, 8, 'signals').map(id), x => x, 'signals').sort();
const gates = steps => steps.filter(step => step.check).map(step => hash([step.id, step.acceptance, step.check]));
const evidenceRef = ({ id, revision }) => ({ id, revision });
export const methodSignals = value => keys(value ?? []);
const portableSteps = task => task.stages.map(({ uses, ...step }) => step);
const verified = task => task.status === 'done' && task.stages.some(step => step.check) &&
  task.stages.every((step, i) => !step.reasoning && step.action && task.accepted[i]?.stage === step.id &&
    (!step.check || (task.accepted[i]?.receipt?.success && task.accepted[i].receipt.check === step.check)));
const invitation = 'Ask whether this method should recur. Confirm its trigger, exceptions, checks, and stopping condition before requesting adoption.';

function readRow(db, scope, key, revision) {
  const row = revision === undefined
    ? db.prepare('SELECT snapshot FROM adoptions WHERE scope=? AND id=? AND current=1').get(scope, key)
    : db.prepare('SELECT snapshot FROM adoptions WHERE scope=? AND id=? AND revision=?').get(scope, key, revision);
  return row ? JSON.parse(row.snapshot) : null;
}
function activeSource(db, item) {
  const node = db.prepare('SELECT id,kind,revision,retired FROM nodes WHERE id=?').get(item.id);
  return Boolean(node && !node.retired && node.revision === item.source_revision && (item.kind === 'playbook'
    ? node.kind === 'procedure' : ['principle', 'doctrine'].includes(node.kind)));
}
export function adoptionState(db, scope, ref, kind) {
  if (!ref) return null;
  const item = readRow(db, scope, ref.id);
  const current = item?.kind === kind && !item.retired && item.revision === ref.revision && activeSource(db, item);
  return { ...ref, state: current ? 'current' : 'stale', current_revision: item?.revision ?? null, source_revision: item?.source_revision ?? null };
}
export function checkPlaybook(db, scope, ref, steps) {
  if (!ref) return;
  if (adoptionState(db, scope, ref, 'playbook').state !== 'current') fail('playbook_changed', 'Open the current adopted playbook and review a fresh plan.');
  if (!steps) return;
  const required = gates(readRow(db, scope, ref.id).steps);
  let index = 0;
  for (const gate of gates(steps)) if (gate === required[index]) index++;
  if (index !== required.length) fail('protected_gate', 'Preserve the adopted playbook’s checks and acceptance conditions in order.');
}
const pointer = item => ({ id: item.id, revision: item.revision, kind: item.kind, source_revision: item.source_revision });
const fit = (value, bytes) => Buffer.byteLength(JSON.stringify(value)) <= bytes;
export function boundedContext(base, brief, selection, chooseRecipe) {
  const recommendation = brief.advice ? {
    kind: brief.advice.kind,
    recommendation: brief.advice.rule ? null : brief.advice.recommendation ?? null,
    rule: brief.advice.rule ? { id: brief.advice.rule.id, revision: brief.advice.rule.revision } : null,
    ...(brief.advice.rules ? { rules: brief.advice.rules } : {}),
  } : null;
  const result = { ...base, action: brief.action, brief_id: brief.brief_id ?? null, recommendation, defaults: defaultPrinciples,
    principles: selection.principles, playbook: selection.playbook, playbook_conflict: selection.playbook_conflict,
    omitted: selection.omitted, advice_detail: brief.advice ? 'Call work_briefing for the full recommendation and its evidence.' : null };
  if (base.status === 'open' && result.action === 'quiet' && !brief.brief_id) {
    if (selection.playbook_conflict || selection.stale || selection.omitted.principles) result.action = 'review_guidance';
    else if (selection.playbook && base.workflow_playbook?.id !== selection.playbook.id) result.action = 'offer_playbook';
    else if (chooseRecipe && !base.workflow_recipe && !base.workflow_playbook) {
      const route = chooseRecipe();
      if (route.action !== 'quiet') {
        const { scope: _scope, ...recipeRoute } = route;
        result.action = route.action;
        result.recipe_route = recipeRoute;
      }
    }
  }
  if (fit(result, contextBudget)) return result;
  const reduced = { ...result, recommendation: recommendation ? { kind: recommendation.kind } : null, advice_truncated: true };
  if (fit(reduced, contextBudget)) return reduced;
  // Exact cap even if a future schema expands the references.
  return { scope: base.scope, id: base.id, revision: base.revision, action: result.action, brief_id: result.brief_id,
    truncated: true, omitted: { principles: selection.omitted.principles + selection.principles.length, playbooks: selection.omitted.playbooks + Number(Boolean(selection.playbook)) },
    instruction: 'Open the task, briefing, and adoption references separately.' };
}
export function adoptions(db, scope, operator) {
  const current = () => db.prepare('SELECT snapshot FROM adoptions WHERE scope=? AND current=1 ORDER BY id').all(scope).map(row => JSON.parse(row.snapshot));
  function select(signals) {
    const match = keys(signals ?? []);
    const items = current().filter(item => !item.retired && item.signals.every(signal => match.includes(signal)))
      .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id, 'en'));
    const state = item => ({ ...pointer(item), state: activeSource(db, item) ? 'current' : 'stale' });
    const principles = items.filter(item => item.kind === 'principle');
    const books = items.filter(item => item.kind === 'playbook');
    const leaders = books.filter(item => item.priority === books[0]?.priority);
    return { principles: principles.slice(0, 3).map(state), playbook: leaders.length === 1 ? state(leaders[0]) : null,
      playbook_conflict: leaders.length > 1, stale: [...principles, ...leaders].some(item => !activeSource(db, item)),
      omitted: { principles: Math.max(0, principles.length - 3), playbooks: books.length - Number(leaders.length === 1) } };
  }
  return {
    select,
    observeCompletion(task) {
      if (!verified(task)) return null;
      const steps = portableSteps(task);
      const signals = task.method_signals ?? [];
      const selection = select(signals);
      if (selection.playbook || selection.omitted.playbooks || current().some(item =>
        !item.retired && item.kind === 'playbook' && activeSource(db, item) &&
        (signals.length === 0 || item.signals.every(signal => signals.includes(signal))) &&
        hash(item.steps) === hash(steps))) return null;
      const fingerprint = hash({ steps, signals });
      const prior = db.prepare('SELECT task_id,task_revision,offered FROM method_occurrences WHERE scope=? AND fingerprint=?').get(scope, fingerprint);
      if (!prior) {
        db.prepare('INSERT INTO method_occurrences VALUES (?,?,?,?,0)').run(scope, fingerprint, task.id, task.revision);
        return null;
      }
      if (prior.offered || prior.task_id === task.id) return null;
      db.prepare('UPDATE method_occurrences SET offered=1 WHERE scope=? AND fingerprint=?').run(scope, fingerprint);
      return { action: 'review_candidate', evidence: [{ id: prior.task_id, revision: prior.task_revision }, evidenceRef(task)],
        signals, instruction: invitation };
    },
    candidate(args, read) {
      fields(args, ['action', 'task_ids', 'signals']);
      const signals = keys(args.signals, 1);
      const ids = unique(list(args.task_ids, 2, 2, 'task IDs').map(id), key => key, 'task IDs');
      const selection = select(signals);
      if (selection.omitted.playbooks || selection.playbook) return { scope, action: 'quiet', reason: 'An adopted playbook already matches these signals.' };
      const tasks = ids.map(key => read(key));
      const steps = tasks.map(portableSteps);
      if (!tasks.every(verified) || hash(steps[0]) !== hash(steps[1])) {
        return { scope, action: 'quiet', reason: 'These tasks do not show the same completed method with successful checks.' };
      }
      return { scope, action: 'review_candidate', evidence: tasks.map(evidenceRef),
        signals, steps: steps[0], instruction: invitation };
    },
    set(args, preview = false) {
      if (!preview && !operator) fail('read_only', 'Adopt or retire guidance through the operator CLI.');
      return transaction(db, () => {
        const key = id(args?.id);
        const previous = readRow(db, scope, key);
        const action = selected(args.action, ['adopt', 'retire'], 'adoption action');
        const revision = (previous?.revision ?? 0) + 1;
        if (number(args.expected_revision, 'expected_revision', 0) !== revision - 1) fail('conflict', 'Read the current adoption revision before changing it.');
        const confirmation = text(args.confirmation, 'operator confirmation', 800);
        let item;
        if (action === 'retire') {
          fields(args, ['action', 'id', 'expected_revision', 'confirmation']);
          if (!previous || previous.retired) fail('not_found', 'Retirement requires a current adoption.');
          item = { ...previous, revision, confirmation, retired: true };
        } else {
          fields(args, ['action', 'id', 'expected_revision', 'confirmation', 'kind', 'source_revision', 'signals', 'priority', 'when', 'stop_when', 'steps']);
          if (!previous && current().length >= 64) fail('capacity', 'This scope already has 64 adoption IDs.');
          const kind = selected(args.kind, ['principle', 'playbook'], 'adoption kind');
          if (previous && previous.kind !== kind) invalid('Use a different source node for another adoption kind.');
          item = { id: key, revision, kind, source_revision: number(args.source_revision, 'source_revision', 1), retired: false, confirmation,
            signals: keys(args.signals ?? [], kind === 'playbook' ? 1 : 0), priority: number(args.priority ?? 0, 'priority', 0, 10),
            when: text(args.when, 'applicability', 600), stop_when: text(args.stop_when, 'stopping condition', 600) };
          if (!activeSource(db, item)) fail('guidance_changed', 'Adopt a current graph procedure, principle, or doctrine of the declared kind.');
          if (kind === 'principle' && args.steps !== undefined) invalid('Steps belong to a playbook.');
          if (kind === 'playbook') item.steps = unique(list(args.steps, 1, 8, 'playbook steps').map(step => {
            fields(step, ['id', 'action', 'acceptance', 'check']);
            return { id: id(step.id), action: text(step.action, 'step action', 1000), acceptance: text(step.acceptance, 'acceptance', 500),
              ...(step.check === undefined ? {} : { check: id(step.check) }) };
          }), step => step.id, 'step IDs');
        }
        if (preview) return { before: previous, after: item };
        db.prepare('UPDATE adoptions SET current=0 WHERE scope=? AND id=? AND current=1').run(scope, key);
        db.prepare('INSERT INTO adoptions VALUES (?,?,?,1,?)').run(scope, key, revision, JSON.stringify(item));
        return { scope, ...item };
      }, !preview);
    },
    read(args) {
      if (args.action === 'list') {
        fields(args, ['action']);
        return { scope, defaults: defaultPrinciples, adoptions: current().filter(item => !item.retired).map(item => ({ ...pointer(item), signals: item.signals })) };
      }
      fields(args, ['action', 'id', 'revision']);
      const item = readRow(db, scope, id(args.id), args.revision === undefined ? undefined : number(args.revision, 'revision', 1));
      if (!item || (item.retired && args.revision === undefined)) fail('not_found', 'No adoption matches this scope and revision.');
      return { scope, ...item, source_current: activeSource(db, item) };
    },
    draft(args, task) {
      fields(args, ['action', 'id', 'task_id', 'expected_revision', 'signals', 'keep']);
      if (task.status !== 'open') fail('wrong_state', 'An open task is required for a playbook proposal.');
      const choices = select(args.signals);
      const key = id(args.id);
      if (choices.playbook_conflict) fail('ambiguous_playbook', 'More than one playbook matches at the same priority.');
      if (choices.playbook?.id !== key) fail('no_match', 'This playbook does not match the current task signals.');
      if (choices.stale || choices.omitted.principles) fail('review_guidance', 'Review stale or excess matching principles and playbook inputs.');
      const item = readRow(db, scope, key);
      const sources = [choices.playbook, ...choices.principles].map(ref => ({ id: ref.id, revision: ref.source_revision }));
      return { action: 'propose', id: task.id, expected_revision: args.expected_revision,
        rationale: `Apply adopted playbook ${key} at adoption revision ${item.revision}.`,
        working_rules: `Applicability: ${item.when}\nStop when: ${item.stop_when}`,
        playbook: { id: key, revision: item.revision }, keep: args.keep ?? 0,
        adopted_principles: choices.principles.map(({ id, revision }) => ({ id, revision })),
        sources, steps: item.steps.map(step => ({ ...step, uses: sources.map(source => source.id) })) };
    },
  };
}
