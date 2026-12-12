import { enumSchema, fail, fields, hash, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, selected, stringSchema as str, text } from './contract.mjs';
import { adoptionRef, adoptionState, checkPlaybook } from './playbook.mjs';
import { compositionSchema } from './blocks.mjs';
import { inquiryGapSchema, inquiryStep, inquiryStepSchema } from './inquiry.mjs';

const sourceSchema = object({ id: idSchema, revision: int(1) }, ['id', 'revision']);
const stepSchema = object({ id: idSchema, action: str(1000), acceptance: str(500), check: idSchema,
  uses: { type: 'array', maxItems: 8, items: idSchema }, reasoning: inquiryStepSchema }, ['id', 'acceptance']);
const proposal = { rationale: str(2000), working_rules: str(2000), sources: { type: 'array', maxItems: 8, items: sourceSchema },
  playbook: adoptionRef, adopted_principles: { type: 'array', maxItems: 3, items: adoptionRef },
  composition: compositionSchema,
  keep: int(0, 8), steps: { type: 'array', minItems: 1, maxItems: 8, items: stepSchema } };
export const workflowSchema = object({ action: enumSchema('context', 'propose', 'reason'), id: idSchema, expected_revision: int(1),
  gap: inquiryGapSchema, question: str(512), ...proposal }, ['action', 'id']);
const comparable = step => hash({ id: step.id, check: step.check ?? null, acceptance: step.acceptance, action: step.action ?? null,
  uses: step.uses ?? [], reasoning: step.reasoning ?? null });
const protectedGate = step => hash([step.id, step.check, step.acceptance]);
function items(value, max, name, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(`Supply ${min} to ${max} ${name}.`);
  return value;
}
const onePerId = (rows, name) => {
  if (new Set(rows.map(row => row.id)).size !== rows.length) invalid(`Use distinct ${name}.`);
  return rows;
};
function ref(value) {
  fields(value, ['id', 'revision']);
  return { id: id(value.id), revision: number(value.revision, 'adoption revision', 1) };
}
const bindings = workflow => [workflow?.playbook ?? null, workflow?.adopted_principles ?? [], workflow?.composition ?? null];
function build(args) {
  fields(args, Object.keys(proposal));
  const sources = onePerId(items(args.sources ?? [], 8, 'source references').map(source => {
    fields(source, ['id', 'revision']);
    return { id: id(source.id), revision: number(source.revision, 'source revision', 1) };
  }), 'source IDs').sort((a, b) => a.id.localeCompare(b.id, 'en'));
  const ids = new Set(sources.map(source => source.id));
  const steps = onePerId(items(args.steps, 8, 'steps', 1).map(step => {
    fields(step, Object.keys(stepSchema.properties));
    const uses = [...new Set(items(step.uses ?? [], 8, 'step source IDs').map(id))].sort();
    if (uses.some(key => !ids.has(key))) invalid('Each step source must be included with its revision.');
    return { id: id(step.id), acceptance: text(step.acceptance, 'acceptance', 500),
      ...(step.action === undefined ? {} : { action: text(step.action, 'step action', 1000) }),
      ...(step.check === undefined ? {} : { check: id(step.check) }), ...(uses.length ? { uses } : {}),
      ...(step.reasoning === undefined ? {} : { reasoning: inquiryStep(step.reasoning, uses) }) };
  }), 'step IDs');
  const earlier = new Set();
  for (const step of steps) {
    if (step.reasoning?.depends_on?.some(key => !earlier.has(key))) invalid('Reasoning dependencies must refer to earlier steps in this workflow.');
    earlier.add(step.id);
  }
  const used = new Set(steps.flatMap(step => step.uses ?? []));
  if (sources.some(source => !used.has(source.id))) invalid('Link each selected source to the steps it affects.');
  return { rationale: text(args.rationale, 'workflow rationale', 2000), working_rules: text(args.working_rules, 'user working rules', 2000),
    ...(args.playbook === undefined ? {} : { playbook: ref(args.playbook) }),
    ...(args.adopted_principles === undefined ? {} : { adopted_principles: onePerId(items(args.adopted_principles, 3, 'adopted principles').map(ref), 'adoption IDs').sort((a, b) => a.id.localeCompare(b.id, 'en')) }),
    keep: number(args.keep, 'keep', 0, 8), steps, sources };
}
export function workflows(db, scope, storeId, components) {
  function sourceState(sources) {
    return sources.map(source => {
      const row = db.prepare('SELECT revision,retired,status,kind,title,assertion,source,authority,applicability FROM nodes WHERE id=?').get(source.id);
      const invalidLink = db.prepare(`SELECT 1 FROM relationships r
        JOIN nodes a ON a.id=r.from_id JOIN nodes b ON b.id=r.to_id
        WHERE r.retired=0 AND ((r.from_id=? AND r.type IN ('depends-on','applies-under','contains'))
          OR (r.to_id=? AND r.type='requires-before'))
        AND (a.retired OR b.retired OR a.status='needs_review' OR b.status='needs_review'
          OR a.revision<>r.from_revision OR b.revision<>r.to_revision) LIMIT 1`).get(source.id,source.id);
      if (!row || row.retired || row.status === 'needs_review' || invalidLink || row.revision !== source.revision) {
        return { ...source, state: 'stale', current_revision: row?.revision ?? null };
      }
      const { retired: _retired, status: _status, ...current } = row;
      return { ...source, ...current, state: 'current' };
    });
  }
  function checkSources(sources) {
    if (sourceState(sources).some(source => source.state !== 'current')) fail('guidance_changed', 'Read current guidance and review a new workflow.');
  }
  function adoptionStates(workflow) {
    const [book, principles] = bindings(workflow);
    return [...(book ? [adoptionState(db, scope, book, 'playbook')] : []),
      ...principles.map(item => adoptionState(db, scope, item, 'principle'))];
  }
  function checkAdoptions(change) {
    if (adoptionStates(change).some(item => item.state === 'stale')) fail('guidance_changed', 'Review the current adoption before continuing.');
    for (const item of adoptionStates(change)) {
      if (!change.sources.some(source => source.id === item.id && source.revision === item.source_revision)) {
        invalid('Cite each adoption’s exact graph source revision.');
      }
    }
    checkPlaybook(db, scope, change.playbook, change.steps);
  }
  function plan(task, expected, input) {
    if (number(expected, 'expected_revision', 1) !== task.revision) fail('conflict', 'Read the current task revision and prepare a fresh workflow.');
    if (task.status === 'done') fail('wrong_state', 'A completed task cannot accept a new workflow.');
    const change = build(input);
    checkSources(change.sources);
    checkAdoptions(change);
    if (task.workflow?.composition && !input.composition) fail('protected_block', 'Review a replacement composition instead of dropping the bound recipe.');
    if (input.composition !== undefined) change.composition = components.validate(input.composition, change.steps);
    if (task.workflow?.playbook && !change.playbook &&
        adoptionState(db, scope, task.workflow.playbook, 'playbook').state === 'current') {
      invalid('Retain the current playbook or review a replacement playbook.');
    }
    const oldChecks = task.stages.filter(step => step.check).map(protectedGate);
    const positions = change.steps.filter(step => step.check).map(protectedGate);
    let index = 0;
    for (const gate of positions) if (gate === oldChecks[index]) index++;
    if (index !== oldChecks.length) fail('protected_gate', 'Retain every existing check stage and acceptance condition in order.');
    if (change.keep > task.current || change.keep > change.steps.length) invalid('Keep only an accepted prefix.');
    const previous = new Map((task.workflow?.sources ?? []).map(source => [source.id, source.revision]));
    const next = new Map(change.sources.map(source => [source.id, source.revision]));
    for (let i = 0; i < change.keep; i++) {
      const step = task.stages[i];
      if (comparable(step) !== comparable(change.steps[i]) || (step.uses ?? []).some(key => previous.get(key) !== next.get(key))) {
        fail('changed_prefix', `Step ${step.id} needs fresh evidence. Keep a shorter accepted prefix.`);
      }
    }
    if (change.keep > 0 && task.workflow && (change.working_rules !== task.workflow.working_rules || hash(bindings(change)) !== hash(bindings(task.workflow)))) {
      fail('changed_prefix', 'Working rules changed. Recheck the accepted steps with keep set to 0.');
    }
    const envelope = { version: 1, store_id: storeId, scope, id: task.id, expected_revision: task.revision, change };
    return { ...envelope, plan_id: hash(envelope) };
  }
  return {
    context(task) {
      const sources = sourceState(task.workflow?.sources ?? []);
      const adoption_state = adoptionStates(task.workflow);
      const composition_state = components.state(task.workflow?.composition);
      const stale = composition_state?.state === 'stale' || [...sources, ...adoption_state].some(source => source.state === 'stale');
      const next = task.status === 'open' && !stale ? task.stages[task.current] ?? null : null;
      return { scope, id: task.id, revision: task.revision, status: task.status, goal: task.goal,
        knowledge_ids: task.knowledge_ids, workflow: task.workflow ?? null, stages: task.stages, accepted: task.accepted, source_state: sources, adoption_state, composition_state, next,
        action: task.status === 'done' ? 'stop' : task.status === 'waiting' ? 'wait' : stale ? 'review_plan' : next ? 'inspect_next_step' : 'review_completion' };
    },
    propose(task, args) {
      const { action: _action, id: _id, expected_revision, ...change } = args;
      return plan(task, expected_revision, change);
    },
    apply(task, args, approved) {
      fields(args, ['version', 'store_id', 'scope', 'id', 'expected_revision', 'change', 'plan_id']);
      if (args.store_id !== storeId || args.scope !== scope) fail('wrong_scope', 'Use the collection and scope that produced this workflow plan.');
      const { plan_id: _id, ...envelope } = args;
      if (args.version !== 1 || approved !== args.plan_id || hash(envelope) !== approved) fail('plan_mismatch', 'Use the exact reviewed workflow plan and plan ID.');
      if (task.workflow?.plan_id === approved) return null;
      const checked = plan(task, args.expected_revision, args.change);
      if (checked.plan_id !== approved) fail('plan_mismatch', 'The workflow plan changed during review.');
      const { keep, steps, ...workflow } = checked.change;
      return { ...task, revision: task.revision + 1, current: keep, accepted: task.accepted.slice(0, keep), stages: steps,
        workflow: { ...workflow, plan_id: approved } };
    },
    check(task) {
      checkSources(task.workflow?.sources ?? []);
      if (components.state(task.workflow?.composition)?.state === 'stale') fail('guidance_changed', 'Review the changed recipe or block before continuing.');
      if (task.workflow) checkAdoptions({ ...task.workflow, steps: task.stages });
    },
  };
}
