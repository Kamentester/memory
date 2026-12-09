import { enumSchema, fail, fields, id, idSchema, integerSchema as int, invalid, number, objectSchema as object, selected, text, transaction } from './contract.mjs';
import { briefingSchema } from './collaboration.mjs';

export const sessionProfileDDL = `CREATE TABLE session_profiles (
  scope TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(scope, revision)
) STRICT;`;
const modes = ['off', 'occasional', 'guided'];
const presets = ['direct', 'warm'];
const tips = {
  'define-ready': { teach: 'A checkable finish helps me know when to stop.', prompt: 'What would make this result ready to use?' },
  'save-method': { teach: 'A playbook saves a repeatable method and its checks.', prompt: 'Should we use this method again? If so, when should it apply?' },
  'choose-first-pass': { teach: 'Giving your view first can keep my answer from anchoring yours.', prompt: 'Would you like to give your view first, or hear my assessment now?' },
  'name-constraints': { teach: 'Naming what must stay the same helps me avoid unnecessary changes.', prompt: 'Is there anything about the current work I must preserve?' },
};
const observations = ['missing-acceptance', 'repeated-correction', 'independent-judgment', 'unclear-constraints'];
const tipIds = Object.keys(tips);
const sample = {
  direct: 'The draft is ready. Check the dates before you send it.',
  warm: 'The draft is ready for your review. I’d give the dates one last check before you send it.',
};
const preference = { heading: 'Show the selected settings before saving. Follow current instructions and approvals; a voice preference changes style only.' };
export const sessionProfileSchema = object({ action: enumSchema('setup', 'read', 'voice'), use: enumSchema('chat', 'draft'), revision: int(1) }, ['action']);
export const coachSchema = object({ ...briefingSchema.properties,
  observations: { type: 'array', maxItems: 4, uniqueItems: true, items: enumSchema(...observations) },
  seen_tip: idSchema,
}, ['id', 'event']);
const defaults = () => ({ revision: 0, onboarding: 'new', coaching: 'occasional', chat: null, draft: null, dismissed: [] });
function chat(value) {
  if (value === null) return null;
  fields(value, ['preset', 'style']);
  if (value.preset === undefined && value.style === undefined) invalid('Choose a chat preset or provide style preferences.');
  return { ...(value.preset === undefined ? {} : { preset: selected(value.preset, presets, 'chat preset') }),
    ...(value.style === undefined ? {} : { style: text(value.style, 'chat style', 600) }) };
}
function draft(value) {
  if (value === null) return null;
  fields(value, ['style', 'examples']);
  const examples = value.examples === undefined ? [] : value.examples;
  if (!Array.isArray(examples) || examples.length > 2) invalid('Supply no more than two approved draft excerpts.');
  return { style: text(value.style, 'draft style', 600), examples: examples.map(x => text(x, 'approved excerpt', 400)) };
}
export function sessionProfiles(db, scope, operator) {
  const latest = db.prepare('SELECT snapshot FROM session_profiles WHERE scope=? ORDER BY revision DESC LIMIT 1');
  const version = db.prepare('SELECT snapshot FROM session_profiles WHERE scope=? AND revision=?');
  function read(revision) {
    const row = revision === undefined ? latest.get(scope) : version.get(scope, number(revision, 'revision', 1));
    if (!row && revision !== undefined) fail('not_found', 'No profile at that revision in this scope.');
    return row ? JSON.parse(row.snapshot) : defaults();
  }
  return {
    get(args) {
      fields(args, Object.keys(sessionProfileSchema.properties));
      const action = selected(args.action, ['setup', 'read', 'voice'], 'profile action');
      if (action === 'setup') {
        fields(args, ['action']);
        const profile = read();
        if (profile.onboarding !== 'new') return { scope, action: 'quiet', revision: profile.revision };
        return { scope, action: 'offer_setup', revision: profile.revision,
          example: 'Tell me the result you want and what I must preserve. If you have a method, tell me which steps or checks to keep.',
          coaching_options: modes, coaching_default: 'occasional', samples: sample, ...preference };
      }
      if (action === 'read') { fields(args, ['action', 'revision']); return { scope, ...read(args.revision) }; }
      const use = selected(args.use, ['chat', 'draft'], 'voice use');
      const profile = read(args.revision);
      return { scope, revision: profile.revision, use, voice: profile[use],
        ...(use === 'chat' && profile.chat?.preset ? { example: sample[profile.chat.preset] } : {}),
        authority: 'Apply only to style for this use. Current instructions, evidence, and approvals govern the work.' };
    },
    set(args, preview = false) {
      if (!preview && !operator) fail('read_only', 'Change confirmed preferences through the operator CLI.');
      fields(args, ['expected_revision', 'confirmation', 'onboarding', 'coaching', 'chat', 'draft', 'dismiss', 'restore']);
      const confirmation = text(args.confirmation, 'operator confirmation', 600);
      return transaction(db, () => {
        const before = read();
        if (number(args.expected_revision, 'expected_revision', 0) !== before.revision) fail('conflict', 'Read the current profile before changing it.');
        const next = { ...before, revision: before.revision + 1, confirmation };
        if (args.onboarding !== undefined) next.onboarding = selected(args.onboarding, ['complete', 'skipped', 'new'], 'onboarding state');
        if (args.coaching !== undefined) next.coaching = selected(args.coaching, modes, 'coaching mode');
        if (args.chat !== undefined) next.chat = chat(args.chat);
        if (args.draft !== undefined) next.draft = draft(args.draft);
        if (args.dismiss !== undefined && args.restore !== undefined) invalid('Dismiss or restore one tip per update.');
        const dismissed = new Set(before.dismissed);
        if (args.dismiss !== undefined) dismissed.add(selected(args.dismiss, tipIds, 'tip'));
        if (args.restore !== undefined) dismissed.delete(selected(args.restore, tipIds, 'tip'));
        next.dismissed = [...dismissed].sort();
        if (['onboarding', 'coaching', 'chat', 'draft', 'dismiss', 'restore'].every(key => args[key] === undefined)) invalid('Supply a preference to change.');
        if (preview) return { before, after: next };
        db.prepare('INSERT INTO session_profiles VALUES (?,?,?)').run(scope, next.revision, JSON.stringify(next));
        return { scope, ...next };
      }, !preview);
    },
    coach(args, task, context) {
      const seenTip = args.seen_tip === undefined ? null : id(args.seen_tip);
      const seen = args.observations ?? [];
      if (!Array.isArray(seen) || seen.length > observations.length || new Set(seen).size !== seen.length) invalid('Supply distinct coaching observations.');
      for (const item of seen) selected(item, observations, 'coaching observation');
      const profile = read();
      const base = { scope, id: task.id, revision: task.revision, profile_revision: profile.revision };
      if (profile.coaching === 'off' || task.status !== 'open' || context.action !== 'quiet' || context.brief_id || context.playbook || seenTip) {
        return { ...base, action: 'quiet' };
      }
      const start = args.event === 'start';
      const candidates = [
        seen.includes('repeated-correction') && args.event === 'change' && 'save-method',
        seen.includes('independent-judgment') && args.first_pass !== 'shared' && args.event !== 'recover' && 'choose-first-pass',
        seen.includes('missing-acceptance') && start && task.stages.length === 0 && 'define-ready',
        profile.coaching === 'guided' && seen.includes('unclear-constraints') && start && 'name-constraints',
      ];
      const tip = candidates.find(key => key && !profile.dismissed.includes(key));
      return tip ? { ...base, action: 'coach', tip: { id: tip, ...tips[tip] } } : { ...base, action: 'quiet' };
    },
  };
}
