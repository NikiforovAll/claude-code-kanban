// A terminal viewer in its own process, so it keeps typing while the test's thread is blocked.
// argv: port, token, session id. Writes the file `done` after the echo of `keys` keys.
const fs = require('node:fs');
const WebSocket = require('ws');

const [port, token, id] = process.argv.slice(2);
const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/ws`, { headers: { origin: `http://localhost:${port}` } });
let out = '';
let waiting = null;

ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token, id, mode: 'shell', cols: 80, rows: 24 })));
ws.on('message', (d, bin) => {
  if (!bin) {
    if (JSON.parse(d.toString()).t === 'ready') process.send({ t: 'ready' });
    return;
  }
  out += d.toString('utf8');
  if (waiting && out.includes(waiting.mark)) waiting.done();
});

function echo(mark) {
  return new Promise((resolve) => {
    waiting = { mark, done: resolve };
    ws.send(JSON.stringify({ t: 'in', d: `echo ${mark}\r` }));
  });
}

process.on('message', async (msg) => {
  if (msg.t !== 'go') return;
  for (let i = 0; i < msg.keys; i++) await echo(`mk${i}-${process.pid}`);
  fs.writeFileSync(msg.done, '');
  ws.close();
  process.disconnect();
});
