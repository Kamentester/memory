import { enumSchema, fail, fields, hash, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, selected, stringSchema as str, text, transaction } from './contract.mjs';
import { sha, shaSchema } from './task-evidence.mjs';

export const blocksDDL = `CREATE TABLE workflow_components (
  scope TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('block','recipe')), id TEXT NOT NULL,
  revision INTEGER NOT NULL, current INTEGER NOT NULL CHECK(current IN (0,1)), snapshot TEXT NOT NULL,
  PRIMARY KEY(scope,kind,id,revision)
) STRICT;
CREATE UNIQUE INDEX workflow_component_head ON workflow_components(scope,kind,id) WHERE current=1;`;
const kinds = ['block', 'recipe'];
const maxChoices = 256;
const array = (items, maxItems, minItems = 0) => ({ type: 'array', items, maxItems, minItems });
const refSchema = object({ id: idSchema, revision: int(1) }, ['id', 'revision']);
const portFields = { name: idSchema, type: idSchema };
const portSchema = object(portFields, ['name', 'type']);
const artifactSchema = object({ ...portFields, evidence: str(500), sha256: shaSchema }, ['name', 'type', 'evidence']);
const signalsSchema = { ...array(idSchema, 8), uniqueItems: true };
const slotSchema = object({ id: idSchema, options: array(refSchema, 3, 1), after: signalsSchema }, ['id', 'options']);
const blockFields = { when: str(600), signals: signalsSchema, action_text: str(1000), acceptance: str(500), check: idSchema,
  approval: str(600), inputs: array(portSchema, 8), outputs: array(portSchema, 8) };
const recipeFields = { when: str(600), signals: signalsSchema, priority: int(0, 10), inputs: array(portSchema, 8),
  outputs: array(portSchema, 8), slots: array(slotSchema, 8, 1) };
const config = { id: idSchema, expected_revision: int(0), confirmation: str(600), action: enumSchema('adopt', 'retire') };
export const blockReviewSchema = object({ ...config, ...blockFields }, Object.keys(config));
export const recipeReviewSchema = object({ ...config, ...recipeFields }, Object.keys(config));
export const componentsSchema = object({ action: enumSchema('list', 'read', 'route', 'compose'), kind: enumSchema(...kinds),
  id: idSchema, revision: int(1), task_id: idSchema, expected_revision: int(1), signals: signalsSchema, inputs: array(artifactSchema, 8), keep: int(0, 8) }, ['action']);
const unitSchema = object({ slot: idSchema, ...refSchema.properties, when: str(600), approval: str(600), inputs: array(portSchema, 8),
  outputs: array(portSchema, 8), after: signalsSchema }, ['slot', 'id', 'revision', 'when', 'approval', 'inputs', 'outputs', 'after']);
export const compositionSchema = object({ recipe: refSchema, signals: signalsSchema, inputs: array(artifactSchema, 8), units: array(unitSchema, 8, 1) },
  ['recipe', 'signals', 'inputs', 'units']);

function rows(value, limit, normalize, key, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > limit) invalid(`Supply ${min} to ${limit} entries.`);
  const result = value.map(normalize);
  if (new Set(result.map(key)).size !== result.length) invalid('Each entry needs a distinct name or ID.');
  return result;
}
const tokens = (value = [], min = 0) => rows(value, 8, id, x => x, min).sort();
const cite = value => {
  fields(value, ['id', 'revision']);
  return { id: id(value.id), revision: number(value.revision, 'component revision', 1) };
};
function ports(value = [], external = false) {
  return rows(value, 8, item => {
    fields(item, external ? ['name', 'type', 'evidence', 'sha256'] : ['name', 'type']);
    return { name: id(item.name), type: id(item.type), ...(external ? { evidence: text(item.evidence, 'input evidence reference', 500, true),
      ...(item.sha256 === undefined ? {} : { sha256: sha(item.sha256) }) } : {}) };
  }, item => item.name).sort((a, b) => a.name.localeCompare(b.name, 'en'));
}
const matches = (required, seen) => required.every(key => seen.includes(key));
const pointer = ({ id, revision }) => ({ id, revision });
const refKey = ref => `${ref.id}@${ref.revision}`;
const equal = (a, b) => hash(a) === hash(b);

// Assemble one combination. An artifact has exactly one producer; blocked slots cannot run early.
function order(recipe, chosen) {
  const producers = new Map(recipe.inputs.map(port => [port.name, { type: port.type, slot: null }]));
  for (const { slot, block } of chosen) for (const port of block.outputs) {
    if (producers.has(port.name)) return null;
    producers.set(port.name, { type: port.type, slot: slot.id });
  }
  const consumes = port => producers.get(port.name)?.type === port.type;
  if (!recipe.outputs.every(consumes)) return null;
  const pending = [];
  for (const { slot, block } of chosen) {
    if (!block.inputs.every(consumes)) return null;
    const after = [...new Set([...slot.after, ...block.inputs.map(port => producers.get(port.name).slot).filter(Boolean)])].sort();
    pending.push({ slot, block, after });
  }
  const ordered = [];
  const ready = new Set();
  while (pending.length) {
    const next = pending.findIndex(item => item.after.every(dep => ready.has(dep)));
    if (next < 0) return null;
    const [item] = pending.splice(next, 1);
    ready.add(item.slot.id);
    ordered.push(item);
  }
  return ordered;
}
function selectOrder(recipe, options) {
  const selected = [];
  function visit(index) {
    if (index === recipe.slots.length) return order(recipe, selected);
    for (const block of options[index]) {
      selected.push({ slot: recipe.slots[index], block });
      const found = visit(index + 1);
      selected.pop();
      if (found) return found;
    }
    return null;
  }
  return visit(0);
}

export function componentRegistry(db, scope, operator) {
  function read(kind, key, revision) {
    const row = revision === undefined
      ? db.prepare('SELECT snapshot FROM workflow_components WHERE scope=? AND kind=? AND id=? AND current=1').get(scope, kind, key)
      : db.prepare('SELECT snapshot FROM workflow_components WHERE scope=? AND kind=? AND id=? AND revision=?').get(scope, kind, key, revision);
    return row ? JSON.parse(row.snapshot) : null;
  }
  function active(kind, ref) {
    const row = read(kind, ref.id);
    if (!row || row.retired || (ref.revision !== undefined && ref.revision !== row.revision)) return null;
    return row;
  }
  function optionsFor(recipe, overlay) {
    return recipe.slots.map(slot => slot.options.map(ref => {
      const item = (overlay?.get(ref.id)?.revision === ref.revision ? overlay.get(ref.id) : active('block', ref));
      if (!item) fail('guidance_changed', `Review the recipe against the current block ${ref.id}.`);
      return item;
    }));
  }
  const heads = kind => db.prepare('SELECT snapshot FROM workflow_components WHERE scope=? AND kind=? AND current=1 ORDER BY id').all(scope, kind)
    .map(row => JSON.parse(row.snapshot));
  function routes(signals) {
    const sorted = heads('recipe').filter(recipe => !recipe.retired && matches(recipe.signals, signals))
      .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id, 'en'));
    return sorted.filter(item => item.priority === sorted[0]?.priority);
  }
  function assemble(request) {
    const ref = cite(request.recipe);
    const recipe = active('recipe', ref);
    if (!recipe) fail('guidance_changed', 'Review the current recipe before composing this workflow.');
    const signals = tokens(request.signals);
    if (!matches(recipe.signals, signals)) fail('no_match', 'The recipe does not apply to the observed signals.');
    const inputs = ports(request.inputs, true);
    if (!equal(recipe.inputs, inputs.map(({ name, type }) => ({ name, type })))) fail('incompatible_inputs', 'Supply all and only the recipe inputs with matching types and evidence references.');
    const options = optionsFor(recipe).map(items => items.filter(block => matches(block.signals, signals)));
    const ordered = selectOrder(recipe, options);
    if (!ordered) fail('incompatible_components', 'No applicable assembly satisfies the artifact types and dependency order.');
    const units = ordered.map(({ slot, block, after }) => ({ slot: slot.id, ...pointer(block), when: block.when, approval: block.approval,
      inputs: block.inputs, outputs: block.outputs, after }));
    return { composition: { recipe: ref, signals, inputs, units }, recipe,
      steps: ordered.map(({ slot, block }) => ({ id: slot.id, action: block.action_text, acceptance: block.acceptance, check: block.check })) };
  }
  return {
    state(binding) {
      if (!binding) return null;
      const stale = [...(!active('recipe', binding.recipe) ? [{ kind: 'recipe', ...binding.recipe }] : []),
        ...binding.units.filter(unit => !active('block', unit)).map(unit => ({ kind: 'block', ...pointer(unit) }))];
      return { state: stale.length ? 'stale' : 'current', stale };
    },
    validate(binding, steps) {
      fields(binding, Object.keys(compositionSchema.properties));
      const actual = assemble(binding);
      if (!equal(binding, actual.composition)) fail('plan_mismatch', 'Use the exact selected block revisions and artifact wiring.');
      let index = 0;
      for (const { uses: _uses, ...step } of steps) if (index < actual.steps.length && equal(step, actual.steps[index])) index++;
      if (index !== actual.steps.length) fail('protected_block', 'Retain the composed actions and their required check stages in order.');
      return actual.composition;
    },
    set(kind, args, preview = false, overlay) {
      if (!preview && !operator) fail('read_only', 'Use the operator connection to adopt a component.');
      return transaction(db, () => {
        const action = selected(args?.action, ['adopt', 'retire'], 'component action');
        const shape = kind === 'block' ? blockFields : recipeFields;
        fields(args, action === 'retire' ? Object.keys(config) : [...Object.keys(config), ...Object.keys(shape)]);
        const key = id(args.id);
        const before = read(kind, key);
        const expected = number(args.expected_revision, 'expected_revision', 0);
        if (expected !== (before?.revision ?? 0)) fail('conflict', 'Read the current component revision and prepare a fresh change.');
        const confirmation = text(args.confirmation, 'operator confirmation', 600);
        const base = { kind, id: key, revision: expected + 1, confirmation, retired: action === 'retire' };
        let after;
        if (action === 'retire') {
          if (!before || before.retired) fail('not_found', 'Retirement requires an active component.');
          after = { ...before, ...base };
        } else {
          if (!before && heads(kind).length >= 64) fail('capacity', 'This scope has reached 64 component IDs of this kind.');
          after = { ...base, when: text(args.when, 'applicability', 600), signals: tokens(args.signals, kind === 'recipe' ? 1 : 0),
            inputs: ports(args.inputs), outputs: ports(args.outputs) };
          if (kind === 'block') {
            if (after.inputs.some(input => after.outputs.some(output => output.name === input.name))) invalid('Give output artifacts a different name from the inputs.');
            Object.assign(after, { action_text: text(args.action_text, 'block action', 1000), acceptance: text(args.acceptance, 'acceptance', 500),
              check: id(args.check), approval: text(args.approval, 'approval boundary', 600) });
          } else {
            after.priority = number(args.priority ?? 0, 'priority', 0, 10);
            after.slots = rows(args.slots, 8, slot => {
              fields(slot, ['id', 'after', 'options']);
              return { id: id(slot.id), after: tokens(slot.after), options: rows(slot.options, 3, cite, refKey, 1) };
            }, slot => slot.id, 1);
            const ids = new Set(after.slots.map(slot => slot.id));
            if (after.slots.some(slot => slot.after.some(dep => dep === slot.id || !ids.has(dep)))) invalid('Each dependency needs a different existing slot.');
            if (after.slots.reduce((n, slot) => n * slot.options.length, 1) > maxChoices) invalid('Use at most 256 combinations of block options.');
            if (!selectOrder(after, optionsFor(after, preview ? overlay : undefined))) fail('incompatible_components', 'The recipe has no acyclic, type-compatible assembly.');
          }
        }
        if (preview) return { before, after };
        db.prepare('UPDATE workflow_components SET current=0 WHERE scope=? AND kind=? AND id=? AND current=1').run(scope, kind, key);
        db.prepare('INSERT INTO workflow_components VALUES (?,?,?,?,1,?)').run(scope, kind, key, expected + 1, JSON.stringify(after));
        return { scope, ...after };
      }, !preview);
    },
    inspect(args) {
      if (args.action === 'route') {
        fields(args, ['action', 'signals']);
        const candidates = routes(tokens(args.signals));
        if (!candidates.length) return { scope, action: 'quiet' };
        if (candidates.length > 1) return { scope, action: 'choose_recipe', recipes: candidates.slice(0, 3).map(pointer), omitted: Math.max(0, candidates.length - 3) };
        const [recipe] = candidates;
        try { optionsFor(recipe); }
        catch (error) { if (error.code !== 'guidance_changed') throw error; return { scope, action: 'review_recipe', recipe: pointer(recipe) }; }
        return { scope, action: 'offer_recipe', recipe: pointer(recipe) };
      }
      const kind = selected(args.kind, kinds, 'component kind');
      if (args.action === 'list') {
        fields(args, ['action', 'kind']);
        return { scope, kind, components: heads(kind).filter(item => !item.retired).map(pointer) };
      }
      fields(args, ['action', 'kind', 'id', 'revision']);
      const row = read(kind, id(args.id), args.revision === undefined ? undefined : number(args.revision, 'revision', 1));
      if (!row || (row.retired && args.revision === undefined)) fail('not_found', 'No component matches this scope and revision.');
      return { scope, ...row };
    },
    draft(args, task) {
      fields(args, ['action', 'id', 'revision', 'task_id', 'expected_revision', 'signals', 'inputs', 'keep']);
      if (task.status !== 'open') fail('wrong_state', 'Open a task before composing its workflow.');
      const recipe = active('recipe', { id: id(args.id), revision: number(args.revision, 'recipe revision', 1) });
      if (!recipe) fail('guidance_changed', 'Read the current recipe revision.');
      const actual = assemble({ recipe: pointer(recipe), signals: args.signals, inputs: args.inputs });
      return { action: 'propose', id: task.id, expected_revision: args.expected_revision, keep: args.keep ?? 0,
        rationale: `Compose recipe ${recipe.id} at revision ${recipe.revision}.`, working_rules: `Applicability: ${recipe.when}`,
        composition: actual.composition, steps: actual.steps, sources: [] };
    },
  };
}
