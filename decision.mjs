import { enumSchema, fail, fields, hash, id, idSchema, integerSchema, invalid, number,
  objectSchema, selected, stringSchema, text, transaction } from './contract.mjs';

const outcomes = ['recommend', 'abstain'];
const referenceSchema = objectSchema({ id: idSchema, revision: integerSchema(1) }, ['id', 'revision']);
const refs = minItems => ({ type: 'array', minItems, maxItems: 6, uniqueItems: true, items: referenceSchema });
const request = objectSchema({ question: stringSchema(1500), evidence: refs(1) }, ['question', 'evidence']);
const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const advisory = objectSchema({ model: stringSchema(120), outcome: enumSchema(...outcomes),
  reason: stringSchema(1500), recommendation: stringSchema(1500), citations: refs(0) },
['model', 'outcome', 'reason', 'citations']);
const prepare = objectSchema({ action: enumSchema('prepare'), request }, ['action', 'request']);
const check = objectSchema({ action: enumSchema('check'), request, packet_id: digest, advisory },
  ['action', 'request', 'packet_id', 'advisory']);
export const decisionSchema = { type: 'object', anyOf: [prepare, check] };

function readRefs(value, minimum) {
  if (!Array.isArray(value) || value.length < minimum || value.length > 6) invalid('Supply the documented number of evidence references.');
  const list = value.map(entry => {
    fields(entry, ['id', 'revision']);
    return { id: id(entry.id), revision: number(entry.revision, 'revision', 1) };
  });
  if (new Set(list.map(entry => entry.id)).size !== list.length) invalid('Reference each evidence ID at most once.');
  return list;
}

export function decisionHandoff(db, graph, state) {
  return args => transaction(db, () => {
    fields(args, Object.keys(check.properties));
    const action = selected(args.action, ['prepare', 'check'], 'decision action');
    fields(args, Object.keys((action === 'prepare' ? prepare : check).properties));
    fields(args.request, ['question', 'evidence']);
    const question = text(args.request.question, 'decision question', 1500);
    const references = readRefs(args.request.evidence, 1);
    const evidence = references.map(ref => {
      const { id, revision, kind, title, assertion, body, source } = graph.open({ id: ref.id });
      if (revision !== ref.revision) fail('guidance_changed', 'An evidence revision changed. Inspect the current sources and prepare a new packet.');
      return { id, revision, kind, title, assertion, body, source };
    });
    const packet = { schema_version: 1, question, evidence };
    if (Buffer.byteLength(JSON.stringify(packet)) > 12 * 1024) invalid('The decision packet exceeds 12 KiB. Select fewer or shorter evidence records.');
    const packet_id = hash({ collection: state.store_id, scope: state.scope, packet });
    if (action === 'prepare') return { packet_id, packet };
    if (args.packet_id !== packet_id) fail('packet_mismatch', 'Use the original packet ID and exact request in the same collection and scope.');
    fields(args.advisory, Object.keys(advisory.properties));
    const output = args.advisory;
    const model = text(output.model, 'model label', 120, true);
    const outcome = selected(output.outcome, outcomes, 'decision outcome');
    const reason = text(output.reason, 'advisory reason', 1500);
    const citations = readRefs(output.citations, outcome === 'recommend' ? 1 : 0);
    const byID = new Map(references.map(ref => [ref.id, ref.revision]));
    if (citations.some(ref => byID.get(ref.id) !== ref.revision)) invalid('Cite only the exact evidence revisions in the prepared packet.');
    if (outcome === 'abstain' && output.recommendation !== undefined) invalid('An abstention cannot include a recommendation.');
    const recommendation = outcome === 'recommend' ? { recommendation: text(output.recommendation, 'recommendation', 1500) } : {};
    return { packet_id, disposition: 'advisory_only', checked: 'shape_and_current_citations',
      advisory: { model, outcome, reason, citations, ...recommendation } };
  }, false);
}
