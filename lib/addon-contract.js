// What goes between an add-on's page and the session: the `contract` of its addon.json, checked with JSON Schema.

const { httpError } = require('./http-error');

const CONTRACT_VERSION = 1;
const MAX_CONTRACT = 8 * 1024;
const MAX_NAMED = 20;
const MAX_DESCRIPTION = 200;
const MAX_ERRORS = 20;
const NAME = /^(?!__proto__$)[A-Za-z0-9._-]{1,64}$/;
// No host, and none of what `new URL()` reads as one, such as `//` or a backslash.
const LOCAL_PATH = /^(?!\/\/)\/[A-Za-z0-9._~/-]{0,199}$/;
const NOT_A_SCHEMA = 'must be a JSON Schema object';
const NAME_RULE = 'must be 1 to 64 letters, digits, ".", "_" or "-"';

// Contracts are checked on the board's main thread, where a slow regular expression would stop every session.
const REFUSED_KEYWORDS = ['pattern', 'patternProperties', 'format'];
const SCHEMA_MAPS = ['properties', 'definitions', '$defs', 'dependencies'];
const DATA_KEYWORDS = ['enum', 'const', 'default', 'examples'];

const EXAMPLE_DEPTH = 6;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const jsonSize = (v) => Buffer.byteLength(JSON.stringify(v));

const unknownFields = (obj, known, at) =>
  Object.keys(obj)
    .filter((k) => !known.includes(k))
    .map((k) => ({ at: at ? `${at}.${k}` : k, message: 'is not a known field' }));

function refusedKeyword(schema, at) {
  if (!schema || typeof schema !== 'object') return null;
  if (Array.isArray(schema)) return firstOf(schema.entries(), at);
  for (const k of REFUSED_KEYWORDS) if (k in schema) return { at: `${at}.${k}`, message: 'is not allowed in a contract' };
  if ('$ref' in schema && !String(schema.$ref).startsWith('#')) return { at: `${at}.$ref`, message: 'must start with #' };
  for (const [k, v] of Object.entries(schema)) {
    if (DATA_KEYWORDS.includes(k)) continue;
    const found = SCHEMA_MAPS.includes(k) && isObject(v) ? firstOf(Object.entries(v), `${at}.${k}`) : refusedKeyword(v, `${at}.${k}`);
    if (found) return found;
  }
  return null;
}

function firstOf(entries, at) {
  for (const [k, v] of entries) {
    const found = refusedKeyword(v, `${at}.${k}`);
    if (found) return found;
  }
  return null;
}

function contractError(raw) {
  if (!isObject(raw)) return { at: '', message: 'must be an object' };
  if (raw.version !== CONTRACT_VERSION) return { at: 'version', message: `must be ${CONTRACT_VERSION}` };
  if (jsonSize(raw) > MAX_CONTRACT) return { at: '', message: `holds at most ${MAX_CONTRACT} bytes as JSON` };
  const [unknown] = unknownFields(raw, ['version', 'data', 'inputs', 'actions', 'unsettled'], '');
  if (unknown) return unknown;
  if (raw.unsettled !== undefined && !(typeof raw.unsettled === 'string' && LOCAL_PATH.test(raw.unsettled))) {
    return { at: 'unsettled', message: 'must be a path on the add-on\'s own server, such as /unsettled' };
  }
  const fault = namedError(raw, 'actions', ['description', 'schema']);
  if (fault || raw.inputs === undefined) return fault;
  return namedError(raw, 'inputs', ['description', 'actions', 'schema'], ({ actions, schema }, at) => {
    if (!Array.isArray(actions) || !actions.length) return { at: `${at}.actions`, message: 'must be a list of at least 1 action' };
    const wrong = actions.findIndex((name) => typeof name !== 'string' || !Object.hasOwn(raw.actions, name));
    if (wrong >= 0) return { at: `${at}.actions.${wrong}`, message: `must be one of ${Object.keys(raw.actions).join(', ')}` };
    return isObject(schema) ? null : { at: `${at}.schema`, message: NOT_A_SCHEMA };
  });
}

// The first fault in `raw[field]`, a map of name to `{description, ...}`.
function namedError(raw, field, known, check = () => null) {
  const entries = isObject(raw[field]) ? Object.entries(raw[field]) : [];
  if (!entries.length || entries.length > MAX_NAMED) return { at: field, message: `must hold 1 to ${MAX_NAMED} ${field}` };
  for (const [name, entry] of entries) {
    const at = `${field}.${name}`;
    if (!NAME.test(name)) return { at, message: NAME_RULE };
    if (!isObject(entry)) return { at, message: 'must be an object' };
    const [extra] = unknownFields(entry, known, at);
    if (extra) return extra;
    const { description } = entry;
    if (typeof description !== 'string' || !description.trim() || description.length > MAX_DESCRIPTION) {
      return { at: `${at}.description`, message: `must be a text of at most ${MAX_DESCRIPTION} characters` };
    }
    const fault = check(entry, at);
    if (fault) return fault;
  }
  return null;
}

function newAjv() {
  const Ajv = require('ajv');
  // One per contract, so an `$id` in one add-on's schema cannot reach another's.
  return new Ajv({ strict: true, strictRequired: false, allowUnionTypes: true, allErrors: true });
}

function errorText({ message, keyword, params }) {
  if (keyword === 'additionalProperties') return `${message}: ${params.additionalProperty}`;
  if (keyword === 'enum') return `${message}: ${params.allowedValues.map((v) => JSON.stringify(v)).join(', ')}`;
  return message;
}

const pathOf = (pointer) => pointer.replaceAll('/', '.').replaceAll('~1', '/').replaceAll('~0', '~');

/**
 * Checks and compiles a contract; throws `bad_contract` with the path of the first fault.
 * @returns {{raw: object, actions: string[], inputs: string[], data: Check|null, unsettled: string|null,
 *   action: (name: string) => {description: string, answersRequest: boolean, check: Check|null}|null,
 *   input: (name: string) => {actions: string[], check: Check}|null}}
 *   `answersRequest` is true for an action that an input lists.
 *   A Check takes a value and its path and returns `{at, message}` errors; null means the contract allows no value there.
 */
function compileContract(raw) {
  const refuse = ({ at, message }) => httpError(400, `contract${at ? `.${at}` : ''}: ${message}`, 'bad_contract');
  const error = contractError(raw);
  if (error) throw refuse(error);
  const ajv = newAjv();
  const compile = (schema, at) => {
    if (schema === undefined) return null;
    if (!isObject(schema)) throw refuse({ at, message: NOT_A_SCHEMA });
    const refused = refusedKeyword(schema, at);
    if (refused) throw refuse(refused);
    let validate;
    try {
      validate = ajv.compile(schema);
    } catch (e) {
      throw refuse({ at, message: e.message });
    }
    return (value, where) =>
      validate(value) ? [] : validate.errors.slice(0, MAX_ERRORS).map((e) => ({ at: `${where}${pathOf(e.instancePath)}`, message: errorText(e) }));
  };
  const named = (field, make) => new Map(Object.entries(raw[field] ?? {}).map(([name, entry]) => [name, make(entry, compile(entry.schema, `${field}.${name}.schema`), name)]));
  const inputs = named('inputs', ({ actions }, check) => ({ actions, check }));
  const answers = new Set([...inputs.values()].flatMap((i) => i.actions));
  const actions = named('actions', ({ description }, check, name) => ({ description, check, answersRequest: answers.has(name) }));
  return {
    raw,
    actions: [...actions.keys()],
    inputs: [...inputs.keys()],
    data: compile(raw.data, 'data'),
    unsettled: raw.unsettled ?? null,
    action: (name) => actions.get(name) ?? null,
    input: (name) => inputs.get(name) ?? null,
  };
}

// A value in the shape of the schema, with only its required fields. It can miss a rule such as `minimum`.
function exampleOf(schema, root = schema, depth = 0) {
  if (!isObject(schema) || depth > EXAMPLE_DEPTH) return null;
  const next = (s) => exampleOf(s, root, depth + 1);
  if (schema.$ref) return next(schema.$ref.slice(1).split('/').filter(Boolean).reduce((at, k) => at?.[k], root));
  if ('const' in schema) return schema.const;
  if (schema.examples?.length || schema.enum) return (schema.examples ?? schema.enum)[0];
  const [any] = schema.anyOf ?? schema.oneOf ?? schema.allOf ?? [];
  if (any && !schema.type) return next(any);
  const type = [schema.type].flat()[0] ?? 'object';
  if (type === 'object') return Object.fromEntries((schema.required ?? []).map((k) => [k, next(schema.properties?.[k] ?? { type: 'string' })]));
  if (type === 'array') return isObject(schema.items) ? [next(schema.items)] : [];
  return { string: '...', number: 0, integer: 0, boolean: true }[type] ?? null;
}

/** A contract as text for the agent: what it sends, what comes back, and a file for `addon send` with every input. */
function describeContract({ data, inputs = {}, actions }) {
  const schemaLine = (schema) => (schema ? `\n  ${JSON.stringify(schema)}` : '');
  const example = {
    ...(data && { data: exampleOf(data) }),
    ...(Object.keys(inputs).length > 0 && { requests: Object.fromEntries(Object.entries(inputs).map(([input, { schema }], i) => [`r${i + 1}`, { input, data: exampleOf(schema) }])) }),
  };
  return [
    ...(data ? [`Data, shown all the time:${schemaLine(data)}`] : []),
    ...Object.entries(inputs).map(([name, i]) => `Input ${name}: ${i.description}\n  The user answers with: ${i.actions.join(', ')}${schemaLine(i.schema)}`),
    ...Object.entries(actions).map(([name, a]) => `Action ${name}: ${a.description}${schemaLine(a.schema)}`),
    ...(Object.keys(example).length ? [`Example file for \`addon send\` (put your own values in):\n${JSON.stringify(example, null, 2)}`] : []),
  ].join('\n');
}

/**
 * The compiled contracts of a store's entries, each compiled on its first use and gone with the entry's object.
 * @param {(message: string) => void} log told of a contract in the file that is not valid
 */
function createContractCache(log) {
  const compiled = new WeakMap();
  // Null for an entry with no contract, or with one that this board cannot use: its page works without the relay.
  return ({ id, contract }) => {
    if (!isObject(contract)) return null;
    if (!compiled.has(contract)) {
      let result = null;
      try {
        result = compileContract(contract);
      } catch (e) {
        log(`[addons] ${id}: relay off, ${e.message}`);
      }
      compiled.set(contract, result);
    }
    return compiled.get(contract);
  };
}

module.exports = { compileContract, describeContract, createContractCache, unknownFields, isObject, jsonSize, NAME, NAME_RULE };
