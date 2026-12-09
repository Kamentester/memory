import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { enumSchema, fields, id, idSchema, invalid, objectSchema as object, selected, stringSchema as str, text } from './contract.mjs';

const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const kent = ['certainty', 'almost-certain', 'probable', 'chances-about-even', 'probably-not', 'almost-certainly-not', 'impossibility', 'unassessed'];
const estimateFields = ['proposition', 'kent', 'basis', 'confidence_basis', 'revision_condition'];
const stages = {
  frame: { fields: ['decision', 'scope', 'success', 'constraints'], effort: 'low' },
  model: { fields: ['mechanism', 'assumptions', 'boundary', 'implication'], effort: 'medium' },
  assess: { fields: ['claims', 'basis', 'limitations', 'information_gaps'], effort: 'medium' },
  hypothesise: { fields: ['rivals', 'predictions', 'disconfirmation'], effort: 'high' },
  infer: { fields: ['judgement', 'alternatives'], estimate: true, effort: 'high' },
  plan: { fields: ['next_action', 'information_gain', 'decision_rule', 'stop_condition'], effort: 'medium' },
  review: { fields: ['expectation', 'observation', 'explanation', 'revision'], effort: 'medium' },
};
const actions = ['methods', 'scales', 'prepare', 'check', 'effort'];
const demand = { routine: 'low', bounded: 'medium', difficult: 'high', interacting: 'xhigh', exceptional: 'max' };
export const reasoningSchema = object({ action: enumSchema(...actions), stage: idSchema, question: str(512), record: { type: 'object' },
  mode: enumSchema('auto', 'fixed'), fixed: enumSchema(...levels), demand: enumSchema(...Object.keys(demand)),
  supported: { type: 'array', minItems: 1, maxItems: 7, items: enumSchema(...levels) } }, ['action']);

function config(path) {
  if (!isAbsolute(path)) invalid('Use an absolute path for the reasoning profile.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const size = fstatSync(fd);
    if (!size.isFile() || size.size > 32 * 1024) invalid('Use a regular JSON profile within 32 KiB.');
    const bytes = Buffer.alloc(size.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (read === 0) invalid('The reasoning profile changed during reading.');
      offset += read;
    }
    if (fstatSync(fd).mtimeMs !== size.mtimeMs || fstatSync(fd).size !== size.size) invalid('The reasoning profile changed during reading.');
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { invalid('Supply a valid UTF-8 JSON reasoning profile.'); }
  } finally { closeSync(fd); }
}
function profileOf(path) {
  const initial = new Map(Object.entries(stages));
  if (!path) return { name: 'default', methods: initial };
  const value = config(path);
  fields(value, ['name', 'stages']);
  const name = id(value.name);
  const custom = value.stages ?? {};
  fields(custom, Object.keys(custom));
  for (const [key, method] of Object.entries(custom)) {
    fields(method, ['fields', 'estimate', 'effort', 'method']);
    if (!Array.isArray(method.fields) || !method.fields.length || method.fields.length > 16) invalid('Provide 1 to 16 record fields per reasoning stage.');
    const names = method.fields.map(id);
    if (new Set(names).size !== names.length || names.includes('estimate')) invalid('Use distinct field names and reserve estimate for structured likelihood.');
    if (method.estimate !== undefined && typeof method.estimate !== 'boolean') invalid('Use a boolean estimate flag.');
    initial.set(id(key), { fields: names, estimate: method.estimate ?? false,
      effort: selected(method.effort ?? 'medium', levels, 'effort'),
      ...(method.method === undefined ? {} : { method: text(method.method, 'stage method', 2000) }) });
  }
  if (initial.size > 16) invalid('Use up to sixteen reasoning stages.');
  return { name, methods: initial };
}
export function reasoning(path) {
  const profile = profileOf(path);
  const method = key => {
    const value = profile.methods.get(id(key));
    if (!value) invalid('Choose a stage from reasoning methods.');
    return value;
  };
  return args => {
    fields(args, Object.keys(reasoningSchema.properties));
    const action = selected(args.action, actions, 'reasoning action');
    if (action === 'methods') {
      fields(args, ['action']);
      return { profile: profile.name, stages: Object.fromEntries(profile.methods) };
    }
    if (action === 'scales') {
      fields(args, ['action']);
      return { likelihood: kent, effort: levels, separate: ['likelihood', 'evidential_confidence', 'retrieval_usefulness'] };
    }
    if (action === 'effort') {
      fields(args, ['action', 'stage', 'mode', 'fixed', 'demand', 'supported']);
      const mode = selected(args.mode, ['auto', 'fixed'], 'effort mode');
      if (!Array.isArray(args.supported) || !args.supported.length || args.supported.length > levels.length) invalid('Supply the harness’s supported effort levels.');
      const supported = new Set(args.supported.map(value => selected(value, levels, 'supported effort')));
      if (mode === 'fixed') return { mode, level: selected(args.fixed, [...supported], 'fixed effort'), host_applies: true };
      if (args.fixed !== undefined) invalid('Supply fixed only in fixed mode.');
      const intent = args.demand === undefined ? (args.stage === undefined ? 'medium' : method(args.stage).effort)
        : demand[selected(args.demand, Object.keys(demand), 'demand')];
      const within = levels.slice(0, levels.indexOf(intent) + 1).filter(level => supported.has(level));
      return { mode, requested: intent, level: within.at(-1) ?? null, host_applies: true };
    }
    fields(args, action === 'prepare' ? ['action', 'stage', 'question'] : ['action', 'stage', 'question', 'record']);
    const chosen = method(args.stage);
    const question = text(args.question, 'question', 512);
    const required = [...chosen.fields, ...(chosen.estimate ? ['estimate'] : [])];
    if (action === 'prepare') {
      const template = Object.fromEntries(chosen.fields.map(name => [name, '']));
      if (chosen.estimate) template.estimate = Object.fromEntries(estimateFields.map(name => [name, name === 'kent' ? 'unassessed' : '']));
      return { profile: profile.name, stage: args.stage, question, required, template,
        ...(chosen.method ? { method: chosen.method } : {}),
        instruction: 'Check the evidence and judge the meaning separately from the structure.' };
    }
    const issues = [];
    function checkRecord(record, expected, prefix) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) { issues.push(`Use an object for ${prefix || 'record'}.`); return false; }
      for (const key of Object.keys(record)) if (!expected.includes(key)) { issues.push(`Unexpected fields in ${prefix || 'record'}.`); break; }
      return true;
    }
    const checkText = (record, names, prefix) => {
      for (const key of names) {
        try { text(record[key], `${prefix}${key}`, 3000); }
        catch { issues.push(`Supply nonempty ${prefix}${key} within 3000 UTF-8 bytes.`); }
      }
    };
    if (checkRecord(args.record, required, '')) {
      checkText(args.record, chosen.fields, '');
      if (chosen.estimate && checkRecord(args.record.estimate, estimateFields, 'estimate')) {
        checkText(args.record.estimate, estimateFields.filter(field => field !== 'kent'), 'estimate.');
        if (!kent.includes(args.record.estimate.kent)) issues.push('Choose a Kent likelihood label for estimate.kent.');
      }
    }
    return { profile: profile.name, stage: args.stage, question, structure_valid: !issues.length, issues };
  };
}
