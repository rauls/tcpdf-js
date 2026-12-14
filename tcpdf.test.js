import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { TCPDF } from './tcpdf.js';

function inflatedContents(pdfBytes) {
  const raw = Buffer.from(pdfBytes).toString('latin1');
  const out = [];
  const re = /stream\n([\s\S]*?)\nendstream/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const data = Buffer.from(m[1], 'latin1');
    try { out.push(zlib.inflateSync(data).toString('latin1')); } catch { /* image/xmp */ }
  }
  return out.join('\n');
}

function checkXref(bytes) {
  const raw = Buffer.from(bytes).toString('latin1');
  const entries = [...raw.matchAll(/^(\d{10}) 00000 n /gm)].map((x) => Number(x[1]));
  assert.ok(entries.length > 5, 'xref entries present');
  entries.forEach((off, i) => {
    assert.ok(raw.startsWith(`${i + 1} 0 obj`, off), `xref offset for object ${i + 1} points at its header (got: ${raw.slice(off, off + 20)})`);
  });
}

test('basic document: text, metadata, valid xref', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setTitle('Hello Doc');
  pdf.setAuthor('Tester');
  pdf.setCreator('test-suite');
  pdf.setPrintHeader(false);
  pdf.setPrintFooter(false);
  pdf.AddPage();
  pdf.setFont('helvetica', '', 12);
  pdf.Cell(0, 10, 'Hello World', 0, 1, 'L');
  pdf.MultiCell(0, 0, 'A wrapped paragraph with several words in it for testing purposes today.', 0, 'L');
  pdf.Write(0, ' flowing text');
  pdf.Text(20, 80, 'Absolute');
  const bytes = pdf.getPDFData();
  const raw = Buffer.from(bytes).toString('latin1');
  assert.ok(raw.startsWith('%PDF-1.7'), 'PDF header');
  assert.ok(raw.trimEnd().endsWith('%%EOF'), 'EOF marker');
  assert.match(raw, /\/Title <FEFF00480065/); // UTF-16BE "Hello Doc"
  assert.match(raw, /\/Count 1/);
  checkXref(bytes);
  const content = inflatedContents(bytes);
  assert.match(content, /\(Hello World\) Tj/);
  assert.match(content, /\(A wrapped paragraph/);
  assert.match(content, /\(Absolute\) Tj/);
});

test('automatic page breaks and page geometry', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintHeader(false);
  pdf.setPrintFooter(false);
  pdf.AddPage();
  assert.ok(Math.abs(pdf.getPageWidth() - 210) < 0.01);
  assert.ok(Math.abs(pdf.getPageHeight() - 297) < 0.01);
  pdf.setFont('courier', '', 12);
  const long = Array.from({ length: 300 }, (_, i) => `Line${i}`).join('\n');
  pdf.Write(0, long, '', false, 'L', true);
  assert.ok(pdf.getNumPages() >= 2, `expected >= 2 pages, got ${pdf.getNumPages()}`);
  const bytes = pdf.getPDFData();
  assert.match(Buffer.from(bytes).toString('latin1'), new RegExp(`/Count ${pdf.getNumPages()}`));
  checkXref(bytes);
});

test('landscape page swaps dimensions', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.AddPage('L');
  assert.ok(Math.abs(pdf.getPageWidth() - 297) < 0.01);
  assert.ok(Math.abs(pdf.getPageHeight() - 210) < 0.01);
});

test('cursor movement and font metrics', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintHeader(false); pdf.setPrintFooter(false);
  pdf.setMargins(15, 27, 15);
  pdf.AddPage();
  pdf.setFont('courier', '', 12);
  // Courier: 600/1000 em per glyph -> 4 * 0.6 * 12pt = 28.8pt = 28.8/2.83465 mm
  assert.ok(Math.abs(pdf.GetStringWidth('MMMM') - (28.8 / (72 / 25.4))) < 0.05);
  assert.equal(pdf.GetNumChars('héllo'), 5);
  pdf.Cell(50, 10, 'x', 0, 1);
  assert.equal(pdf.GetX(), 15);
  assert.ok(Math.abs(pdf.GetY() - 37) < 0.01, `y after ln=1 cell: ${pdf.GetY()}`);
  pdf.setXY(40, 60);
  pdf.Cell(30, 10, 'y', 0, 0);
  assert.equal(pdf.GetX(), 70);
  // Courier 12: each char is 0.6*12pt = 2.54mm; 'one two three four' (18ch)
  // is ~45.7mm wide, so it needs 2 lines at 40mm and 1 at 190mm.
  assert.equal(pdf.getNumLines('one two three four', 40), 2);
  assert.equal(pdf.getNumLines('one two three four', 190), 1);
});

test('graphics: shapes, colours, transforms', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintHeader(false); pdf.setPrintFooter(false);
  pdf.AddPage();
  pdf.setFillColor(255, 0, 0);
  pdf.setDrawColor(0, 0, 255);
  pdf.setLineWidth(0.5);
  pdf.Rect(20, 20, 60, 30, 'DF');
  pdf.Line(20, 60, 90, 60);
  pdf.Circle(150, 40, 15, 0, 360, 'D');
  pdf.Polygon([120, 70, 170, 70, 145, 110], 'DF');
  pdf.StartTransform();
  pdf.Rotate(30, 100, 150);
  pdf.Rect(80, 140, 40, 20, 'D');
  pdf.StopTransform();
  pdf.setTextColor(0, 100, 0, 0); // CMYK green
  pdf.setFont('times', 'BI', 16);
  pdf.Cell(0, 10, 'Styled', 0, 1);
  const bytes = pdf.getPDFData();
  const content = inflatedContents(bytes);
  assert.match(content, /1 0 0 rg/, 'red fill operator');
  assert.match(content, /0 0 1 RG/, 'blue stroke operator');
  assert.match(content, /0 1 0 0 k/, 'CMYK text colour operator');
  assert.match(content, /\(Styled\) Tj/);
  assert.match(content, / m [0-9.]+ [0-9.]+ l /, 'polygon path');
  assert.match(content, / c /, 'curve operator from circle');
  checkXref(bytes);
});

test('default header/footer and subclass overrides', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setHeaderData('', 30, 'My Title', 'my string', [0, 0, 0], [0, 0, 0]);
  pdf.AddPage();
  pdf.Cell(0, 10, 'body', 0, 1);
  pdf.AddPage();
  pdf.Cell(0, 10, 'body2', 0, 1);
  let content = inflatedContents(pdf.getPDFData());
  assert.match(content, /\(My Title\) Tj/);
  assert.match(content, /\(my string\) Tj/);
  assert.match(content, /\(2 \/ 2\) Tj/, 'default footer page number');

  class MyPdf extends TCPDF {
    Header() {
      this.setFont('helvetica', 'B', 11);
      this.Cell(0, 8, `CustomHeader p${this.PageNo()}`, 0, 1, 'R');
    }
    Footer() {
      this.setFont('courier', '', 9);
      this.setXY(0, 280);
      this.Cell(0, 8, `Page ${this.PageNo()} of ${this.getAliasNbPages()}`, 0, 1, 'C');
    }
  }
  const pdf2 = new MyPdf();
  pdf2.AddPage(); pdf2.Cell(0, 10, 'a', 0, 1);
  pdf2.AddPage(); pdf2.Cell(0, 10, 'b', 0, 1);
  content = inflatedContents(pdf2.getPDFData());
  assert.match(content, /\(CustomHeader p1\) Tj/);
  assert.match(content, /\(CustomHeader p2\) Tj/);
  assert.match(content, /\(Page 2 of 2\) Tj/);
});

test('links, annotations, bookmarks', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintHeader(false); pdf.setPrintFooter(false);
  pdf.AddPage();
  pdf.setFont('helvetica', '', 12);
  pdf.Cell(0, 10, 'Click me', 0, 1, 'L', false, 'https://example.com/?a=1&b=2');
  pdf.Annotation(20, 40, 30, 10, 'A note');
  pdf.setBookmark('Chapter 1', 0);
  pdf.AddPage();
  pdf.setBookmark('Section 1.1', 1);
  const id = pdf.AddLink();
  pdf.setLink(id, 20, 1);
  pdf.Cell(0, 10, 'internal', 0, 1, 'L', false, id);
  const raw = Buffer.from(pdf.getPDFData()).toString('latin1');
  assert.match(raw, /\/URI \(https:\/\/example\.com\/\?a=1&b=2\)/);
  assert.match(raw, /\/Subtype \/Text/);
  assert.match(raw, /\/Type \/Outlines/);
  assert.match(raw, /\/Dest \[\d+ 0 R \/XYZ/);
  checkXref(pdf.getPDFData());
});

test('minimal HTML: bold/italic, breaks, links', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintHeader(false); pdf.setPrintFooter(false);
  pdf.AddPage();
  pdf.setFont('helvetica', '', 12);
  pdf.writeHTMLCell(0, 0, '', '', '<b>Bold</b> and <i>ital</i><br><a href="https://example.org">linked</a> end', 0, 1);
  const bytes = pdf.getPDFData();
  const content = inflatedContents(bytes);
  assert.match(content, /\(Bold\) Tj/);
  assert.match(content, /\(ital\) Tj/);
  assert.match(content, /\(linked\) Tj/);
  const raw = Buffer.from(bytes).toString('latin1');
  assert.match(raw, /\/URI \(https:\/\/example\.org\)/);
  assert.match(raw, /Helvetica-Bold/);
});

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    crc32.table = table;
  }
  let crc = 0xFFFFFFFF;
  for (const b of buf) crc = table[(crc ^ b) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function makePng(width, height) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit truecolour RGB
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    row[0] = 0; // filter: none
    for (let x = 0; x < width * 3; x++) row[1 + x] = (x * 37 + y * 61) & 0xFF;
    rows.push(row);
  }
  const idat = zlib.deflateSync(Buffer.concat(rows));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('PNG image embedding', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcpdf-js-'));
  const file = path.join(dir, 'dot.png');
  fs.writeFileSync(file, makePng(2, 2));
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintHeader(false); pdf.setPrintFooter(false);
  pdf.AddPage();
  pdf.Image(file, 20, 20, 20, 20);
  const bytes = pdf.getPDFData();
  const raw = Buffer.from(bytes).toString('latin1');
  assert.match(raw, /\/Subtype \/Image \/Width 2 \/Height 2/);
  assert.match(inflatedContents(bytes), /\/Im1 Do/);
  assert.ok(Math.abs(pdf.getImageRBX() - 40) < 0.01);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Output destinations', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintFooter(false);
  pdf.AddPage();
  pdf.Cell(0, 10, 'out', 0, 1);
  const strBytes = pdf.Output('ignored.pdf', 'S');
  assert.ok(Buffer.isBuffer(strBytes));
  assert.ok(strBytes.equals(pdf.getPDFData()));
  assert.equal(Buffer.from(pdf.Output('ignored.pdf', 'E'), 'base64').toString('latin1').startsWith('%PDF-'), true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcpdf-js-'));
  const file = path.join(dir, 'written.pdf');
  assert.equal(pdf.Output(file, 'F'), true);
  assert.ok(fs.readFileSync(file).equals(pdf.getPDFData()));
  assert.equal(pdf.getPDFFilename(), 'written.pdf');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('units: pt conversion', () => {
  const pdf = new TCPDF('P', 'pt', 'A4');
  assert.equal(pdf.getScaleFactor(), 1);
  pdf.AddPage();
  assert.ok(Math.abs(pdf.getPageWidth() - 595.28) < 1);
});

test('error handling', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  assert.throws(() => pdf.Cell(0, 10, 'no page'), /no page/);
  assert.throws(() => pdf.setProtection({}), /not implemented/);
  assert.throws(() => pdf.write1DBarcode('123', 'C128'), /not implemented/);
});

test('text shadow renders an offset copy', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintHeader(false); pdf.setPrintFooter(false);
  pdf.AddPage();
  pdf.setFont('helvetica', 'B', 20);
  pdf.setTextShadow({ enabled: true, depth_w: 0.5, depth_h: 0.5, color: [200, 200, 200], opacity: 1 });
  pdf.Cell(0, 12, 'Shadowed', 0, 1);
  const content = inflatedContents(pdf.getPDFData());
  const occurrences = content.split('(Shadowed) Tj').length - 1;
  assert.ok(occurrences >= 2, `expected shadow + main text, got ${occurrences}`);
});

test('MultiCell border/fill box is present and cursor ln modes', () => {
  const pdf = new TCPDF('P', 'mm', 'A4');
  pdf.setPrintHeader(false); pdf.setPrintFooter(false);
  pdf.setMargins(15, 20, 15);
  pdf.AddPage();
  pdf.setFillColor(240, 240, 240);
  pdf.setFont('helvetica', '', 11);
  const n = pdf.MultiCell(80, 0, 'boxed text one two three four five six seven eight', 1, 'L', true, 1);
  assert.ok(n >= 2);
  assert.equal(pdf.GetX(), 15);
  const content = inflatedContents(pdf.getPDFData());
  assert.match(content, / h f /, 'fill before border/text');
  // text drawn after the box ops in the stream
  assert.ok(content.indexOf(' h f') < content.indexOf('(boxed text'), 'fill precedes text');
});
