const { once } = require('node:events');
const net = require('node:net');

// Not port 0: where the system's range starts at 1024, it also gives ports that fetch and Chrome refuse, such as 5060.
const randomPort = () => 20000 + Math.floor(Math.random() * 12000);

async function listen(server) {
  for (let tries = 0; ; tries++) {
    const port = randomPort();
    try {
      await once(server.listen(port, '127.0.0.1'), 'listening');
      return port;
    } catch (e) {
      if (tries === 20 || !['EADDRINUSE', 'EACCES'].includes(e.code)) throw e;
    }
  }
}

async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((r) => server.close(r));
  return port;
}

module.exports = { freePort, listen, randomPort };
