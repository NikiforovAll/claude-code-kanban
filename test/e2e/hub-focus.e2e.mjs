// What had the focus gets it back each time the hub shows the board again.
// Run by hand: npm run test:e2e (needs Chrome and playwright-core, see board.mjs).
// The hub is a stand-in page (HUB_PAGE in board.mjs) that hides, shows and focuses the board's frame as the hub does.
// The board alone has no hub SDK, so the test calls `onHubActive`, which the hub's message would call.
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { boardFrame, is, openPage, sessionReady, settled, startBoard, terminalAttached } from './board.mjs';

let board;
let sid;
let keys;
let doc;
let page;
let app;
let closePage;

before(async () => {
  board = await startBoard({ inHub: true });
  await board.setStyle('tab');
  sid = await board.startSession('One');
  keys = await board.addAddon(sid, 'keys', 'Keys', { place: 'pane' });
  await board.addAddon(sid, 'keys-rail', 'Rail');
  doc = await board.addDocument(sid);
});
after(() => board?.stop());

beforeEach(async () => {
  for (const id of [keys, doc]) await board.row(sid, { kind: 'unsplit', id });
  ({ page, app, closePage } = await openPage(board, sid, { width: 1400 }));
});
afterEach(() => closePage?.());

// The one document that gets the keys, and the element in it when it is the board.
const focused = async () => {
  for (const frame of page.frames()) {
    const found = await frame
      .evaluate(() => {
        const el = document.activeElement;
        if (!document.hasFocus() || el.tagName === 'IFRAME') return null;
        return { at: el === document.body ? 'body' : el.id || el.classList[0], path: location.pathname };
      })
      .catch(() => null);
    if (found) return frame === app ? found.at : found.path;
  }
  return null;
};
const has = (want, message) => is(focused, want, message);

const away = async () => {
  await app.evaluate(() => onHubActive(false));
  await page.evaluate(() => show('other'));
  await has('/other');
};
const back = async () => {
  await page.evaluate(() => show('board'));
  await app.evaluate(() => onHubActive(true));
};

async function returns(want) {
  await has(want);
  for (let n = 1; n <= 4; n++) {
    await away();
    await back();
    await settled(app);
    await has(want, `return ${n} from another app`);
  }
  for (let n = 1; n <= 3; n++) {
    await page.evaluate(() => openPalette());
    await is(() => page.evaluate(() => document.activeElement.id), 'palette');
    await page.evaluate(() => closePalette());
    await settled(app);
    await has(want, `return ${n} from the palette`);
  }
}

const tab = (id) => app.locator(`#pane-strip .pane-tab[data-pane="${id}"]`).click();
const clickPage = (selector, inPage = 'h1') => app.frameLocator(selector).locator(inPage).click();
const openAddon = async () => {
  await tab(keys);
  await clickPage('.pane-view.on > .pane-frame');
};
const openTerminal = async () => {
  await tab('terminal');
  await terminalAttached(app);
  await app.locator('#terminal-host').click({ position: { x: 60, y: 60 } });
  await has('/terminal.html');
};
const openDocument = async () => {
  await tab(doc);
  await app.locator('.pane-view.on .pane-doc-body').click();
};
const openRail = async () => {
  await app.locator('#dock-rail [data-rail][title^="Rail"]').click();
  await clickPage('#dock-addon iframe:visible');
};

describe('the focus after the hub shows the board again', () => {
  it('goes to an add-on tab', async () => {
    await openAddon();
    await returns('/keys');
  });

  for (const side of ['left', 'right']) {
    it(`goes to an add-on on the ${side} of the terminal, and to the terminal beside it`, async () => {
      const [l, r] = side === 'left' ? [keys, 'terminal'] : ['terminal', keys];
      await board.row(sid, { kind: 'split', l, r });
      await openTerminal();
      await openAddon();
      await returns('/keys');
      await openTerminal();
      await returns('/terminal.html');
    });
  }

  it('goes to a document tab', async () => {
    await openDocument();
    await returns('pane-doc-body');
  });

  it('goes to a document tab that was read again while another app was on screen', async () => {
    await openDocument();
    for (let n = 1; n <= 3; n++) {
      await away();
      await app.evaluate(() => (activePaneView().dataset.old = '1'));
      board.changeDocument(`text ${n}`);
      await is(() => app.evaluate(() => activePaneView().dataset.old ?? null), null);
      await back();
      await settled(app);
      await has('pane-doc-body', `return ${n}`);
    }
  });

  it('goes to an add-on in the rail beside the terminal', async () => {
    await openTerminal();
    await openRail();
    await returns('/keys-rail');
  });

  it('goes to an add-on in the rail beside a document', async () => {
    await openDocument();
    await openRail();
    await returns('/keys-rail');
  });

  it('goes to a show card that was clicked after the terminal', async () => {
    await openTerminal();
    await board.post(sid, 'card');
    await clickPage('#show-card iframe', 'p');
    await returns('srcdoc');
    await board.clearPosts(sid);
  });

  it('goes to the terminal', async () => {
    await openTerminal();
    await returns('/terminal.html');
  });

  it('goes to a text field', async () => {
    await openDocument();
    await app.locator('#search-input').click();
    await returns('search-input');
  });

  it('stays in an open dialog', async () => {
    await openAddon();
    await app.evaluate(() => void nameModal({ title: 'Name', message: '', okLabel: 'OK', validate: () => null }));
    await is(() => app.evaluate(() => !!document.activeElement.closest('.modal-overlay.visible')), true);
    await returns(await focused());
  });

  it('stays with the board after the focus left the add-on', async () => {
    await openAddon();
    await page.keyboard.press('Alt+Backquote');
    await has('body');
    await returns('body');
  });

  it('gives way to a click on the board', async () => {
    await openAddon();
    await away();
    await back();
    await has('/keys');
    await app.locator('#search-input').click();
    await settled(app);
    await returns('search-input');
  });

  it('is not taken while another app is on screen', async () => {
    await openAddon();
    await away();
    await page.evaluate(() => {
      show('board');
      show('other');
    });
    await settled(app);
    assert.equal(await focused(), '/other');
    await back();
    await has('/keys');
  });
});

describe('the focus after a reload of the board', () => {
  const reload = async () => {
    await page.reload();
    app = await boardFrame(board, page, sid);
    await sessionReady(app, sid);
    await settled(app);
  };

  it('goes to the open HTML tab', async () => {
    const html = await board.addDocument(sid, 'page.html', '<!doctype html><title>Page</title><body style="height:4000px"><p>A page</p>');
    await tab(html);
    await clickPage('.pane-view.on > .pane-frame', 'p');
    await has('srcdoc');
    await reload();
    await has('srcdoc');
  });

  it('goes to the open document', async () => {
    await openDocument();
    await has('pane-doc-body');
    await reload();
    await has('pane-doc-body');
  });

  it('goes to the open add-on', async () => {
    await openAddon();
    await has('/keys');
    await reload();
    await has('/keys');
  });

  it('goes to the open add-on when another app was on screen while the board loaded', async () => {
    await openAddon();
    await page.reload();
    await page.evaluate(() => show('other'));
    app = await boardFrame(board, page, sid);
    await sessionReady(app, sid);
    await settled(app);
    assert.equal(await focused(), '/other');
    await back();
    await has('/keys');
  });

  it('stays in the sidebar', async () => {
    await openAddon();
    await app.locator('#search-input').click();
    await app.evaluate(() => setFocusZone('sidebar'));
    await reload();
    assert.equal(await app.evaluate(() => focusZone), 'sidebar');
    assert.notEqual(await focused(), '/keys');
  });

  it('goes to the terminal', async () => {
    await openTerminal();
    await reload();
    await has('/terminal.html');
  });
});
