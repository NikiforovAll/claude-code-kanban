'use strict';

// Where a session left off: Claude's last reply, whether that reply waits for a decision, and the
// user's last prompt. Read from the end of the transcript, so the cost does not grow with its length.
const { open } = require('node:fs/promises');
const { blocksText, getSystemMessageLabel } = require('./parsers');

const CHUNK = 256 * 1024;
const MAX_CHUNK = 4 * 1024 * 1024;
const MAX_READ = 24 * 1024 * 1024;
const REPLY_MAX = 6000;
const LINE_MAX = 240;
const NEWLINE = 10;

// The decision handed over in a statement.
const DECISION = new RegExp([
  "(is|are|it['’]s|that['’]s) (still )?(yours|your (call|decision|choice))",
  '^your (call|decision|choice)',
  String.raw`(needs?|waits? (for|on)|waiting (for|on)) your (\w+ )?(call|decision|choice|answer|approval|ok|go|word|input|confirmation)`,
  '(for you|yours) to (decide|choose|pick|do|make)',
  '(until|when|once) you (approve|choose|confirm|decide)',
  'you decide',
  String.raw`questions?\b.*\bstill open`,
  String.raw`(tell|send|paste|give|share)\b.*\band I(['’]ll| will)`,
  'decisions? for you',
  'up to you',
  'pick one',
  'tell me which',
  'say (yes|go|the word)',
].map((p) => `\\b(?:${p})\\b`).join('|'), 'i');
const OFFER = /\b((should|shall|can) I|me to) also\b|\banything else\b|\bhelp you with\b/i;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;
const CLOSING_BLOCKS = 3;
const SHORT_QUESTION = 25;

const dropCodeBlocks = (markdown) => markdown.replace(/```[\s\S]*?(```|$)/g, '\n');

function plainText(markdown) {
  return dropCodeBlocks(markdown)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*`]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

const clip = (text) => (text.length > LINE_MAX ? `${text.slice(0, LINE_MAX - 1).trimEnd()}…` : text);
const sentences = (text) => text.split(/(?<=[.?!][)"'”]?)\s+/);
const isQuestion = (sentence) => /[^\s?]\?\)?$/.test(sentence);

// The last paragraphs, newest first. A list belongs to the paragraph above it, so a question before
// a list of options is still near the end. A quote is text for someone else.
function closingLines(markdown) {
  const lines = dropCodeBlocks(markdown).split('\n').filter((l) => l.trim() && !/^\s*>/.test(l));
  const closing = [];
  for (let i = lines.length - 1, blocks = 0; i >= 0 && blocks < CLOSING_BLOCKS; i--) {
    const item = LIST_ITEM.test(lines[i]);
    closing.push({ last: blocks === 0 && !item, sentences: sentences(plainText(lines[i])) });
    if (!item) blocks++;
  }
  return closing;
}

const handover = (all) => all.findLast((s) => DECISION.test(s) && !/^if\b/i.test(s));

// `line` is for the row and can join two blocks; `quote` is the one sentence that asks, as it stands in the reply.
function findAsk(markdown) {
  const closing = closingLines(markdown);
  for (const { last, sentences: all } of closing) {
    for (let i = all.length - 1; i >= 0; i--) {
      const s = all[i];
      if (!isQuestion(s) || OFFER.test(s) || (!last && !/\b(you|your|I|we|should)\b/i.test(s))) continue;
      return { line: s.length < SHORT_QUESTION && i > 0 ? `${all[i - 1]} ${s}` : s, quote: s };
    }
  }
  for (const [n, { sentences: all }] of closing.entries()) {
    const s = handover(all);
    if (s) return { line: n > 0 && !/[.!)]$/.test(s) ? `${s} ${closing[n - 1].sentences[0]}` : s, quote: s };
  }
  return null;
}

function replySummary(markdown) {
  const paragraphs = plainText(markdown).split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const opening = handover(sentences(paragraphs[0] ?? ''));
  const ask = findAsk(markdown) ?? (opening && { line: opening, quote: opening });
  if (ask) return { kind: 'ask', line: clip(ask.line), quote: ask.quote };
  let line = '';
  for (const s of sentences(paragraphs.join(' '))) {
    line = `${line} ${s}`.trim();
    if (line.length >= 40) break;
  }
  return { kind: 'said', line: clip(line) };
}

function parseLine(line) {
  try { return JSON.parse(line); } catch (_) { return null; }
}

// A skill the user ran is stored as tags; a built-in command starts with <command-name> and is no prompt.
function skillPrompt(text) {
  if (!text.startsWith('<command-message>')) return null;
  const name = text.match(/<command-name>([^<]+)<\/command-name>/)?.[1];
  const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? '';
  return name ? `${name} ${args}`.trim() : null;
}

function promptText(raw) {
  const text = raw.trim();
  if (!text || text.startsWith('[Request interrupted') || text.startsWith('The claude-code-kanban plugin')) return null;
  if (text.startsWith('<')) return skillPrompt(text);
  return getSystemMessageLabel(text) ? null : text;
}

function promptOf(line) {
  if (line.includes('"queued_command"')) {
    const a = parseLine(line)?.attachment;
    if (a?.type !== 'queued_command' || (a.origin && a.origin.kind !== 'human')) return null;
    return promptText(blocksText(a.prompt));
  }
  if (!line.includes('"type":"user"') || line.includes('"type":"tool_result"')) return null;
  const rec = parseLine(line);
  if (rec?.type !== 'user' || rec.isSidechain || rec.isMeta || rec.isCompactSummary) return null;
  if (rec.origin && rec.origin.kind !== 'human') return null;
  return promptText(blocksText(rec.message?.content));
}

function replyOf(line) {
  if (!line.includes('"type":"assistant"') || !line.includes('"type":"text"')) return null;
  const rec = parseLine(line);
  if (rec?.type !== 'assistant' || rec.isSidechain) return null;
  const text = blocksText(rec.message?.content).trim();
  return text ? { id: rec.uuid, text } : null;
}

// Lines from the last to the first, as strings.
async function* linesFromEnd(filePath) {
  const file = await open(filePath, 'r');
  try {
    let pos = (await file.stat()).size;
    const stop = Math.max(0, pos - MAX_READ);
    let parts = [];
    let chunk = CHUNK;
    while (pos > stop) {
      const size = Math.min(chunk, pos);
      const buf = Buffer.alloc(size);
      const { bytesRead } = await file.read(buf, 0, size, pos - size);
      if (bytesRead !== size) return;
      pos -= size;
      chunk = Math.min(chunk * 2, MAX_CHUNK);
      const cut = pos === 0 ? -1 : buf.indexOf(NEWLINE);
      if (pos > 0 && cut === -1) {
        parts.unshift(buf);
        continue;
      }
      const lines = Buffer.concat([buf.subarray(cut + 1), ...parts]).toString('utf8').split('\n');
      parts = [buf.subarray(0, cut + 1)];
      for (let i = lines.length - 1; i >= 0; i--) if (lines[i]) yield lines[i];
    }
  } finally {
    await file.close();
  }
}

// `replyOnly` stops at the reply: a long turn has megabytes of tool calls between it and the prompt.
async function readLastExchange(filePath, { replyOnly = false } = {}) {
  let reply = null;
  let prompt = null;
  let answered = false;
  for await (const line of linesFromEnd(filePath)) {
    const said = reply ? null : replyOf(line);
    if (said) {
      reply = said;
      answered = prompt !== null;
    } else prompt ??= promptOf(line);
    if (reply && (replyOnly || prompt !== null)) break;
  }
  if (!reply) return { reply: null, prompt };
  const summary = replySummary(reply.text);
  if (answered && summary.kind === 'ask') summary.kind = 'said';
  const text = reply.text.length > REPLY_MAX ? `…${reply.text.slice(-REPLY_MAX)}` : reply.text;
  return { reply: { id: reply.id, ...summary, ...(answered && { answered }), text }, prompt: prompt?.slice(0, REPLY_MAX) };
}

module.exports = { readLastExchange, replySummary };
