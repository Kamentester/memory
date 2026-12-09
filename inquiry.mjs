import { enumSchema, fail, fields, id, idSchema, integerSchema, invalid, number, objectSchema, selected, stringSchema, text } from './contract.mjs';
import { reasoning } from './reasoning.mjs';

const standard = reasoning();
const methods = {
  frame: ['unclear-question', 'The decision, scope, or success condition is unclear.', 'A bounded question with explicit constraints.'],
  model: ['unclear-mechanism', 'A causal mechanism or dependency is unclear.', 'An explanation with assumptions and a stated boundary.'],
  assess: ['evidence-conflict', 'Sources disagree, or their relevance or reliability is uncertain.', 'A comparison of the claims, their support, and remaining evidence gaps.'],
  hypothesise: ['rival-explanations', 'More than one explanation fits the observations.', 'Rival explanations and predictions that could distinguish them.'],
  infer: ['judgement-needed', 'The agent must form a judgement from assessed evidence.', 'A judgement with alternatives, likelihood, confidence basis, and a revision condition.'],
  plan: ['next-check-unclear', 'The next useful inquiry move or stopping condition is unclear.', 'A next action with expected information gain and a stopping condition.'],
  review: ['unexpected-result', 'An observation differs from the expectation.', 'A comparison and a proposed revision to the explanation or method.'],
};
export const inquiryGapSchema = enumSchema(...Object.values(methods).map(([gap]) => gap));
const reference = objectSchema({ id: idSchema, revision: integerSchema(1) }, ['id', 'revision']);
export const inquiryStepSchema = objectSchema({ method: enumSchema(...Object.keys(methods)), question: stringSchema(512),
  depends_on: { type: 'array', maxItems: 7, uniqueItems: true, items: idSchema } }, ['method', 'question']);
export const contributionSchema = objectSchema({ record: { type: 'object', additionalProperties: true }, contribution: stringSchema(1000),
  citations: { type: 'array', maxItems: 8, uniqueItems: true, items: reference } }, ['record', 'contribution', 'citations']);

function useMethod(method, question) {
  return standard({ action: 'prepare', stage: method, question });
}
export function inquiryStep(value, uses) {
  fields(value, Object.keys(inquiryStepSchema.properties));
  const method = selected(value.method, Object.keys(methods), 'inquiry method');
  const question = text(value.question, 'inquiry question', 512);
  const after = value.depends_on ?? [];
  if (!Array.isArray(after) || after.length > 7 || new Set(after).size !== after.length) invalid('Use up to seven distinct earlier stage IDs.');
  if (['assess', 'infer', 'review'].includes(method) && !uses.length && !after.length) {
    invalid('Bind at least one source or earlier stage for this reasoning method.');
  }
  return { method, question, ...(after.length ? { depends_on: after.map(id).sort() } : {}) };
}

export function inquiryRoute(task, route, args) {
  fields(args, ['action', 'id', 'gap', 'question']);
  if (args.gap === undefined && args.question !== undefined) invalid('Supply a gap when proposing a reasoning question.');
  const context = { id: task.id, revision: task.revision, host_judges: true };
  if (task.status !== 'open') return { ...context, state: task.status === 'done' ? 'stop' : 'wait' };
  if (route.action === 'review_plan') return { ...context, state: 'review_plan' };
  if (args.gap !== undefined) {
    const gap = selected(args.gap, inquiryGapSchema.enum, 'observed reasoning gap');
    const [method, [, when, contribution]] = Object.entries(methods).find(([, item]) => item[0] === gap);
    const question = text(args.question, 'inquiry question', 512);
    return { ...context, state: 'suggestion', gap, when, contribution, candidate: { method, question }, template: useMethod(method, question),
      instruction: 'Check that the method fits. To change the workflow, propose and review the step with its source and earlier-stage dependencies.' };
  }
  const step = route.next;
  if (!step?.reasoning) return { ...context, state: 'no_reasoning_step', gaps: inquiryGapSchema.enum };
  const { method, question, depends_on = [] } = step.reasoning;
  const sourceIDs = new Set(step.uses ?? []);
  return { ...context, state: 'bound', stage: step.id, method, template: useMethod(method, question),
    sources: (task.workflow?.sources ?? []).filter(ref => sourceIDs.has(ref.id)),
    inputs: depends_on.map(key => task.accepted.find(item => item.stage === key)).filter(Boolean),
    instruction: 'Open the pinned sources and assess the result yourself. Submit a structured contribution through work_task advance. Any operator check still applies.' };
}

export function acceptContribution(task, stage, value) {
  if (!stage.reasoning) {
    if (value !== undefined) invalid('Submit a structured contribution only for a reviewed reasoning step.');
    return {};
  }
  if (value === undefined) fail('contribution_required', 'Submit a structured contribution for this reasoning step.');
  fields(value, Object.keys(contributionSchema.properties));
  const { method, question, depends_on = [] } = stage.reasoning;
  if (depends_on.some(key => !task.accepted.some(item => item.stage === key))) fail('dependency_required', 'Accept the earlier reasoning inputs first.');
  const { structure_valid, issues } = standard({ action: 'check', stage: method, question, record: value.record });
  if (!structure_valid) fail('invalid_input', issues[0]);
  if (Buffer.byteLength(JSON.stringify(value.record)) > 3072) invalid('Use a reasoning record within 3072 UTF-8 bytes.');
  const sources = new Map(task.workflow.sources.filter(item => (stage.uses ?? []).includes(item.id)).map(item => [item.id, item.revision]));
  if (!Array.isArray(value.citations) || value.citations.length > 8 || (sources.size && !value.citations.length)) {
    invalid('Supply up to eight citations, including at least one if the step binds sources.');
  }
  const citations = value.citations.map(ref => {
    fields(ref, ['id', 'revision']);
    const key = id(ref.id), revision = number(ref.revision, 'citation revision', 1);
    if (sources.get(key) !== revision) invalid('Cite only the exact source revisions bound to this step.');
    return { id: key, revision };
  });
  if (new Set(citations.map(ref => ref.id)).size !== citations.length) invalid('Cite each source only once.');
  return { analysis: { method, question, depends_on, record: value.record,
    contribution: text(value.contribution, 'contribution', 1000), citations, checked: 'structure_and_bound_citations' } };
}
