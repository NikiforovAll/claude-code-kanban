const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createSettingValues, checkedValues } = require('../lib/addon-settings');
const { settingsError, settingValueError } = require('../lib/settings-schema');
const { DAY_MS } = require('../lib/retention');

const PROJECT = path.resolve('app');
const IN = { sid: 's1', folder: PROJECT };
const code = (c) => (e) => e.code === c;
const text = (key, more) => ({ key, type: 'text', label: key, ...more });
const SETTINGS = [text('root'), { key: 'wide', type: 'boolean', label: 'Wide', default: false, scopes: ['session', 'project'] }];

function setup() {
  const disk = { json: null };
  const clock = { t: DAY_MS };
  const open = () => createSettingValues({ load: () => JSON.parse(disk.json), save: (data) => { disk.json = JSON.stringify(data); }, now: () => clock.t });
  const store = open();
  const set = (scope, raw, by = 'user', force = false) => store.set(scope, 'notes', checkedValues(SETTINGS, raw, scope), { by, force });
  const root = (where = IN, from = store) => {
    const { root } = from.resolve(SETTINGS, 'notes', where);
    return [root.value, root.from, root.by];
  };
  return { disk, clock, open, store, set, root };
}

describe('add-on setting values', () => {
  it('looks in the session, its project, every session, then the default', () => {
    const { set, root, store } = setup();
    assert.deepEqual(root(), ['', null, undefined]);
    set('global', { root: 'g' });
    set({ project: PROJECT }, { root: 'p' });
    set('s1', { root: 's' });
    assert.deepEqual([root()[0], root({ sid: 's2', folder: PROJECT })[0], root({ sid: 's3', folder: null })[0]], ['s', 'p', 'g']);
    set('s1', { root: '' });
    set({ project: PROJECT }, { root: null });
    assert.deepEqual(root(), ['g', 'global', 'user']);
    assert.deepEqual(store.resolve(SETTINGS, 'other', IN).root.from, null);
    assert.deepEqual(store.resolve(SETTINGS, 'notes', IN).wide, { value: false, from: 'default' });
  });

  it('keeps the values on disk, and says when there is something to save', () => {
    const { set, root, store, open } = setup();
    set('s1', { root: 'a' }, 'agent');
    assert.deepEqual([store.write(), store.write()], [true, false]);
    const again = open();
    assert.equal(again.reload(), true);
    assert.deepEqual(root(IN, again), ['a', 'session', 'agent']);
  });

  it('keeps what the user set when the agent sets another value at the same scope', () => {
    const { set, root } = setup();
    set('s1', { root: 'mine' });
    assert.throws(() => set('s1', { root: 'other' }, 'agent'), (e) => e.code === 'user_value' && e.status === 409 && e.message.includes('"mine"') && e.message.includes('--force'));
    assert.throws(() => set('s1', { root: '' }, 'agent'), code('user_value'));
    set('s1', { root: 'mine' }, 'agent');
    assert.deepEqual(root(), ['mine', 'session', 'user']);
    set({ project: PROJECT }, { root: 'agent' }, 'agent');
    set('s1', { root: 'asked' }, 'agent', true);
    assert.deepEqual(root(), ['asked', 'session', 'user']);
  });

  it('changes nothing when one of the values is refused', () => {
    const { set, root, store } = setup();
    set('s1', { root: 'mine' });
    assert.throws(() => set('s1', { wide: 'true', root: 'x' }, 'agent'), code('user_value'));
    assert.equal(store.resolve(SETTINGS, 'notes', IN).wide.from, 'default');
    assert.equal(root()[0], 'mine');
  });

  it('refuses an unknown setting, a scope that the setting does not take, and a bad value', () => {
    assert.throws(() => checkedValues(SETTINGS, { nope: 'x' }, 's1'), (e) => e.code === 'unknown_setting' && /The add-on has: root, wide/.test(e.message));
    assert.throws(() => checkedValues(SETTINGS, { wide: 'true' }, 'global'), code('bad_scope'));
    assert.throws(() => checkedValues(SETTINGS, { wide: 'yes' }, 's1'), code('bad_setting'));
    assert.throws(() => checkedValues(SETTINGS, { root: 'a\nb' }, 's1'), code('bad_setting'));
    assert.throws(() => checkedValues(SETTINGS, 'root=x', 's1'), code('bad_setting'));
    assert.deepEqual(checkedValues(SETTINGS, { wide: 'true', root: '' }, 's1'), { wide: true, root: null });
  });

  it('skips a saved value that the setting no longer allows', () => {
    const { set, store } = setup();
    set('s1', { root: 'some text' });
    set('global', { root: PROJECT });
    const now = [{ ...text('root'), type: 'folder' }];
    assert.deepEqual(store.resolve(now, 'notes', IN).root, { value: PROJECT, by: 'user', from: 'global' });
    assert.equal(store.resolve([text('root', { scopes: ['project'] })], 'notes', IN).root.from, null);
  });

  it('lists the saved value of each scope, with the reason when it is not usable', () => {
    const { store, set } = setup();
    set('global', { root: 'g' });
    set('s1', { root: 's', wide: true }, 'agent');
    const mine = { value: 's', by: 'agent' };
    assert.deepEqual(store.layers(SETTINGS, 'notes', IN), { root: { session: mine, global: { value: 'g', by: 'user' } }, wide: { session: { value: true, by: 'agent' } } });
    const now = [{ ...text('root'), type: 'folder' }, SETTINGS[1]];
    assert.match(store.layers(now, 'notes', IN).root.session.error, /full path/);
    assert.deepEqual(store.layers(SETTINGS, 'other', { sid: null, folder: null }), { root: {}, wide: {} });
  });

  it('drops the values of a session that is gone or old, and keeps the wider ones', () => {
    const { set, root, store, clock } = setup();
    for (const sid of ['s1', 's2', 's3']) set(sid, { root: sid });
    set('global', { root: 'g' });
    set({ project: PROJECT }, { root: 'p' });
    clock.t += 40 * DAY_MS;
    assert.equal(store.prune({ known: new Set(['s1', 's2']), maxAgeMs: 30 * DAY_MS, keeps: (sid) => sid === 's1' }), 2);
    assert.deepEqual(['s1', 's2', 's3'].map((sid) => root({ sid, folder: null })[0]), ['s1', 'g', 'g']);
    assert.equal(root({ sid: null, folder: PROJECT })[0], 'p');
  });
});

describe('the settings of an add-on manifest', () => {
  const error = (setting, o = { addon: true }) => settingsError([{ key: 'root', type: 'folder', label: 'Folder', ...setting }], o);

  it('takes text and folder, with scopes, required and placeholder', () => {
    assert.equal(error({ required: true, placeholder: 'C:/notes', scopes: ['session', 'project'] }), null);
    assert.equal(error({ default: PROJECT }), null);
    assert.equal(error({ type: 'text', default: 'a' }), null);
  });

  it('says what is wrong', () => {
    assert.match(error({ required: true, default: PROJECT }), /required/);
    assert.match(error({ type: 'boolean', default: true, required: true }), /required/);
    assert.match(error({ scopes: ['window'] }), /scopes/);
    assert.match(error({ scopes: [] }), /scopes/);
    assert.match(error({ default: 'not/absolute' }), /full path/);
    assert.match(error({ required: true }, {}), /required/);
    assert.match(settingValueError(text('a'), 'x'.repeat(501)), /500/);
  });
});
