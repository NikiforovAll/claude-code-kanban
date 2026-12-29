const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const FILES = {
  '/': [path.join(__dirname, 'index.html'), 'text/html'],
  '/cck-addon.js': [path.join(__dirname, '../../../plugin/plugins/claude-code-kanban/skills/addon/scripts/cck-addon.js'), 'text/javascript'],
};

http
  .createServer((req, res) => {
    const [file, type] = FILES[new URL(req.url, 'http://x').pathname] ?? [];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': type }).end(fs.readFileSync(file));
  })
  .listen(Number(process.env.PORT) || 4199, '127.0.0.1');
