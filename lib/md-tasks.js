const TASK_RE = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)[ xX](?=\][ \t]+\S)/;
const FENCE_RE = /^(?:[ \t]*>)*[ \t]{0,3}(`{3,}|~{3,})(.*)$/;

// Lines inside a fenced code block do not count, as the renderer shows them as code.
function taskOffsets(text) {
  const offsets = [];
  let fence = null;
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    const line = text.slice(start, text[end - 1] === '\r' ? end - 1 : end);
    const f = FENCE_RE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
    } else if (f) {
      fence = f[1];
    } else {
      const m = TASK_RE.exec(line);
      if (m) offsets.push(start + m[1].length);
    }
    start = end + 1;
  }
  return offsets;
}

// `count` is the number of checkboxes the caller rendered. When the file has another number, the
// index may name another item, so nothing changes. Returns the new text, the same text when the
// item already has the state, or null.
function setTask(text, index, count, checked) {
  const offsets = taskOffsets(text);
  if (offsets.length !== count || !Number.isInteger(index) || index < 0 || index >= count) return null;
  const at = offsets[index];
  if ((text[at] !== ' ') === checked) return text;
  return text.slice(0, at) + (checked ? 'x' : ' ') + text.slice(at + 1);
}

module.exports = { taskOffsets, setTask };
