import { enumSchema, fail, fields, hash, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, selected, text, transaction } from './contract.mjs';

const events = ['start', 'recover', 'change'];
const modes = ['preserve-first-pass', 'challenge', 'offer-support'];
const tagsSchema = { type: 'array', maxItems: 8, uniqueItems: true, items: idSchema };
export const ruleSchema = object({ action: enumSchema('list', 'read'), id: idSchema, revision: int(1) }, ['action']);
export const briefingSchema = object({ id: idSchema, expected_revision: int(1), event: enumSchema(...events), signals: tagsSchema,
  first_pass: enumSchema('pending', 'shared'), seen_brief: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, ['id', 'event']);
export const collaborationDDL = `
CREATE TABLE collaboration_rules (
  scope TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
  current INTEGER NOT NULL CHECK(current IN (0,1)), snapshot TEXT NOT NULL,
  PRIMARY KEY(scope,id,revision)
) STRICT;
CREATE UNIQUE INDEX collaboration_rule_head ON collaboration_rules(scope,id) WHERE current=1;`;

function distinct(values, allowed, name, min = 1) {
  if (!Array.isArray(values) || values.length < min || values.length > 8) invalid(`Supply ${min} to 8 ${name}.`);
  const result = values.map(value => allowed ? selected(value, allowed, name) : id(value));
  if (new Set(result).size !== result.length) invalid(`Use distinct ${name}.`);
  return result.sort();
}
function normalize(args, before) {
  const action = selected(args.action, ['confirm', 'retire'], 'working rule action');
  const confirmation = text(args.confirmation, 'operator confirmation or source reference', 512);
  const revision = (before?.revision ?? 0) + 1;
  if (action === 'retire') {
    fields(args, ['action', 'id', 'expected_revision', 'confirmation']);
    if (!before || before.retired) fail('not_found', 'There is no active working rule to retire.');
    return { ...before, revision, retired: true, confirmation };
  }
  fields(args, ['action', 'id', 'expected_revision', 'confirmation', 'strength', 'support', 'events', 'signals', 'mode', 'intervention', 'stop_when', 'exceptions', 'priority']);
  return { id: id(args.id), revision, retired: false, confirmation,
    strength: args.strength === undefined ? null : text(args.strength, 'strength to preserve', 800),
    support: text(args.support, 'support the user wants', 800),
    events: distinct(args.events, events, 'events'), signals: distinct(args.signals, null, 'signals'),
    mode: selected(args.mode, modes, 'intervention mode'), intervention: text(args.intervention, 'intervention', 1200),
    stop_when: text(args.stop_when, 'stopping condition', 600),
    exceptions: args.exceptions === undefined ? null : text(args.exceptions, 'exceptions', 800),
    priority: number(args.priority ?? 0, 'priority', 0, 10) };
}
const notice = (kind, recommendation, reason, extra = {}) => ({ kind, recommendation, reason, ...extra });
function taskNotice(task, route, receipt) {
  const stage = task.stages[task.current];
  if (task.status === 'done') return { quiet: 'The task is complete.' };
  if (task.status === 'waiting') return notice('wait', 'Wait for the recorded condition to change.', task.blocker);
  if (route?.action === 'review_plan') return notice('review-workflow', 'Review the changed guidance before advancing.', 'A workflow source, adoption, recipe, or block revision changed.',
    { stale_sources: [...route.source_state, ...(route.required_sources ?? [])].filter(source => source.state === 'stale') });
  if (stage?.check && receipt?.success === false) return notice('failed-check', 'Inspect the failed check before advancing.', receipt.evidence, { stage: stage.id, check: stage.check, attempt: receipt.attempt });
  return null;
}
export function collaboration(db, scope, operator, storeId) {
  function lookup(key, revision) {
    const row = revision === undefined
      ? db.prepare('SELECT snapshot FROM collaboration_rules WHERE scope=? AND id=? AND current=1').get(scope, key)
      : db.prepare('SELECT snapshot FROM collaboration_rules WHERE scope=? AND id=? AND revision=?').get(scope, key, revision);
    return row ? JSON.parse(row.snapshot) : null;
  }
  const current = () => db.prepare('SELECT snapshot FROM collaboration_rules WHERE scope=? AND current=1 ORDER BY id').all(scope).map(row => JSON.parse(row.snapshot));
  return {
    rules(args) {
      fields(args, Object.keys(ruleSchema.properties));
      if (args.action === 'list') {
        fields(args, ['action']);
        return { scope, rules: current().filter(rule => !rule.retired) };
      }
      selected(args.action, ['read'], 'working rule action');
      const row = lookup(id(args.id), args.revision === undefined ? undefined : number(args.revision, 'revision', 1));
      if (!row || (row.retired && args.revision === undefined)) fail('not_found', 'No matching working rule in the connected scope.');
      return { scope, ...row };
    },
    set(args, preview = false) {
      if (!preview && !operator) fail('read_only', 'Use the operator CLI to confirm or retire a working rule.');
      return transaction(db, () => {
        const key = id(args?.id);
        const before = lookup(key);
        if (number(args.expected_revision, 'expected_revision', 0) !== (before?.revision ?? 0)) fail('conflict', 'Read the current working rule revision before editing it.');
        if (!before && current().length >= 64) fail('capacity', 'This scope has reached its limit of 64 working rule IDs.');
        const rule = normalize(args, before);
        if (preview) return { before, after: rule };
        db.prepare('UPDATE collaboration_rules SET current=0 WHERE scope=? AND id=? AND current=1').run(scope, key);
        db.prepare('INSERT INTO collaboration_rules VALUES (?,?,?,1,?)').run(scope, key, rule.revision, JSON.stringify(rule));
        return { scope, ...rule };
      }, !preview);
    },
    brief(args, task, { route, receipt, checkpoint }) {
      fields(args, Object.keys(briefingSchema.properties));
      if (args.expected_revision !== undefined && number(args.expected_revision, 'expected_revision', 1) !== task.revision) fail('conflict', 'Read the current task before requesting a briefing.');
      const event = selected(args.event, events, 'event');
      const signals = distinct(args.signals ?? [], null, 'signals', 0);
      const firstPass = selected(args.first_pass ?? 'pending', ['pending', 'shared'], 'first-pass status');
      if (args.seen_brief !== undefined && (typeof args.seen_brief !== 'string' || !/^[a-f0-9]{64}$/.test(args.seen_brief))) invalid('Supply a briefing ID from Memory.');
      let advice = taskNotice(task, route, receipt);
      if (!advice && event === 'recover' && checkpoint !== 'current') {
        advice = notice('inspect-recovery', 'Reconstruct the current state from the ledger and live evidence before continuing.', `The task checkpoint is ${checkpoint}.`);
      }
      if (!advice) {
        const matches = current().filter(rule => !rule.retired && rule.events.includes(event) && rule.signals.every(signal => signals.includes(signal)));
        const preserve = matches.filter(rule => rule.mode === 'preserve-first-pass');
        const usable = firstPass === 'pending' && preserve.length ? preserve : matches.filter(rule => rule.mode !== 'preserve-first-pass');
        const best = Math.max(-1, ...usable.map(rule => rule.priority));
        const leaders = usable.filter(rule => rule.priority === best);
        if (leaders.length > 1) {
          advice = notice('resolve-rules', 'Ask which working rule takes precedence.', 'Multiple confirmed rules match at the same priority.',
            { rules: leaders.map(({ id, revision }) => ({ id, revision })) });
        } else if (leaders.length) {
          const rule = leaders[0];
          advice = notice(rule.mode, rule.mode === 'preserve-first-pass' ? 'Ask for the user’s independent view before offering your conclusion.' : rule.intervention,
            rule.support, { rule, signals: rule.signals });
        }
      }
      const stage = task.stages[task.current];
      if (!advice && stage?.check && !receipt?.success) {
        advice = notice('required-check', 'Obtain the current verification receipt before advancing.', stage.acceptance, { stage: stage.id, check: stage.check });
      }
      if (!advice) advice = { quiet: 'No confirmed working rule or live check calls for an intervention.' };
      const base = { scope, id: task.id, revision: task.revision, status: task.status, current_stage: stage?.id ?? null };
      if (advice.quiet) return { ...base, action: 'quiet', reason: advice.quiet };
      const brief_id = hash({ ...base, store: storeId, advice });
      return { ...base, brief_id, ...(args.seen_brief === brief_id ? { action: 'quiet', reason: 'This recommendation is unchanged.' }
        : { action: 'recommend', advice, authority: 'Review the current request, exceptions, and permissions before acting.' }) };
    },
  };
}
