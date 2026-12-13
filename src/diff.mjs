// Produce a small local preview. Very large files still have full before/after views.
export function lineDiff(before, after) {
  const oldLines = before === null ? [] : before.replace(/\r\n/g, '\n').split('\n');
  const newLines = after === null ? [] : after.replace(/\r\n/g, '\n').split('\n');
  if ((oldLines.length + 1) * (newLines.length + 1) > 250000 || oldLines.length + newLines.length > 1500) return null;
  const width = newLines.length + 1;
  const table = new Uint16Array((oldLines.length + 1) * width);
  for (let a = oldLines.length - 1; a >= 0; a--) for (let b = newLines.length - 1; b >= 0; b--) {
    const i = a * width + b;
    table[i] = oldLines[a] === newLines[b] ? 1 + table[i + width + 1] : Math.max(table[i + 1], table[i + width]);
  }
  const lines = [];
  let a = 0;
  let b = 0;
  while (a < oldLines.length || b < newLines.length) {
    if (a < oldLines.length && b < newLines.length && oldLines[a] === newLines[b]) {
      lines.push({ kind: 'equal', a: a + 1, b: b + 1, text: oldLines[a] });
      a++;
      b++;
    } else if (a < oldLines.length && (b >= newLines.length || table[(a + 1) * width + b] >= table[a * width + b + 1])) {
      lines.push({ kind: 'removed', a: a + 1, text: oldLines[a++] });
    } else {
      lines.push({ kind: 'added', b: b + 1, text: newLines[b++] });
    }
  }
  return lines;
}
