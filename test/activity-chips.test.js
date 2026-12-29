const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const fn = (name) => new RegExp(`^function ${name}\\([^)]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(src)[0];
const decl = (name) => new RegExp(`^const ${name} =[\\s\\S]*?;$`, 'm').exec(src)[0];

const recent = { hasMessages: true, hasRecentActivity: true };

function page(sessions, { pinned = [], dismissed = [], filter = [], reports = [] } = {}) {
  const container = { innerHTML: '' };
  const ctx = {
    sessions,
    container,
    document: { getElementById: () => container },
    dismissedSessionIds: new Set(dismissed),
    runningTerminals: new Set(),
    trustWaiting: new Set(),
    reportedStatus: new Map(reports),
    activityFilter: new Set(filter),
    sessionFilter: 'active',
    currentSessionId: null,
    revealedPlanSessionId: null,
    revealedStorageSessionId: null,
    pinnedSessionIds: new Set(pinned),
    stickySessionIds: new Set(),
    searchQuery: '',
    filterProject: null,
    isAnyPinned: (id) => pinned.includes(id),
    terminalAvailable: () => false,
    appConfig: {},
    escapeHtml: String,
    escAttrJs: String,
    ICON_TERMINAL: '',
    ICON_CHECKMARK: '<svg/>',
  };
  vm.createContext(ctx);
  vm.runInContext(
    [
      "let lastChipHtml = '';",
      ...['isFinishState', 'inActiveList', 'isUnreadSession'].map(decl),
      ...['isWaitingSession', 'isActiveSession', 'reportedFinish', 'sessionBarClass'].map(fn),
      decl('ACTIVITY_PREDICATES'),
      ...['renderActivityChip', 'getFilteredSessions'].map(fn),
    ].join('\n'),
    ctx,
  );
  return ctx;
}

describe('the unread chip', () => {
  const sessions = [
    { id: 'done', ...recent, unread: true },
    { id: 'failed', ...recent },
    { id: 'asks', ...recent, unread: true, hasWaitingForUser: true },
    { id: 'just-ended', ...recent, unread: true, hasRecentLog: true },
    { id: 'works', ...recent, hasRecentLog: true },
    { id: 'read', ...recent },
    { id: 'old', hasMessages: true, unread: true },
    { id: 'old-pinned', hasMessages: true, unread: true },
    { id: 'hidden', ...recent, unread: true },
  ];
  const opts = { pinned: ['old-pinned'], dismissed: ['hidden'], reports: [['failed', { state: 'error' }]] };

  it('counts finished sessions, and a click lists the same ones', () => {
    const b = page(sessions, { ...opts, filter: ['unread'] });
    assert.equal(b.renderActivityChip().unread, 4);
    assert.deepEqual(Array.from(b.getFilteredSessions(), (s) => s.id).sort(), ['done', 'failed', 'just-ended', 'old-pinned']);
  });

  it('shows only with a count, or while its filter is on', () => {
    const none = [{ id: 'read', ...recent }];
    const chip = (b) => (b.renderActivityChip(), b.container.innerHTML.includes('activity-unread'));
    assert.equal(chip(page(sessions, opts)), true);
    assert.equal(chip(page(none)), false);
    assert.equal(chip(page(none, { filter: ['unread'] })), true);
  });
});
