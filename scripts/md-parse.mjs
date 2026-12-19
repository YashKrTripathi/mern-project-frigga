// The markdown subset these docs actually use, parsed into a flat block model.
// Covered: #..#### headings, paragraphs, "* " bullets, "1. " lists, GFM pipe
// tables, ``` fenced code, "---" rules, and inline **bold**, *italic*, `code`,
// [text](url). Nothing else in docs/ or README.md needs a rule.

const FENCE = /^```(\S*)\s*$/;
const HEADING = /^(#{1,4})\s+(.+)$/;
const RULE = /^\s*(?:-{3,}|\*{3,})\s*$/;
const BULLET = /^\s*[-*+]\s+(.+)$/;
const ORDERED = /^\s*(\d+)[.)]\s+(.+)$/;
const TABLE_DIVIDER = /^\s*\|?[ :\-|]+\|[ :\-\s|]*$/;
const INLINE = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([\s\S]+?)\*\*|(?<![*\w])\*([^*\n]+?)\*(?![*\w])|__([\s\S]+?)__/g;

/** Split one table row on unescaped pipes, dropping the outer empty cells. */
function cells(line) {
  const parts = line.trim().replace(/^\|/, '').split(/(?<!\\)\|/);
  // A row ends with a pipe, which would otherwise become an extra empty column.
  if (parts.length > 1 && parts.at(-1).trim() === '') parts.pop();
  return parts.map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function isTable(lines, i) {
  return (
    lines[i].includes('|') &&
    lines[i].trim().startsWith('|') &&
    i + 1 < lines.length &&
    TABLE_DIVIDER.test(lines[i + 1]) &&
    lines[i + 1].includes('-')
  );
}

function startsBlock(line) {
  return (
    line.trim() === '' ||
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    BULLET.test(line) ||
    ORDERED.test(line)
  );
}

/** Inline markdown → an array of styled runs. Nested styling recurses. */
export function runs(text, style = {}) {
  const out = [];
  const re = new RegExp(INLINE.source, 'g');
  let last = 0;
  let match;
  while ((match = re.exec(text))) {
    if (match.index > last) out.push(run(text.slice(last, match.index), style));
    const [, code, label, href, bold, star, under] = match;
    if (code !== undefined) out.push({ ...style, code: true, text: code });
    else if (label !== undefined) {
      // Relative links point at files a Word reader cannot follow, so the path
      // is spelled out instead of dropped.
      if (/^https?:\/\//.test(href)) out.push(...runs(label, { ...style, href }));
      else out.push({ ...style, text: `${label} (${href})` });
    } else if (bold !== undefined) out.push(...runs(bold, { ...style, bold: true }));
    else if (star !== undefined) out.push(...runs(star, { ...style, italic: true }));
    else out.push(...runs(under, { ...style, italic: true }));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(run(text.slice(last), style));
  return out.filter((run) => run.text.length > 0);
}

function run(text, style) {
  return { ...style, text: text.replace(/\\([\\`*_{}[\]()#+\-.!|])/g, '$1') };
}

/** Markdown source → the block list `md-to-docx.mjs` renders. */
export function parse(source) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1; // closing fence (a file that ends inside one simply loses it)
      blocks.push({ type: 'code', lang: fence[1], lines: body });
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, runs: runs(heading[2]) });
      i += 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      i += 1;
      continue;
    }
    if (isTable(lines, i)) {
      const head = cells(lines[i]);
      // Some tables here open with an empty header row (`| | |`); rendering it
      // would add a blank shaded band, so the table is treated as headerless.
      const header = head.every((cell) => cell === '') ? [] : head.map((cell) => runs(cell));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim().startsWith('|')) {
        rows.push(cells(lines[i]));
        i += 1;
      }
      blocks.push({
        type: 'table',
        header,
        rows: rows.map((row) => row.map((cell) => runs(cell))),
      });
      continue;
    }
    const bullet = line.match(BULLET);
    if (bullet) {
      blocks.push({ type: 'bullet', runs: runs(bullet[1]) });
      i += 1;
      continue;
    }
    const ordered = line.match(ORDERED);
    if (ordered) {
      blocks.push({ type: 'ordered', marker: `${ordered[1]}.`, runs: runs(ordered[2]) });
      i += 1;
      continue;
    }
    const paragraph = [];
    while (i < lines.length && !startsBlock(lines[i]) && !(lines[i].trim().startsWith('|') && isTable(lines, i))) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', runs: runs(paragraph.join(' ')) });
  }
  return blocks;
}
