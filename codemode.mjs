import { enumSchema, fail, fields, id, idSchema, integerSchema, invalid, objectSchema, selected } from './contract.mjs';

const limits = { steps: 24, calls: 16, map_items: 20, output_bytes: 16 * 1024, read_bytes: 256 * 1024 };
const version = 1;
const pure = new Map([
  ...['memory_status', 'memory_search', 'memory_open', 'memory_related', 'memory_edge_open',
    'work_recover', 'working_rule'].map(name => [name, {}]),
  ['work_evidence', { schema: objectSchema({ id: idSchema }, ['id']),
    check: args => fields(args, ['id']) }],
  ['work_workflow', { schema: objectSchema({ action: enumSchema('context'), id: idSchema }, ['action', 'id']),
    check: args => { fields(args, ['action', 'id']); selected(args.action, ['context'], 'Codemode workflow action'); } }],
]);
const scriptSchema = objectSchema({ steps: { type: 'array', maxItems: limits.steps, items: { type: 'object' } }, return: {} }, ['steps', 'return']);
export const codemodeSchema = objectSchema({ action: enumSchema('list', 'run'), version: { ...integerSchema(1, 1), const: version },
  inputs: { type: 'object', maxProperties: 16 }, script: scriptSchema }, ['action']);
const owns = (obj, key) => Object.hasOwn(obj, key);
const reserved = new Set(['__proto__', 'constructor', 'prototype']);
const exhaust = label => fail('codemode_limit', `Codemode exceeded its ${label} limit. Use fewer steps or return smaller values.`);
const scalar = value => value === null || ['string', 'number', 'boolean'].includes(typeof value);

// Count before serializing or copying a projected result. Shared references can otherwise amplify data.
function byteSize(value, limit) {
  let bytes = 0;
  function add(n) { if ((bytes += n) > limit) exhaust('byte'); }
  function visit(item, depth) {
    if (depth > 32) exhaust('value depth');
    if (scalar(item)) { add(Buffer.byteLength(JSON.stringify(item))); return; }
    if (!item || typeof item !== 'object') invalid('Codemode values must be JSON.');
    add(2);
    let first = true;
    for (const key of Object.keys(item)) {
      if (!Array.isArray(item) && item[key] === undefined) continue;
      if (!first) add(1);
      first = false;
      if (!Array.isArray(item)) add(Buffer.byteLength(JSON.stringify(key)) + 1);
      visit(item[key], depth + 1);
    }
  }
  visit(value, 0);
  return bytes;
}

function compile(input, tools) {
  let nodes = 0, steps = 0;
  function tick(depth) { if (++nodes > 512 || depth > 14) exhaust('script complexity'); }
  function binding(name, names) {
    const key = id(name);
    if (reserved.has(key) || names.has(key)) invalid('Use a new Codemode binding name.');
    return key;
  }
  function path(value, names) {
    if (!Array.isArray(value) || !value.length || value.length > 10 || !names.has(value[0]) ||
        value.slice(1).some(key => !((typeof key === 'string' && key.length <= 128 && !reserved.has(key)) ||
          (Number.isSafeInteger(key) && key >= 0 && key <= 10000)))) invalid('Use a reference to an earlier binding with a valid property path.');
    return env => {
      let item = env.get(value[0]);
      for (const key of value.slice(1)) {
        if (!item || typeof item !== 'object' || (Array.isArray(item) && !Number.isSafeInteger(key)) || !owns(item, key)) return undefined;
        item = item[key];
      }
      return item;
    };
  }
  function expr(value, names, depth) {
    tick(depth);
    if (scalar(value)) return () => value;
    if (Array.isArray(value)) {
      const items = value.map(item => expr(item, names, depth + 1));
      return (env, run) => items.map(item => { run.tick(); return item(env, run); });
    }
    if (!value || typeof value !== 'object') invalid('Use a JSON value in a Codemode expression.');
    const entries = Object.entries(value);
    if (entries.some(([key]) => key.startsWith('$'))) {
      if (entries.length !== 1) invalid('Use exactly one expression operator per object.');
      const [[op, input]] = entries;
      if (op === '$ref' || op === '$exists') {
        const get = path(input, names);
        return env => {
          const item = get(env);
          if (op === '$exists') return item !== undefined;
          if (item === undefined) fail('codemode_missing', 'A referenced result field is missing. Use $exists before reading an optional field.');
          return item;
        };
      }
      if (op === '$eq') {
        if (!Array.isArray(input) || input.length !== 2) invalid('Use two scalar expressions in $eq.');
        const [left, right] = input.map(item => expr(item, names, depth + 1));
        return (env, run) => {
          run.tick();
          const l = left(env, run), r = right(env, run);
          if (!scalar(l) || !scalar(r)) invalid('$eq compares JSON scalars.');
          return l === r;
        };
      }
      if (op === '$map') {
        fields(input, ['over', 'as', 'value']);
        const key = binding(input.as, names);
        const over = expr(input.over, names, depth + 1);
        const item = expr(input.value, new Set([...names, key]), depth + 1);
        return (env, run) => {
          const rows = over(env, run);
          if (!Array.isArray(rows)) invalid('$map requires an array.');
          if (rows.length > limits.map_items) exhaust('map items');
          const mapped = [];
          for (const row of rows) {
            run.tick();
            mapped.push(item(new Map([...env, [key, row]]), run));
          }
          return mapped;
        };
      }
      invalid('Unknown Codemode expression operator.');
    }
    if (entries.some(([key]) => reserved.has(key))) invalid('Reserved keys are unavailable in Codemode expressions.');
    const result = entries.map(([key, val]) => [key, expr(val, names, depth + 1)]);
    return (env, run) => Object.fromEntries(result.map(([key, fn]) => { run.tick(); return [key, fn(env, run)]; }));
  }
  function block(value, inherited, depth) {
    tick(depth);
    fields(value, ['steps', 'return']);
    if (!Array.isArray(value.steps) || !owns(value, 'return')) invalid('Each Codemode block needs steps and a return value.');
    const names = new Set(inherited);
    const instructions = value.steps.map(step => {
      tick(depth);
      if (++steps > limits.steps) exhaust('step');
      fields(step, ['as', 'call', 'args', 'if', 'then', 'else']);
      const key = binding(step.as, names);
      let invoke;
      if (owns(step, 'call')) {
        fields(step, ['as', 'call', 'args']);
        const tool = tools.get(step.call);
        if (!tool) fail('codemode_tool', 'Choose a tool from the Codemode allowlist.');
        const args = expr(owns(step, 'args') ? step.args : {}, names, depth + 1);
        invoke = (env, run) => run.call(tool, args(env, run));
      } else {
        fields(step, ['as', 'if', 'then', 'else']);
        const test = expr(step.if, names, depth + 1);
        const onTrue = block(step.then, names, depth + 1), onFalse = block(step.else, names, depth + 1);
        invoke = (env, run) => {
          const condition = test(env, run);
          if (typeof condition !== 'boolean') invalid('An if step requires a boolean expression.');
          return (condition ? onTrue : onFalse)(new Map(env), run);
        };
      }
      names.add(key);
      return (env, run) => { run.tick(); env.set(key, invoke(env, run)); };
    });
    const result = expr(value.return, names, depth + 1);
    return (env, run) => { for (const instruction of instructions) instruction(env, run); return result(env, run); };
  }
  return block(input, new Set(['input']), 0);
}

export function memoryCodemode(definitions, snapshot) {
  const tools = new Map();
  for (const [name, description, schema, fn, mutation] of definitions) {
    const restriction = pure.get(name);
    if (!restriction || mutation) continue;
    tools.set(name, { description, inputSchema: restriction.schema ?? schema, check: restriction.check, fn });
  }
  return args => {
    fields(args, Object.keys(codemodeSchema.properties));
    const action = selected(args.action, ['list', 'run'], 'Codemode action');
    if (action === 'list') {
      fields(args, ['action']);
      return { version, limits, tools: [...tools].map(([name, { description, inputSchema }]) => ({ name, description, inputSchema })) };
    }
    if (args.version !== version) invalid('Specify the supported Codemode recipe version.');
    const input = args.inputs === undefined ? {} : args.inputs;
    if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Supply a JSON object for Codemode inputs.');
    const keys = Object.keys(input);
    if (keys.length > 16 || keys.some(key => reserved.has(key))) invalid('Supply up to sixteen safe input keys.');
    byteSize(input, limits.output_bytes);
    const program = compile(args.script, tools);
    let calls = 0, readBytes = 0, operations = 0;
    const run = {
      tick() { if (++operations > 4096) exhaust('evaluation'); },
      call(tool, params) {
        if (++calls > limits.calls) exhaust('tool call');
        fields(params, Object.keys(tool.inputSchema.properties));
        byteSize(params, limits.output_bytes);
        tool.check?.(params);
        const result = tool.fn(params);
        readBytes += byteSize(result, limits.read_bytes - readBytes);
        return result;
      },
    };
    return snapshot(() => {
      const value = program(new Map([['input', input]]), run);
      byteSize(value, limits.output_bytes);
      return { version, calls, value };
    });
  };
}
