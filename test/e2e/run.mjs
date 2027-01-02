// npm run test:e2e [-- <part of a file name>...] [-- --name "<pattern>"]
// Runs the test files side by side, each with its own board and Chrome, and prints a line for each file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from 'node:test';
import { inspect, parseArgs } from 'node:util';
import { killTree, removeDir, scratchDir } from './board.mjs';

const { values, positionals } = parseArgs({
  options: { name: { type: 'string' } },
  allowPositionals: true,
});
const files = fs
  .readdirSync(import.meta.dirname)
  .filter((f) => f.endsWith('.e2e.mjs') && (!positionals.length || positionals.some((p) => f.includes(p))))
  .map((f) => path.join(import.meta.dirname, f));
if (!files.length) {
  console.error(`No test file has ${positionals.join(' or ')} in its name`);
  process.exit(1);
}

// Each scratch folder and Chrome profile of this run goes in here, so the end of the run can remove what a broken file left.
const dir = scratchDir('cck-e2e-');

async function cleanUp() {
  for (const file of fs.globSync('*/*.pid', { cwd: dir })) killTree(Number(fs.readFileSync(path.join(dir, file), 'utf8')));
  await removeDir(dir);
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const started = performance.now();
const stop = new AbortController();
process.once('SIGINT', () => stop.abort());

const failures = new Map();
const stderr = new Map();
const broken = new Set();
const reported = new Map();
const line = (mark, file, text) => console.log(`${mark} ${path.basename(file).padEnd(28)} ${text}`);
const totals = { passed: 0, failed: 0, skipped: 0 };
const tests = run({
  files,
  // More boards with a Chrome each slow the computer of the user, and the waits of the tests run out.
  concurrency: Math.min(3, Math.max(1, Math.floor(os.availableParallelism() / 2))),
  env: { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir },
  signal: stop.signal,
  timeout: 10 * 60_000,
  ...(values.name && { testNamePatterns: [values.name] }),
});
tests.on('test:fail', ({ name, file, details }) => {
  // A suite fails with its tests, which are here already.
  if (stop.signal.aborted || details.error?.failureType === 'subtestsFailed') return;
  if (name === file && details.error?.exitCode) return void broken.add(file);
  const cause = details.error?.cause ?? details.error;
  const of = failures.get(file) ?? [];
  failures.set(file, [...of, `${name}\n${cause?.stack ?? inspect(cause)}`]);
});
tests.on('test:stderr', ({ file, message }) => stderr.set(file, (stderr.get(file) ?? '') + message));
tests.on('test:summary', ({ file, counts, duration_ms: ms }) => {
  if (!file) return;
  const { passed, skipped } = counts;
  const failed = counts.failed + counts.cancelled;
  reported.set(file, failed);
  totals.passed += passed;
  totals.failed += failed;
  totals.skipped += skipped;
  const rest = [failed && `${failed} failed`, skipped && `${skipped} skipped`].filter(Boolean);
  line(failed ? '✖' : '✔', file, `${[`${passed} passed`, ...rest].join(', ')} (${seconds(ms)})`);
});
tests.on('end', async () => {
  // A file can also fail outside its tests, and then its own line says that all is well.
  for (const file of files.filter((f) => !reported.has(f) || (broken.has(f) && !reported.get(f)))) {
    totals.failed++;
    line('✖', file, `${reported.has(file) ? 'failed outside its tests' : 'did not finish'}\n${stop.signal.aborted ? '' : (stderr.get(file) ?? '')}`.trimEnd());
  }
  for (const [file, list] of failures) for (const text of list) console.log(`\n✖ ${path.basename(file)}: ${text}`);
  const ok = !failures.size && !totals.failed && !stop.signal.aborted;
  console.log(`\n${ok ? '✔' : '✖'} ${totals.passed} passed, ${totals.failed} failed, ${totals.skipped} skipped in ${seconds(performance.now() - started)}`);
  process.exitCode = ok ? 0 : 1;
  await cleanUp();
});
tests.resume();
