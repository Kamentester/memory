import { fail, fields, hash, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, stringSchema as str, text } from './contract.mjs';

export const artifactMigration = 'ALTER TABLE check_receipts ADD COLUMN artifacts TEXT;';
const list = items => ({ type: 'array', maxItems: 8, items });
export const shaSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const linkSchema = object({ id: idSchema, revision: int(1), stage: idSchema }, ['id', 'revision']);
export const linksSchema = object({ id: idSchema, expected_revision: int(1), links: list(linkSchema) }, ['id', 'expected_revision', 'links']);
export const packetSchema = object({ id: idSchema, query: str(200) }, ['id']);
const artifactSchema = object({ name: idSchema, type: idSchema, ref: str(500), sha256: shaSchema }, ['name', 'type', 'ref', 'sha256']);
export const proofSchema = object({ inputs: list(artifactSchema), outputs: list(artifactSchema) }, ['inputs', 'outputs']);
export const sha = value => {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) invalid('Supply a lowercase SHA-256 digest.');
  return value;
};
const ordered = (a, b) => a.name.localeCompare(b.name, 'en');
const equal = (a, b) => hash(a) === hash(b);
const keys = item => ({ name: item.name, type: item.type });
const opening = task => task.workflow?.composition?.inputs ?? [];
const units = task => task.workflow?.composition?.units ?? [];
const links = (task, stage) => (task.required_sources ?? []).filter(ref => !ref.stage || ref.stage === stage);
const global = task => ({ sources: task.workflow?.sources ?? [], working_rules: task.workflow?.working_rules ?? null,
  adopted_principles: task.workflow?.adopted_principles ?? [], playbook: task.workflow?.playbook ?? null });
const acceptedByStage = task => new Map([...(task.reusable ?? []), ...task.accepted].map(item => [item.stage, item]));
function artifactList(value) {
  if (!Array.isArray(value) || value.length > 8) invalid('Supply up to eight artifact records.');
  const result = value.map(item => {
    fields(item, ['name', 'type', 'ref', 'sha256']);
    return { ...keys({ name: id(item.name), type: id(item.type) }), ref: text(item.ref, 'artifact reference', 500, true), sha256: sha(item.sha256) };
  }).sort(ordered);
  if (new Set(result.map(item => item.name)).size !== result.length) invalid('Artifact names must be distinct.');
  return result;
}
function expectedInputs(task, unit, evidence) {
  const external = opening(task);
  const lookup = new Map(external.map(item => [item.name, { ...keys(item), ref: item.evidence, sha256: item.sha256 }]));
  for (const dependency of unit.after) {
    for (const artifact of evidence.get(dependency)?.receipt?.artifacts?.outputs ?? []) lookup.set(artifact.name, artifact);
  }
  return unit.inputs.map(item => lookup.get(item.name));
}
export function artifactProof(task, stage, args) {
  fields(args, ['inputs', 'outputs']);
  const unit = units(task).find(item => item.slot === stage.id);
  if (!unit) invalid('Artifact proofs belong to a composed block stage.');
  const inputs = artifactList(args.inputs);
  const outputs = artifactList(args.outputs);
  if (!equal(inputs.map(keys), unit.inputs) || !equal(outputs.map(keys), unit.outputs)) {
    fail('incompatible_artifacts', 'Supply every declared block input and output with its exact name and type.');
  }
  const expected = expectedInputs(task, unit, new Map(task.accepted.map(item => [item.stage, item])));
  if (expected.some(item => !item?.sha256) || !equal(inputs, expected)) {
    fail('artifact_changed', 'Match inputs to the reviewed external digests or to a producer’s accepted output.');
  }
  return { inputs, outputs };
}

export function sourceStatus(db, refs) {
  return refs.map(ref => {
    const row = db.prepare('SELECT revision, retired FROM nodes WHERE id=?').get(ref.id);
    return { ...ref, state: row && !row.retired && row.revision === ref.revision ? 'current' : 'stale', current_revision: row?.revision ?? null };
  });
}
export function checkLinked(db, task) {
  if (sourceStatus(db, task.required_sources ?? []).some(ref => ref.state === 'stale')) {
    fail('guidance_changed', 'Review the changed required task sources before continuing.');
  }
}
export function parseLinks(db, task, args) {
  fields(args, ['id', 'expected_revision', 'links']);
  if (!Array.isArray(args.links) || args.links.length > 8) invalid('Supply up to eight required source references.');
  const result = args.links.map(ref => {
    fields(ref, ['id', 'revision', 'stage']);
    const stage = ref.stage === undefined ? null : id(ref.stage);
    if (stage && !task.stages.some(candidate => candidate.id === stage)) invalid('A stage-specific link must name an existing stage.');
    return { id: id(ref.id), revision: number(ref.revision, 'source revision', 1), ...(stage ? { stage } : {}) };
  }).sort((a, b) => `${a.stage ?? ''}/${a.id}`.localeCompare(`${b.stage ?? ''}/${b.id}`, 'en'));
  if (new Set(result.map(ref => `${ref.stage ?? ''}/${ref.id}`)).size !== result.length) invalid('Do not repeat a source for the same stage.');
  checkLinked(db, { required_sources: result });
  return result;
}

// A receipt can cross a new plan revision only when the job and the inputs still match.
export function reconcileEvidence(previous, next) {
  const previousUnits = new Map(units(previous).map(unit => [unit.slot, unit]));
  const oldStages = new Map(previous.stages.map(stage => [stage.id, stage]));
  if (!equal(global(previous), global(next))) return next;
  const previousProofs = acceptedByStage(previous);
  const retained = new Map();
  const invalidated = new Set();
  for (const unit of units(next)) {
    const before = previousUnits.get(unit.slot);
    const proof = previousProofs.get(unit.slot);
    const target = next.stages.find(stage => stage.id === unit.slot);
    const expected = expectedInputs(next, unit, retained);
    const same = before && proof?.receipt?.success && proof.receipt.artifacts &&
      equal(before, unit) && equal(oldStages.get(unit.slot), target) && equal(links(previous, unit.slot), links(next, unit.slot)) &&
      unit.after.every(dep => retained.has(dep) && !invalidated.has(dep)) &&
      expected.every(item => item?.sha256) && equal(proof.receipt.artifacts.inputs, expected);
    if (same) retained.set(unit.slot, proof);
    else invalidated.add(unit.slot);
  }
  const reused = [...retained.values()].filter(proof => !next.accepted.some(item => item.stage === proof.stage));
  if (!reused.length) return next;
  return consumeReuse({ ...next, reusable: reused });
}
export function consumeReuse(task) {
  if (!task.reusable?.length) return task;
  const carry = new Map(task.reusable.map(item => [item.stage, item]));
  const next = { ...task, accepted: [...task.accepted] };
  while (carry.has(next.stages[next.current]?.id)) {
    const stage = next.stages[next.current++].id;
    const proof = carry.get(stage);
    carry.delete(stage);
    next.accepted.push({ ...proof, reused_from_revision: proof.receipt.task_revision });
  }
  next.reusable = [...carry.values()];
  return next;
}

export function taskEvidence(db, task, checkpoint, receipt, workRoute) {
  const required = sourceStatus(db, task.required_sources ?? []);
  const workflow = (workRoute?.source_state ?? []).map(({ id, revision, current_revision, state }) => ({ id, revision, current_revision, state }));
  const pending = new Map(units(task).map(unit => [unit.slot, unit]));
  const affected = new Set(required.filter(ref => ref.state === 'stale').flatMap(ref => ref.stage ? [ref.stage] : task.stages.map(stage => stage.id)));
  const changed = new Set(workRoute?.composition_state?.stale?.filter(item => item.kind === 'block').map(item => item.id));
  if (workRoute?.composition_state?.stale?.some(item => item.kind === 'recipe') || workflow.some(item => item.state === 'stale') ||
      workRoute?.adoption_state?.some(item => item.state === 'stale')) for (const stage of task.stages) affected.add(stage.id);
  const accepted = new Set(task.accepted.map(item => item.stage));
  const held = new Set((task.reusable ?? []).map(item => item.stage));
  const stages = task.stages.map(stage => {
    const unit = pending.get(stage.id);
    if (changed.has(unit?.id) || unit?.after.some(dep => affected.has(dep))) affected.add(stage.id);
    const waits = unit?.after.filter(dep => affected.has(dep) || (!accepted.has(dep) && !held.has(dep))) ?? [];
    return { id: stage.id, state: affected.has(stage.id) ? waits.length ? 'blocked' : 'stale' :
      accepted.has(stage.id) ? 'accepted' : held.has(stage.id) ? 'retained' : 'pending', ...(waits.length ? { waits_for: waits } : {}) };
  });
  const current = task.stages[task.current]?.id ?? null;
  return { id: task.id, revision: task.revision, status: task.status, checkpoint, required, workflow, stages, current_stage: current,
    next: task.status !== 'open' || affected.size || workRoute?.action === 'review_plan' ? null : current,
    check: receipt ? { check: receipt.check, attempt: receipt.attempt, success: receipt.success, artifact_proof: Boolean(receipt.artifacts) } : null,
    review_required: Boolean(affected.size || required.some(item => item.state === 'stale') || workRoute?.action === 'review_plan') };
}
