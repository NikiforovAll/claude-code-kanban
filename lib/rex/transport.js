'use strict';

// How to reach a Rex server on this system, and the only place in lib/rex that asks which one it is: a named
// pipe on Windows, a Unix socket elsewhere. An address is what connect() takes.

const fs = require('node:fs');
const net = require('node:net');

const PIPE = /^(npipe:)?[\\/]{2,}[.?][\\/]pipe[\\/]/i;
const PIPE_ROOT = '\\\\.\\pipe\\';

function pipes() {
  const pipe = require('./pipe');
  return {
    load: pipe.loadCalls,
    connect: pipe.connectPipe,
    isAddress: (s) => PIPE.test(s),
    toAddress: (endpoint) => PIPE_ROOT + endpoint.replace(PIPE, ''),
  };
}

const isSocket = (file) => {
  try {
    return fs.statSync(file).isSocket();
  } catch {
    return false;
  }
};

function connectSocket(file) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(file);
    const failed = (e) => reject(e.code === 'ECONNREFUSED' ? Object.assign(e, { code: 'ENOENT' }) : e);
    socket.once('error', failed);
    socket.once('connect', () => {
      socket.off('error', failed);
      resolve(socket);
    });
  });
}

const sockets = () => ({
  load() {},
  connect: connectSocket,
  isAddress: (s) => /^unix:|\.sock$/.test(s) || isSocket(s),
  toAddress: (endpoint) => (/^unix:/.test(endpoint) ? decodeURIComponent(endpoint.replace(/^unix:(\/\/)?/, '')) : endpoint),
});

module.exports = { pipes, sockets, transport: () => (process.platform === 'win32' ? pipes() : sockets()) };
