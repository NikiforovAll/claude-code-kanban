const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

function appFunctions(names, globals = {}) {
  const context = vm.createContext(globals);
  for (const name of names) {
    const src = new RegExp(`^(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(app)[0];
    vm.runInContext(src, context);
  }
  return context;
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function panel(items, editing = null) {
  const panelEl = { hidden: false, innerHTML: '', replaceChildren() { this.innerHTML = ''; }, querySelector(s) { return this.innerHTML.includes(s.slice(1)) ? s : null; } };
  const mics = [];
  const ctx = appFunctions(
    ['renderReviewPanel', 'endReviewEdit', 'saveReviewEdit', 'reviewEditorText', 'onReviewEditorKey', 'loopTab'],
    {
      escapeHtml,
      cancelDictationIn: () => {},
      addMic: (field) => mics.push(field),
      DETAIL_EDIT_SVG: '<svg></svg>',
      syncReviewSendClaims: () => {},
      reviewItems: () => items,
      activeReview: { panelEl, hostEl: null, hot: null, editing },
    },
  );
  return { ctx, panelEl, mics };
}

function ctrlEnter(value) {
  const target = { value, focused: false, focus() { this.focused = true; } };
  return { key: 'Enter', ctrlKey: true, target, stopPropagation() {}, preventDefault() {} };
}

describe('unsent review', () => {
  const source = { kind: 'file', path: 'a.md' };
  const unsent = (over) => {
    const ctx = appFunctions(['reviewKey', 'unsentReview'], {
      canonicalPath: (p) => p,
      reviewDrafts: new Map(),
      reviewUnsent: new Map(),
      activeReview: null,
      typedReviewText: () => '',
      ...over,
    });
    return ctx.unsentReview('s1', source);
  };

  it('counts added comments, and finds one still in the editor', () => {
    const key = 's1|file|a.md';
    assert.equal(unsent({}), null);
    assert.equal(unsent({ reviewDrafts: new Map([[key, [{}]]]) }), '1 comment');
    assert.equal(unsent({ reviewDrafts: new Map([[key, [{}, {}]]]) }), '2 comments');
    assert.equal(unsent({ activeReview: { key }, typedReviewText: () => 'half' }), 'comment in the editor');
    assert.equal(unsent({ activeReview: { key: 'other' }, typedReviewText: () => 'half' }), null);
    assert.equal(unsent({ reviewUnsent: new Map([[key, {}]]) }), 'comment in the editor');
  });
});

describe('review comment edit', () => {
  it('shows an edit button on each card and a textarea with the draft on the one in edit', () => {
    const a = { quote: 'first', comment: 'keep <b>' };
    const b = { quote: 'second', comment: 'old' };
    const { ctx, panelEl, mics } = panel([a, b], { c: b, draft: 'new <i>' });
    ctx.renderReviewPanel();
    assert.equal((panelEl.innerHTML.match(/class="review-edit"/g) || []).length, 2);
    assert.match(panelEl.innerHTML, /<div class="review-card-comment"[^>]*>keep &lt;b&gt;<\/div>/);
    assert.match(panelEl.innerHTML, /<div class="mic-field"><textarea class="review-card-edit"[^>]*>new &lt;i&gt;<\/textarea><\/div>/);
    assert.deepEqual(mics, ['.review-card-edit']);
    assert.match(panelEl.innerHTML, /review-card-quote">second</);
    assert.doesNotMatch(panelEl.innerHTML, />old</);
  });

  it('saves a trimmed comment on Ctrl+Enter, keeps the quote, and refuses an empty one', () => {
    const c = { quote: 'q', comment: 'old', range: {}, pos: 3 };
    const { ctx, panelEl } = panel([c], { c, draft: 'old' });
    const press = (e) => ctx.onReviewEditorKey(e, { querySelector: () => e.target }, ctx.saveReviewEdit, ctx.endReviewEdit);
    const empty = ctrlEnter('   ');
    press(empty);
    assert.equal(c.comment, 'old');
    assert.equal(empty.target.focused, true);
    press(ctrlEnter('  new text \n'));
    assert.deepEqual([c.comment, c.quote, c.pos], ['new text', 'q', 3]);
    assert.match(panelEl.innerHTML, /<div class="review-card-comment"[^>]*>new text<\/div>/);
    assert.doesNotMatch(panelEl.innerHTML, /review-card-edit/);
  });

  it('wraps Tab at both ends of the editor and leaves the steps between to the browser', () => {
    const { ctx } = panel([]);
    let at;
    const stops = ['hidden', 'text', 'mic', 'cancel', 'add'].map((name) => ({ name, checkVisibility: () => name !== 'hidden', focus() { at = this; } }));
    const root = { querySelectorAll: () => stops };
    const press = (target, shiftKey) => {
      at = null;
      let stopped = 0;
      let prevented = false;
      ctx.onReviewEditorKey({ key: 'Tab', shiftKey, target, stopPropagation: () => stopped++, preventDefault: () => { prevented = true; } }, root);
      assert.equal(stopped, 1);
      assert.equal(prevented, at !== null);
      return at?.name ?? 'native';
    };
    const [, text, mic, , add] = stops;
    assert.deepEqual([text, mic, add].map((s) => press(s, false)), ['native', 'native', 'text']);
    assert.deepEqual([text, mic, add].map((s) => press(s, true)), ['add', 'native', 'native']);
  });
});
