// Markdown -> .docx for this project's docs, with no new dependencies: the OOXML
// parts are written by hand and zipped with adm-zip, which the server already
// uses. Node 20+:  node scripts/md-to-docx.mjs [files...]
// The project's own documentation is Markdown only and docs/docx was removed on purpose, so the
// default input is .code0/docs/*.md, each written as a .docx beside its source. Pass paths to
// convert anything else; a path outside .code0/docs is written to docs/docx.
// Node 20+:  node scripts/md-to-docx.mjs [files...]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import AdmZip from 'adm-zip';
import { parse } from './md-parse.mjs';

const ROOT = process.cwd();
const OUT_DIR = join(ROOT, 'docs', 'docx');
// Code0's own documents live in .code0/docs and keep their .docx beside the source instead of
// joining docs/docx. The folder may be absent in a fresh clone, so it is read only when present.
const CODE0_DIR = '.code0/docs';
const code0Files = existsSync(join(ROOT, CODE0_DIR))
  ? readdirSync(join(ROOT, CODE0_DIR)).filter((f) => f.endsWith('.md')).sort().map((f) => join(CODE0_DIR, f))
  : [];
const DEFAULT_FILES = code0Files;
const CONTENT_W = 10080; // 12240 twips minus 2 x 1080 margins
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const RT_STYLES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const RT_LINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const para = (props, body) => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${body}</w:p>`;

// rId1 is styles.xml (written by hand), so generated ids start at rId2.
function relId(ctx, type, target, external = false) {
  const id = `rId${String(ctx.rels.length + 2)}`;
  ctx.rels.push(
    `<Relationship Id="${id}" Type="${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ''}/>`,
  );
  return id;
}

function runXml(r) {
  const props = [];
  if (r.bold) props.push('<w:b/>');
  if (r.italic) props.push('<w:i/>');
  if (r.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="19"/><w:color w:val="8A2A20"/>');
  else if (r.href) props.push('<w:color w:val="1F4D46"/><w:u w:val="single"/>');
  return `<w:r>${props.length ? `<w:rPr>${props.join('')}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`;
}

function runsXml(runs, ctx) {
  return runs
    .map((r) =>
      r.href ? `<w:hyperlink r:id="${relId(ctx, RT_LINK, r.href, true)}">${runXml(r)}</w:hyperlink>` : runXml(r),
    )
    .join('');
}

function columnWidths(table) {
  const textLen = (cell) => (cell ?? []).reduce((n, r) => n + r.text.length, 0);
  const cols = Math.max(table.header.length, ...table.rows.map((row) => row.length), 1);
  const weight = (n) => Math.max(...table.rows.map((row) => textLen(row[n])), textLen(table.header[n]), 6);
  const raw = Array.from({ length: cols }, (_, n) => Math.min(weight(n), 90) + 8);
  const total = raw.reduce((a, b) => a + b, 0);
  return raw.map((w) => Math.round((w / total) * CONTENT_W));
}

function tableXml(table, ctx) {
  const widths = columnWidths(table);
  const cell = (runs, i, head) =>
    `<w:tc><w:tcPr><w:tcW w:w="${String(widths[i] ?? 1000)}" w:type="dxa"/>` +
    `<w:shd w:val="clear" w:fill="${head ? 'E9F0ED' : 'FFFFFF'}"/></w:tcPr>` +
    para('<w:spacing w:before="40" w:after="40"/><w:rPr><w:sz w:val="18"/></w:rPr>',
      (head ? runs.map((r) => ({ ...r, bold: true })) : runs)
        .map((r) => `<w:r><w:rPr>${[r.bold ? '<w:b/>' : '', r.italic ? '<w:i/>' : '', r.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : '', '<w:sz w:val="18"/>'].join('')}</w:rPr><w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`)
        .join('')) +
    '</w:tc>';
  const edges = (tag) =>
    `<${tag}><w:top w:val="single" w:sz="4" w:color="D8D3C6"/><w:left w:val="single" w:sz="4" w:color="D8D3C6"/>` +
    `<w:bottom w:val="single" w:sz="4" w:color="D8D3C6"/><w:right w:val="single" w:sz="4" w:color="D8D3C6"/></${tag}>`;
  const row = (cells, head) => `<w:tr>${cells.map((c, i) => cell(c, i, head)).join('')}</w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${String(CONTENT_W)}" w:type="dxa"/>${edges('w:tblBorders')}` +
    '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${String(w)}"/>`).join('')}</w:tblGrid>` +
    (table.header.length ? row(table.header, true) : '') +
    table.rows.map((r) => row(r, false)).join('') +
    '</w:tbl>' +
    para('<w:spacing w:after="120"/>', '')
  );
}

function codeXml(block) {
  return block.lines
    .map(
      (line) =>
        para(
          '<w:pStyle w:val="Code"/><w:spacing w:after="0"/>',
          `<w:r><w:t xml:space="preserve">${esc(line.length > 0 ? line : ' ')}</w:t></w:r>`,
        ),
    )
    .join('') + para('<w:spacing w:after="160"/>', '');
}

function bodyXml(blocks, ctx) {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'heading':
          return para(`<w:pStyle w:val="Heading${String(Math.min(block.level, 3))}"/>`, runsXml(block.runs, ctx));
        case 'paragraph':
          return para('', runsXml(block.runs, ctx));
        case 'bullet':
          return para('<w:ind w:left="432" w:hanging="216"/>', runXml({ text: '•  ' }) + runsXml(block.runs, ctx));
        case 'ordered':
          return para('<w:ind w:left="432" w:hanging="288"/>', runXml({ text: `${block.marker}  ` }) + runsXml(block.runs, ctx));
        case 'code':
          return codeXml(block);
        case 'table':
          return tableXml(block, ctx);
        case 'rule':
          return para('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="D8D3C6"/></w:pBdr><w:spacing w:after="200"/>', '');
        default:
          return '';
      }
    })
    .join('');
}

const STYLES = `${XML}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr>` +
  '<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:sz w:val="21"/><w:szCs w:val="21"/>' +
  '<w:color w:val="15171C"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr>' +
  '<w:spacing w:after="140" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  [
    ['Heading1', 'heading 1', '0', '32', 260, 140],
    ['Heading2', 'heading 2', '1', '26', 260, 100],
    ['Heading3', 'heading 3', '2', '22', 200, 80],
  ]
    .map(([id, name, lvl, sz, before, after]) =>
      `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>` +
      `<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${String(before)}" w:after="${String(after)}"/>` +
      `<w:outlineLvl w:val="${lvl}"/></w:pPr><w:rPr><w:b/><w:color w:val="1F4D46"/><w:sz w:val="${sz}"/></w:rPr></w:style>`)
    .join('') +
  '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:shd w:val="clear" w:fill="F4F2EC"/><w:ind w:left="216" w:right="216"/></w:pPr>' +
  '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="17"/><w:color w:val="242830"/></w:rPr></w:style>' +
  '</w:styles>';

export function buildDocx(markdown) {
  const ctx = { rels: [] };
  const body = bodyXml(parse(markdown), ctx);
  const document = `${XML}<w:document ${NS}><w:body>${body}` +
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="600" w:footer="600" w:gutter="0"/>' +
    '<w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>';
  const zip = new AdmZip();
  zip.addFile('[Content_Types].xml', Buffer.from(
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>', 'utf8'));
  zip.addFile('_rels/.rels', Buffer.from(
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>', 'utf8'));
  zip.addFile('word/document.xml', Buffer.from(document, 'utf8'));
  zip.addFile('word/styles.xml', Buffer.from(STYLES, 'utf8'));
  zip.addFile('word/_rels/document.xml.rels', Buffer.from(
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="${RT_STYLES}" Target="styles.xml"/>` +
    ctx.rels.join('') +
    '</Relationships>', 'utf8'));
  return zip.toBuffer();
}

if (process.argv[1] && process.argv[1].endsWith('md-to-docx.mjs')) {
  const files = process.argv.slice(2);
  const targets = files.length > 0 ? files : DEFAULT_FILES;
  let failed = 0;
  for (const file of targets) {
    // A source under .code0/docs keeps its Word copy beside itself. Anything else is a one-off
    // conversion and goes to docs/docx, which stays absent until something is actually written.
    const out = join(
      file.replace(/\\/g, '/').startsWith(CODE0_DIR) ? dirname(file) : OUT_DIR,
      `${basename(file).replace(/\.md$/, '')}.docx`
    );
    try {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, buildDocx(readFileSync(file, 'utf8')));
      console.log(`${file} -> ${out}`);
    } catch (err) {
      // Usually the .docx is open in Word; the other files still get written.
      failed += 1;
      console.error(`${file}: ${err.code ?? 'error'} (${out}) — close it in Word and re-run`);
    }
  }
  if (failed > 0) process.exitCode = 1;
}
