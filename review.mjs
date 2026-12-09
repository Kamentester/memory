import { enumSchema, fail, fields, hash, idSchema, integerSchema as int, objectSchema as object, selected, stringSchema as str, transaction } from './contract.mjs';
import { graphSchemas } from './graph.mjs';
import { linksSchema, proofSchema } from './task-evidence.mjs';
import { batchSchema as maintenanceBatchSchema } from './knowledge-maintenance.mjs';
import { packSchema } from './portable-exchange.mjs';
import { blockReviewSchema, recipeReviewSchema } from './blocks.mjs';

export const reviewDDL = `CREATE TABLE operator_receipts (
  approval_id TEXT PRIMARY KEY, scope TEXT NOT NULL, operation TEXT NOT NULL, result TEXT NOT NULL
) STRICT;`;
const operations = ['node', 'relationship', 'workflow', 'working-rule', 'guidance', 'session-profile', 'check-receipt', 'block', 'recipe', 'task-evidence', 'knowledge-batch', 'starter-pack'];
const jsonObject = { type: 'object', additionalProperties: true };
const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const envelopeSchema = object({ version: { type: 'integer', const: 1 }, store_id: { type: 'string' }, scope: { type: 'string' },
  operation: enumSchema(...operations), payload: jsonObject, preview: jsonObject, approval_id: digest },
['version', 'store_id', 'scope', 'operation', 'payload', 'preview', 'approval_id']);
const revisioned = { expected_revision: int(0), confirmation: str(800) };
const named = { ...revisioned, id: idSchema };
const requiredRecord = ['action', 'id', 'expected_revision', 'confirmation'];
const signals = { type: 'array', maxItems: 8, uniqueItems: true, items: idSchema };
const priority = int(0, 10);
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const payloadSchemas = {
  block: blockReviewSchema, recipe: recipeReviewSchema,
  'task-evidence': linksSchema, 'knowledge-batch': maintenanceBatchSchema, 'starter-pack': packSchema,
  node: graphSchemas.plan,
  relationship: graphSchemas.edgePlan,
  workflow: object({ version: { const: 1 }, store_id: str(80), scope: str(161), id: idSchema,
    expected_revision: int(1), change: jsonObject, plan_id: digest },
  ['version', 'store_id', 'scope', 'id', 'expected_revision', 'change', 'plan_id']),
  'working-rule': object({ ...named, confirmation: str(512), action: enumSchema('confirm', 'retire'), strength: str(800), support: str(800),
    events: { type: 'array', minItems: 1, maxItems: 8, uniqueItems: true, items: enumSchema('start', 'recover', 'change') },
    signals, mode: enumSchema('preserve-first-pass', 'challenge', 'offer-support'), intervention: str(1200), stop_when: str(600),
    exceptions: str(800), priority }, requiredRecord),
  guidance: object({ ...named, action: enumSchema('adopt', 'retire'), kind: enumSchema('principle', 'playbook'), source_revision: int(1),
    signals, priority, when: str(600), stop_when: str(600), steps: { type: 'array', minItems: 1, maxItems: 8, items:
      object({ id: idSchema, action: str(1000), acceptance: str(500), check: idSchema }, ['id', 'action', 'acceptance']) } }, requiredRecord),
  'session-profile': object({ ...revisioned, confirmation: str(600), onboarding: enumSchema('complete', 'skipped', 'new'),
    coaching: enumSchema('off', 'occasional', 'guided'),
    chat: nullable(object({ preset: enumSchema('direct', 'warm'), style: str(600) })),
    draft: nullable(object({ style: str(600), examples: { type: 'array', maxItems: 2, items: str(400) } }, ['style'])),
    dismiss: idSchema, restore: idSchema }, ['expected_revision', 'confirmation']),
  'check-receipt': object({ id: idSchema, expected_revision: int(1), stage: idSchema, check: idSchema, success: { type: 'boolean' }, evidence: str(2000), artifacts: proofSchema },
    ['id', 'expected_revision', 'stage', 'check', 'success', 'evidence']),
};
export const reviewSchema = object({ operation: enumSchema(...operations) }, ['operation']);
export function reviewInput(args) {
  fields(args, ['operation']);
  const operation = selected(args.operation, operations, 'operation');
  return { operation, inputSchema: payloadSchemas[operation], saves: false };
}
export const prepareSchema = object({ operation: enumSchema(...operations), payload: jsonObject }, ['operation', 'payload']);
export const commitSchema = object({ review: envelopeSchema, approved_id: digest }, ['review', 'approved_id']);

export function operatorReview(db, store, operator) {
  const { store_id, scope } = store.state;
  const { graph, work } = store;
  const scoped = new Map([
    ['working-rule', work.ruleSet], ['guidance', work.guidanceSet], ['session-profile', work.profileSet], ['check-receipt', work.receipt],
    ['task-evidence', work.evidenceSet], ['knowledge-batch', store.maintenance.set], ['starter-pack', store.exchange.set],
    ['block', work.blockSet], ['recipe', work.recipeSet],
  ]);
  function build(operation, payload) {
    let preview;
    if (operation === 'node' || operation === 'relationship') {
      const plan = (operation === 'node' ? graph.plan : graph.edgePlan)(payload);
      payload = plan.change;
      preview = { plan };
    } else if (operation === 'workflow') {
      preview = work.workflowApply(payload, payload?.plan_id, true);
    } else {
      preview = scoped.get(operation)(payload, true);
    }
    const body = { version: 1, store_id, scope, operation, payload, preview };
    // Leave room for the MCP commit request and its additional argument fields.
    if (Buffer.byteLength(JSON.stringify(body)) > 96 * 1024) fail('review_too_large', 'Narrow the change before preparing it for review.');
    return { ...body, approval_id: hash(body) };
  }
  return {
    prepare(args) {
      fields(args, ['operation', 'payload']);
      const operation = selected(args.operation, operations, 'operation');
      return transaction(db, () => build(operation, args.payload), false);
    },
    commit(args) {
      if (!operator) fail('read_only', 'Use the operator connection to commit a reviewed change.');
      fields(args, ['review', 'approved_id']);
      fields(args.review, Object.keys(envelopeSchema.properties));
      const { approval_id, ...body } = args.review;
      if (body.store_id !== store_id || body.scope !== scope) fail('wrong_scope', 'Use the collection and scope that produced this review.');
      if (body.version !== 1 || typeof args.approved_id !== 'string' || approval_id !== args.approved_id || approval_id !== hash(body)) {
        fail('plan_mismatch', 'Use the exact reviewed payload and operator-selected approval ID.');
      }
      const operation = selected(body.operation, operations, 'operation');
      return transaction(db, () => {
        const prior = db.prepare('SELECT result FROM operator_receipts WHERE approval_id=? AND scope=? AND operation=?').get(approval_id, scope, operation);
        if (prior) return { approval_id, operation, scope, already_committed: true, result: JSON.parse(prior.result) };
        const checked = build(operation, body.payload);
        if (checked.approval_id !== approval_id) fail('review_changed', 'Live state changed since preparation. Review a fresh proposal.');
        let result;
        if (operation === 'node' || operation === 'relationship') {
          const plan = checked.preview.plan;
          result = graph.apply(plan, plan.plan_id);
        } else if (operation === 'workflow') {
          result = work.workflowApply(body.payload, body.payload.plan_id);
        } else {
          result = scoped.get(operation)(body.payload);
        }
        db.prepare('INSERT INTO operator_receipts VALUES (?,?,?,?)').run(approval_id, scope, operation, JSON.stringify(result));
        return { approval_id, operation, scope, already_committed: false, result };
      });
    },
  };
}
