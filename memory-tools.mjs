import { enumSchema, fail, fields, hash, id, idSchema, integerSchema, invalid, number, objectSchema, selected, stringSchema } from './contract.mjs';
import { audiences, nodeFields, nodeStatuses } from './graph.mjs';

const actions = ['write', 'patch', 'delete', 'promote'];
const revision = { id: idSchema, expected_revision: integerSchema(1) };
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const content = { ...nodeFields };
for (const field of ['space', 'authority', 'applicability', 'attribution']) content[field] = nullable(content[field]);
const write = objectSchema({ action: enumSchema('write'), id: idSchema, content: objectSchema({ ...content, audience: enumSchema(...audiences) },
  ['title', 'body', 'source']) }, ['action', 'id', 'content']);
const patch = objectSchema({ action: enumSchema('patch'), ...revision, changes: { ...objectSchema(content), minProperties: 1 } },
  ['action', 'id', 'expected_revision', 'changes']);
const remove = objectSchema({ action: enumSchema('delete'), ...revision }, ['action', 'id', 'expected_revision']);
const promote = objectSchema({ action: enumSchema('promote'), ...revision, status: enumSchema(...nodeStatuses), reason: stringSchema(1000) },
  ['action', 'id', 'expected_revision', 'status', 'reason']);
export const memoryToolsSchema = { type: 'object', anyOf: [
  { ...write, description: 'Propose a new durable node with a source reference, not a working note or task.' },
  { ...patch, description: 'Propose changing only the supplied content fields on the current node revision.' },
  { ...remove, description: 'Propose logical retirement. Historical revisions remain available to authorized readers.' },
  { ...promote, description: 'Propose a status change with a reason. Does not edit text, change audience, or adopt guidance.' },
] };
const byAction = { write, patch, delete: remove, promote };

export function nodeTools({ graph, review, readSnapshot }) {
  const prepare = payload => review.prepare({ operation: 'node', payload });
  return args => {
    fields(args, ['action', 'id', 'expected_revision', 'content', 'changes', 'status', 'reason']);
    const action = selected(args.action, actions, 'memory action');
    fields(args, Object.keys(byAction[action].properties));
    const key = id(args.id);
    if (action === 'write') {
      fields(args.content, Object.keys(write.properties.content.properties));
      return prepare({ ...args.content, action: 'put', id: key, expected_revision: 0 });
    }
    const expected_revision = number(args.expected_revision, 'expected_revision', 1);
    if (action === 'delete') return prepare({ action: 'retire', id: key, expected_revision });
    if (action === 'promote') return prepare({ action: 'promote', id: key, expected_revision, status: args.status, status_reason: args.reason });
    fields(args.changes, Object.keys(content));
    if (!Object.keys(args.changes).length) invalid('Supply at least one content field to patch.');
    return readSnapshot(() => {
      const before = graph.open({ id: key });
      if (before.revision !== expected_revision) fail('conflict', 'Open the current node revision before preparing a patch.');
      const current = Object.fromEntries(Object.keys(content).map(field => [field, before[field]]));
      const merged = { ...current, ...args.changes };
      if (hash(current) === hash(merged)) invalid('The patch must change at least one content field.');
      return prepare({ ...merged, action: 'put', id: key, expected_revision });
    });
  };
}
