'use strict';

// Rex identifies its caller with ImpersonateNamedPipeClient before it reads a byte. Windows permits that only
// when the client opened the pipe with SECURITY_SQOS_PRESENT, and libuv's CreateFileW (net.connect) leaves it
// out. So the pipe is opened here with the flag and handed to Node as a normal socket.

const net = require('node:net');
const path = require('node:path');
const { createRequire } = require('node:module');

const GENERIC_READ_WRITE = 0xc0000000;
const OPEN_EXISTING = 3;
const FILE_FLAG_OVERLAPPED = 0x40000000;
const SECURITY_SQOS_PRESENT = 0x00100000;
const SECURITY_IDENTIFICATION = 0x00010000;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PIPE_BUSY = 231;
const BUSY_RETRY_MS = 50;
const BUSY_LIMIT_MS = 2000;

let calls = null;

// koffi is no dependency of cck, so only who uses Rex downloads it. npm puts global packages on Windows in
// node_modules beside the commands, and that folder is on PATH.
function findKoffi(env) {
  const folders = (env.PATH || '').split(path.delimiter).filter((p) => path.isAbsolute(p));
  for (const from of [...folders.map((p) => path.join(p, 'index.js')), __filename]) {
    try {
      return createRequire(from)('koffi');
    } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e;
    }
  }
  throw new Error('Rex needs koffi. Install it with: npm install -g koffi');
}

function loadCalls(env) {
  if (calls) return calls;
  const koffi = findKoffi(env);
  const k32 = koffi.load('kernel32.dll');
  calls = {
    createFile: k32.func('intptr_t __stdcall CreateFileW(str16 name, uint32_t access, uint32_t share, void *sa, uint32_t disposition, uint32_t flags, void *template)'),
    lastError: k32.func('uint32_t __stdcall GetLastError()'),
    toFd: koffi.load(process.execPath).func('int uv_open_osfhandle(intptr_t h)'),
  };
  return calls;
}

async function connectPipe(name) {
  const until = Date.now() + BUSY_LIMIT_MS;
  const flags = FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION;
  for (;;) {
    const handle = calls.createFile(name, GENERIC_READ_WRITE, 0, null, OPEN_EXISTING, flags, null);
    if (Number(handle) !== -1) return new net.Socket({ fd: calls.toFd(handle), readable: true, writable: true });
    const error = calls.lastError();
    if (error !== ERROR_PIPE_BUSY || Date.now() > until) {
      throw Object.assign(new Error(`cannot open ${name}: Windows error ${error}`), { code: error === ERROR_FILE_NOT_FOUND ? 'ENOENT' : 'EPIPE' });
    }
    await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
  }
}

module.exports = { loadCalls, connectPipe };
