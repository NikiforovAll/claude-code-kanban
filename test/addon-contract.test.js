const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { compileContract, createContractCache, describeContract } = require('../lib/addon-contract');

const base = () => ({
  version: 1,
  data: { type: 'object', required: ['title'] },
  inputs: {
    finding: { description: 'A finding', actions: ['answer'], schema: { type: 'object', required: ['title'] } },
    question: { description: 'A question', actions: ['answer', 'reply'], schema: { type: 'object', required: ['text'] } },
  },
  actions: {
    answer: { description: 'The answer', schema: { type: 'object', required: ['choice'], additionalProperties: false, properties: { choice: { enum: ['fix', 'skip'] } } } },
    reply: { description: 'The reply', schema: { type: 'object' } },
    close: { description: 'Done' },
  },
});
const refused = (change, at) => {
  const c = base();
  change(c);
  assert.throws(() => compileContract(c), (e) => e.status === 400 && e.code === 'bad_contract' && at.test(e.message));
};

describe('an add-on contract', () => {
  it('compiles, and gives the path and the reason of each fault in a value', () => {
    const c = compileContract(base());
    assert.deepEqual(c.actions, ['answer', 'reply', 'close']);
    assert.deepEqual(c.data({ title: 'x' }, 'data'), []);
    assert.deepEqual(c.input('finding').check({}, 'requests.f1.data'), [{ at: 'requests.f1.data', message: "must have required property 'title'" }]);
    assert.deepEqual(c.action('answer').check({ choice: 'no', more: 1 }, 'items.0.data'), [
      { at: 'items.0.data', message: 'must NOT have additional properties: more' },
      { at: 'items.0.data.choice', message: 'must be equal to one of the allowed values: "fix", "skip"' },
    ]);
    assert.equal(c.action('close').check, null);
    assert.equal(c.action('constructor'), null);
    assert.equal(c.input('constructor'), null);
    assert.deepEqual(['answer', 'reply', 'close'].map((a) => c.action(a).answersRequest), [true, true, false]);
  });

  it('is refused with the path of the fault', () => {
    refused((c) => { c.version = 2; }, /^contract\.version: must be 1/);
    refused((c) => { c.dat = {}; }, /^contract\.dat: is not a known field/);
    refused((c) => { c.actions = {}; }, /^contract\.actions: must hold 1 to 20/);
    refused((c) => { c.actions = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`a${i}`, { description: 'x' }])); }, /1 to 20/);
    refused((c) => { c.actions['a b'] = { description: 'x' }; }, /^contract\.actions\.a b: must be 1 to 64/);
    refused((c) => { c.actions = JSON.parse('{"__proto__":{"description":"x"}}'); }, /__proto__/);
    refused((c) => { delete c.actions.close.description; }, /^contract\.actions\.close\.description/);
    refused((c) => { c.actions.close.description = 'x'.repeat(201); }, /at most 200/);
    refused((c) => { c.actions.close.shema = {}; }, /^contract\.actions\.close\.shema/);
    refused((c) => { c.inputs = {}; }, /^contract\.inputs: must hold 1 to 20 inputs/);
    refused((c) => { delete c.inputs.finding.description; }, /^contract\.inputs\.finding\.description/);
    refused((c) => { delete c.inputs.finding.schema; }, /^contract\.inputs\.finding\.schema: must be a JSON Schema object/);
    refused((c) => { c.inputs.finding.schema.format = 'x'; }, /^contract\.inputs\.finding\.schema\.format/);
    refused((c) => { c.inputs.finding.actions = []; }, /^contract\.inputs\.finding\.actions: must be a list/);
    refused((c) => { c.inputs.question.actions[1] = 'nope'; }, /^contract\.inputs\.question\.actions\.1: must be one of answer, reply, close/);
    refused((c) => { c.data.description = 'x'.repeat(8192); }, /at most 8192 bytes/);
    refused((c) => { c.data.typo = 1; }, /^contract\.data: .*unknown keyword: "typo"/);
    refused((c) => { c.data.type = 'objct'; }, /^contract\.data: schema is invalid/);
    refused((c) => { c.data = true; }, /^contract\.data: must be a JSON Schema object/);
    for (const c of [null, [], 'x']) assert.throws(() => compileContract(c), /contract: must be an object/);
  });

  it('refuses a slow or remote keyword at any depth, and not a property or a value with that name', () => {
    const at = (schema) => (c) => { c.data = schema; };
    refused(at({ type: 'object', properties: { a: { type: 'string', pattern: '(a+)+$' } } }), /^contract\.data\.properties\.a\.pattern: is not allowed/);
    refused(at({ type: 'array', items: { anyOf: [{ type: 'object', patternProperties: {} }] } }), /items\.anyOf\.0\.patternProperties/);
    refused(at({ type: 'string', format: 'email' }), /data\.format/);
    refused(at({ $ref: 'http://json-schema.org/draft-07/schema#' }), /data\.\$ref: must start with #/);
    const c = base();
    c.data = { type: 'object', definitions: { t: { type: 'string' } }, properties: { pattern: { $ref: '#/definitions/t' }, format: { enum: [{ pattern: 'x' }] } } };
    assert.deepEqual(compileContract(c).data({ pattern: 1 }, 'data'), [{ at: 'data.pattern', message: 'must be string' }]);
  });

  it('can name a path on the server of the add-on for the number of unsettled items, and nothing that leaves it', () => {
    assert.equal(compileContract(base()).unsettled, null);
    assert.equal(compileContract({ ...base(), unsettled: '/api/unsettled' }).unsettled, '/api/unsettled');
    for (const bad of ['unsettled', '//example.com/x', '/\\example.com', 'http://example.com/', '/a?b=1', '/{cwd}', '', 5, null, `/${'x'.repeat(200)}`]) {
      refused((c) => { c.unsettled = bad; }, /^contract\.unsettled: must be a path/);
    }
  });

  it('takes no requests without inputs', () => {
    const { inputs, ...rest } = base();
    const c = compileContract(rest);
    assert.deepEqual([c.inputs, c.input('finding'), c.action('answer').answersRequest], [[], null, false]);
    assert.doesNotMatch(describeContract(rest), /Input|requests/);
  });

  it('is described with an example file that has every input and fits the schemas', () => {
    const raw = base();
    raw.inputs.finding.schema = {
      type: 'object',
      required: ['title', 'level', 'lines', 'ok', 'at'],
      definitions: { at: { type: 'object', required: ['file'], properties: { file: { type: 'string' } } } },
      properties: { title: { type: 'string' }, level: { enum: ['high', 'low'] }, lines: { type: 'array', items: { type: 'integer' } }, ok: { type: 'boolean' }, at: { $ref: '#/definitions/at' }, more: {} },
    };
    const text = describeContract(raw);
    assert.match(text, /Input question: A question\n {2}The user answers with: answer, reply\n {2}\{"type"/);
    assert.match(text, /Action close: Done\n/);
    const example = JSON.parse(text.slice(text.indexOf('\n{\n')));
    assert.deepEqual(example.requests.r1, { input: 'finding', data: { title: '...', level: 'high', lines: [0], ok: true, at: { file: '...' } } });
    const c = compileContract(raw);
    assert.deepEqual(c.data(example.data, ''), []);
    for (const { input, data } of Object.values(example.requests)) assert.deepEqual(c.input(input).check(data, ''), []);
  });

  it('gives an end to the example of a schema that refers to itself', () => {
    const raw = base();
    raw.data = { type: 'object', required: ['next'], properties: { next: { $ref: '#' } } };
    assert.match(describeContract(raw), /null/);
  });

  it('from the file is compiled once, and a bad one is off with one log line', () => {
    const log = [];
    const contractOf = createContractCache((m) => log.push(m));
    const good = { id: 'a1', contract: base() };
    const bad = { id: 'a2', contract: { version: 9 } };
    assert.ok(contractOf(good));
    assert.equal(contractOf(good), contractOf({ ...good }));
    assert.deepEqual([contractOf(bad), contractOf(bad), contractOf({ id: 'a3' }), contractOf({ id: 'a4', contract: 5 })], [null, null, null, null]);
    assert.deepEqual(log, ['[addons] a2: relay off, contract.version: must be 1']);
  });
});
