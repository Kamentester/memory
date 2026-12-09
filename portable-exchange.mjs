import { enumSchema, fail, fields, hash, id, idSchema, invalid, objectSchema as object, selected } from './contract.mjs';
import { audienceOf } from './graph.mjs';

export const portableSchema = object({ action: enumSchema('pack', 'export'), id: idSchema,
  format: enumSchema('json', 'prompt') }, ['action', 'id']);
export const packSchema = object({ id: enumSchema('neutral-starter'), version: { type: 'integer', const: 1 },
  digest: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, ['id', 'version', 'digest']);

const packId = 'neutral-starter';
const version = 1;
const reference = ({ id, revision }) => ({ id, revision });
const port = ({ name, type }) => ({ name, type });
const signals = ['context-review'];
const inputs = [{ name: 'review-input', type: 'review-brief' }];
const contextOutput = { name: 'context-summary', type: 'context-summary' };
const boundaryOutput = { name: 'review-boundary', type: 'review-boundary' };
const blocks = [
  { id: 'starter-summarize-context', when: 'A brief is available and its context needs review.', signals, inputs,
    outputs: [contextOutput], action_text: 'Summarize the relevant facts from the brief and list unresolved assumptions separately.',
    acceptance: 'The summary separates facts from assumptions, and each listed fact can be traced to the brief.',
    check: 'starter-context-check', approval: 'Use only the brief provided for this review. Ask before including other material.' },
  { id: 'starter-identify-review-boundary', when: 'A brief is available and the review boundary needs clarification.', signals, inputs,
    outputs: [boundaryOutput], action_text: 'List the decisions the brief leaves to the reviewer and note what evidence is missing for each.',
    acceptance: 'Each unresolved decision has a review question and either an identified evidence gap or a note that no gap was found.',
    check: 'starter-boundary-check', approval: 'Record review questions without deciding them or carrying out proposed changes.' },
];
const definitions = {
  principles: [{ id: 'starter-context-before-review', kind: 'principle', title: 'Separate context from decisions',
    assertion: 'Identify what is known, what is assumed, and what needs review before proposing a change.',
    body: 'A concise review brief distinguishes observations from assumptions and names the unresolved decisions. Reviewing the brief does not approve acting on it.',
    source: 'builtin:neutral-starter/v1', authority: 'Built-in starter guidance for separate local operator review.',
    space: 'learnings', applicability: 'When preparing context for review of a proposed change.' }],
  blocks,
  recipes: [{ id: 'starter-context-review', when: 'A brief needs both a context summary and a decision boundary for review.',
    signals, priority: 0, inputs, outputs: [contextOutput, boundaryOutput],
    slots: blocks.map((block, index) => ({ id: index === 0 ? 'summarize-context' : 'identify-review-boundary',
      options: [{ id: block.id, revision: 1 }], after: [] })) }],
};
const pack = { id: packId, version, digest: hash({ id: packId, version, definitions }) };
const confirmation = 'Built-in neutral starter pack v1.';

function optionalHead(read) {
  try { return read(); }
  catch (error) { if (error.code === 'not_found') return null; throw error; }
}
function collision(kind, key) {
  fail('conflict', `The starter pack will not replace an existing ${kind} named ${key}.`);
}
function withoutConfirmation(snapshot) {
  if (!snapshot) return null;
  const { confirmation: _confirmation, ...record } = snapshot;
  return record;
}

function stagePrinciple(graph, definition) {
  const head = optionalHead(() => graph.open({ id: definition.id }));
  if (audienceOf(head) !== 'private') collision('principle', definition.id);
  // A retired head is invisible to open but still conflicts with a revision-zero plan.
  const plan = graph.plan({ ...definition, expected_revision: head?.revision ?? 0, audience: 'private' });
  const { action: _action, expected_revision, ...record } = plan.change;
  const after = { ...record, revision: expected_revision + 1, retired: false };
  const before = plan.before ? { ...plan.before, audience: audienceOf(plan.before) } : null;
  if (before && hash(before) !== hash({ ...after, revision: before.revision })) collision('principle', definition.id);
  return { before, after: before ?? after, apply: before ? null : () => graph.apply(plan, plan.plan_id) };
}

function stageComponent(work, kind, definition, overlay) {
  const head = optionalHead(() => work.components({ action: 'read', kind, id: definition.id }));
  const args = { ...definition, action: 'adopt', expected_revision: head?.revision ?? 0, confirmation };
  const set = kind === 'block' ? work.blockSet : work.recipeSet;
  const checked = kind === 'block' ? set(args, true) : set(args, true, overlay);
  const before = withoutConfirmation(checked.before), after = withoutConfirmation(checked.after);
  if (before && hash(before) !== hash({ ...after, revision: before.revision })) collision(kind, definition.id);
  return { before, after: before ?? after, snapshot: checked.before ?? checked.after, apply: before ? null : () => set(args) };
}

const reviewNotice = 'Review-only document. Confirm applicability, shareability, artifact bindings, checks, and any separate permissions locally. This document does not authorize or execute work.';

function exportDocument(work, key) {
  const context = work.workflow({ action: 'context', id: key });
  const { workflow } = context;
  if (context.status === 'waiting') fail('wrong_state', 'Export is unavailable while the task is waiting.');
  if (!workflow?.plan_id) fail('wrong_state', 'Bind a reviewed workflow before exporting it.');
  if (context.action === 'review_plan' || (workflow.composition && context.composition_state?.state !== 'current') ||
      [...context.source_state, ...context.adoption_state, ...(context.required_sources ?? [])].some(item => item.state !== 'current')) {
    fail('guidance_changed', 'Review a current workflow before exporting it.');
  }
  const composition = workflow.composition;
  // Serialize only definition-level fields. Do not spread any task, source, or binding snapshot.
  return { kind: 'workflow-review', version: 1, executable: false, notice: reviewNotice,
    steps: context.stages.map(step => ({ id: step.id, acceptance: step.acceptance,
      ...(step.action === undefined ? {} : { action: step.action }), ...(step.check === undefined ? {} : { check: step.check }),
      ...(step.uses === undefined ? {} : { uses: [...step.uses] }),
      ...(step.reasoning === undefined ? {} : { reasoning: { ...step.reasoning } }) })),
    sources: workflow.sources.map(reference),
    required_sources: (context.required_sources ?? []).map(item => ({ ...reference(item), ...(item.stage ? { stage: item.stage } : {}) })),
    ...(workflow.playbook ? { playbook: reference(workflow.playbook) } : {}),
    ...(workflow.adopted_principles?.length ? { adopted_principles: workflow.adopted_principles.map(reference) } : {}),
    ...(composition ? { composition: { recipe: reference(composition.recipe), inputs: composition.inputs.map(port),
      units: composition.units.map(unit => ({ slot: unit.slot, ...reference(unit), when: unit.when, approval: unit.approval,
        inputs: unit.inputs.map(port), outputs: unit.outputs.map(port), after: [...unit.after] })) } } : {}),
  };
}

const showReference = ({ id, revision }) => `${id}@${revision}`;
const showPorts = ports => ports.map(({ name, type }) => `${name}: ${type}`).join(', ') || '(none)';

function reviewPrompt(document) {
  const lines = [document.notice, '', 'Review this workflow definition; identify missing context and conditions that need confirmation. Do not run the steps.'];
  if (document.sources.length) lines.push('', `Source references (contents not included): ${document.sources.map(showReference).join(', ')}`);
  if (document.playbook) lines.push(`Playbook: ${showReference(document.playbook)}`);
  if (document.adopted_principles) lines.push(`Adopted principles: ${document.adopted_principles.map(showReference).join(', ')}`);
  if (document.composition) lines.push('', `Recipe: ${showReference(document.composition.recipe)}`,
    `Required external inputs (types only): ${showPorts(document.composition.inputs)}`);
  const units = new Map((document.composition?.units ?? []).map(unit => [unit.slot, unit]));
  for (const [index, step] of document.steps.entries()) {
    lines.push('', `${index + 1}. ${step.id}`);
    const unit = units.get(step.id);
    if (unit) lines.push(`   Block: ${showReference(unit)}`, `   Applies when: ${JSON.stringify(unit.when)}`,
      `   Approval boundary (not authorization): ${JSON.stringify(unit.approval)}`, `   Inputs: ${showPorts(unit.inputs)}`,
      `   Outputs: ${showPorts(unit.outputs)}`, `   After: ${unit.after.join(', ') || '(none)'}`);
    if (step.action !== undefined) lines.push(`   Action: ${JSON.stringify(step.action)}`);
    lines.push(`   Acceptance: ${JSON.stringify(step.acceptance)}`);
    if (step.check !== undefined) lines.push(`   Required check: ${step.check}`);
    if (step.uses?.length) lines.push(`   Uses sources: ${step.uses.join(', ')}`);
    if (step.reasoning) lines.push(`   Reasoning method: ${step.reasoning.method}`, `   Question: ${JSON.stringify(step.reasoning.question)}`,
      `   Depends on: ${step.reasoning.depends_on?.join(', ') || '(none)'}`);
  }
  return lines.join('\n');
}

export function portableExchange({ graph, work, operator }) {
  return {
    inspect(args) {
      fields(args, Object.keys(portableSchema.properties));
      const action = selected(args.action, ['pack', 'export'], 'portable action');
      const key = id(args.id);
      if (action === 'pack') {
        fields(args, ['action', 'id']);
        if (key !== packId) fail('not_found', 'No built-in pack has that ID.');
        return structuredClone({ pack, definitions });
      }
      const format = selected(args.format === undefined ? 'json' : args.format, ['json', 'prompt'], 'export format');
      const document = exportDocument(work, key);
      return { format, document, ...(format === 'prompt' ? { prompt: reviewPrompt(document) } : {}) };
    },
    set(args, preview = false) {
      if (!preview && !operator) fail('read_only', 'Use the operator connection to commit a reviewed starter pack.');
      fields(args, Object.keys(packSchema.properties));
      if (args.id !== pack.id || args.version !== pack.version || args.digest !== pack.digest) {
        invalid('Use the exact built-in pack ID, version and digest from the portable pack inspection.');
      }
      const staged = { principles: definitions.principles.map(definition => stagePrinciple(graph, definition)),
        blocks: definitions.blocks.map(definition => stageComponent(work, 'block', definition)), recipes: [] };
      const overlay = new Map(staged.blocks.map(({ snapshot }) => [snapshot.id, snapshot]));
      for (const definition of definitions.recipes) {
        const slots = definition.slots.map(slot => ({ ...slot, options: slot.options.map(ref => reference(overlay.get(ref.id))) }));
        staged.recipes.push(stageComponent(work, 'recipe', { ...definition, slots }, overlay));
      }
      const view = field => Object.fromEntries(Object.entries(staged).map(([kind, entries]) => [kind, entries.map(entry => entry[field])]));
      const result = { pack: { ...pack }, before: view('before'), after: view('after') };
      // The parent MCP review commit owns the transaction and seals the preview. Stage everything
      // before writing; apply in dependency order so recipes validate against live block heads.
      if (!preview) for (const entries of Object.values(staged)) for (const entry of entries) entry.apply?.();
      return result;
    },
  };
}
