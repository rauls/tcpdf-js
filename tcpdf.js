//============================================================+
// File name    : tcpdf.js
// Description  : JavaScript (Node.js) core port of TCPDF
//                (see ../tcpdf.php, version 7.0.33)
// License      : GNU-LGPL v3 (https://www.gnu.org/copyleft/lesser.html)
//============================================================+
//
// A dependency-free core re-implementation of the legacy TCPDF
// public API for Node.js. It generates real PDF documents using
// the PDF Base-14 fonts (Helvetica, Times, Courier, Symbol,
// ZapfDingbats), classic xref tables and Flate-compressed
// content streams. It is NOT a transliteration of tcpdf.php:
// the PHP file delegates to the tc-lib-pdf engine, which has no
// JavaScript equivalent here, so this file implements the
// commonly used surface directly against the PDF specification.
//
// Covered: pages/margins/cursor, Cell/MultiCell/Write/Text,
// built-in fonts + metrics, RGB/gray/CMYK colors, line/rect/
// curve/ellipse/polygon shapes, transforms, JPEG/PNG images,
// header/footer (incl. subclass overrides), links, annotations,
// bookmarks/outlines, named destinations, document metadata,
// display mode, and Output()/getPDFData().
//
// Not covered (methods throw a descriptive Error): HTML is only
// minimally supported (writeHTML/writeHTMLCell strip unknown
// tags; b/i/u/a/br/p/li/h1-h6 handled); barcodes, AcroForm
// fields, signatures, encryption (setProtection), spot colors,
// gradients, templates, layers and page columns/TOC are not
// implemented. Only simple fonts in WinAnsiEncoding are used,
// so text outside Latin-1 falls back to '?' glyphs.

import fs from 'node:fs';
import zlib from 'node:zlib';

// ------------------------------------------------------------------
// Constants
// ------------------------------------------------------------------

const MM_PER_PT = 25.4 / 72;
const UNIT_TO_PT = { pt: 1, mm: 72 / 25.4, cm: 72 / 2.54, in: 72 };

// Page sizes in millimetres (portrait width x height).
export const PAGE_FORMATS_MM = {
  A0: [841, 1189], A1: [594, 841], A2: [420, 594], A3: [297, 420],
  A4: [210, 297], A5: [148, 210], A6: [105, 148], A7: [74, 105],
  B0: [1000, 1414], B1: [707, 1000], B2: [500, 707], B3: [353, 500],
  B4: [250, 353], B5: [176, 250], B6: [125, 176], B7: [88, 125],
  LETTER: [215.9, 279.4], LEGAL: [215.9, 355.6], LEDGER: [431.8, 279.4],
  TABLOID: [279.4, 431.8], EXECUTIVE: [184.2, 266.7], FOLIO: [210, 330],
  QUARTO: [215, 275], STATEMENT: [139.7, 215.9], '10X14': [254, 355.6],
};

const DEFAULT_LANG = {
  a_num_page: 'Page ',
  a_page: 'Page ',
  a_pages: '/',
  a_num_pages: '/',
  a_of: ' of ',
  page_measures: ['mm', 'cm', 'in'],
};

const NAMED_COLORS = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0],
  green: [0, 128, 0], blue: [0, 0, 255], yellow: [255, 255, 0],
  cyan: [0, 255, 255], magenta: [255, 0, 255], gray: [128, 128, 128],
  grey: [128, 128, 128], orange: [255, 165, 0], purple: [128, 0, 128],
};

// Character widths (units of 1/1000 em) for ASCII 32..126.
// Courier is monospaced: every glyph is 600.
const HELVETICA_W = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 222 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 500 722 500 500 500 334 260 334 584'.split(' ').map(Number);
const TIMES_W = '250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 476 500 278 278 500 278 778 500 500 500 333 389 278 500 500 500 722 500 500 444 480 200 480 541'.split(' ').map(Number);
const WIDTHS = { helvetica: HELVETICA_W, times: TIMES_W, courier: null };

const FONT_MAP = {
  helvetica: 'Helvetica', helv: 'Helvetica', arial: 'Helvetica', sans: 'Helvetica', sansserif: 'Helvetica',
  times: 'Times-Roman', timesroman: 'Times-Roman', serif: 'Times-Roman', cambria: 'Times-Roman', georgia: 'Times-Roman',
  courier: 'Courier', mono: 'Courier', monospaced: 'Courier',
  symbol: 'Symbol', zapfdingbats: 'ZapfDingbats', dingbats: 'ZapfDingbats',
};

// ------------------------------------------------------------------
// Small helpers
// ------------------------------------------------------------------

function fmt(n) {
  if (!Number.isFinite(n)) return '0';
  let s = (Math.round(n * 1000) / 1000).toFixed(3);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

function escXml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Windows-1252 substitutions for common characters outside Latin-1.
const CP1252 = new Map([
  [0x20AC, 0x80], [0x201A, 0x82], [0x0192, 0x83], [0x201E, 0x84], [0x2026, 0x85],
  [0x2020, 0x86], [0x2021, 0x87], [0x02C6, 0x88], [0x2030, 0x89], [0x0160, 0x8A],
  [0x2039, 0x8B], [0x0152, 0x8C], [0x017D, 0x8E], [0x2018, 0x91], [0x2019, 0x92],
  [0x201C, 0x93], [0x201D, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02DC, 0x98], [0x2122, 0x99], [0x0161, 0x9A], [0x203A, 0x9B], [0x0153, 0x9C],
  [0x017E, 0x9E], [0x0178, 0x9F],
]);

// Encode a JS string to a PDF literal string (Latin-1 byte chars).
function pdfText(str) {
  let out = '';
  for (const ch of String(str ?? '')) {
    let cp = ch.codePointAt(0);
    if (cp >= 0x80 && cp < 0xA0 && CP1252.has(cp)) cp = CP1252.get(cp);
    else if (cp === 0x2019 || cp === 0x2018) cp = cp === 0x2019 ? 0x92 : 0x91;
    if (cp >= 0x20 && cp <= 0x7E) {
      if ('\\()'.includes(ch)) out += '\\';
      out += ch;
    } else if (cp >= 0x80 && cp <= 0xFF) {
      out += '\\' + cp.toString(8).padStart(3, '0');
    } else if (cp >= 0xA0 && cp <= 0xFF) {
      out += ch;
    } else {
      out += '?';
    }
  }
  return out;
}

// PDF UTF-16BE hex string for document-info / outline titles.
function pdfUtf16Hex(str) {
  const s = String(str ?? '');
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0');
  return '<' + hex.toUpperCase() + '>';
}

function pdfDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

function toDate(v) {
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v < 1e11 ? v * 1000 : v);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

// Matrix helpers. PDF matrices use the row-vector convention:
// x' = a*x + c*y + e ; y' = b*x + d*y + f
const IDENTITY = [1, 0, 0, 1, 0, 0];
function matApply(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
// Returns the matrix that applies m first, then n.
function matMul(m, n) {
  return [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function fontGroup(family) {
  const f = String(family ?? '').toLowerCase();
  if (f.includes('times') || f.includes('serif') && !f.includes('sans')) return 'times';
  if (f.includes('courier') || f.includes('mono')) return 'courier';
  return 'helvetica';
}

function base14Name(family, style) {
  const fam = String(family ?? 'helvetica').toLowerCase().replace(/[^a-z0-9]/g, '');
  let base = FONT_MAP[fam] || null;
  if (!base) {
    const g = fontGroup(fam);
    base = g === 'times' ? 'Times-Roman' : g === 'courier' ? 'Courier' : 'Helvetica';
  }
  const st = String(style ?? '').toUpperCase();
  const bold = st.includes('B');
  const ital = st.includes('I');
  if (base === 'Helvetica') return bold && ital ? 'Helvetica-BoldOblique' : bold ? 'Helvetica-Bold' : ital ? 'Helvetica-Oblique' : 'Helvetica';
  if (base === 'Times-Roman') return bold && ital ? 'Times-BoldItalic' : bold ? 'Times-Bold' : ital ? 'Times-Italic' : 'Times-Roman';
  if (base === 'Courier') return bold && ital ? 'Courier-BoldOblique' : bold ? 'Courier-Bold' : ital ? 'Courier-Oblique' : 'Courier';
  return base;
}

function charWidth1000(ch, group) {
  if (group === 'courier') return 600;
  const table = WIDTHS[group] || HELVETICA_W;
  let c = ch;
  const cp = c.codePointAt(0);
  if (cp > 126) {
    // Approximate accented / non-ASCII letters by their base letter.
    const stripped = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (stripped && stripped.codePointAt(0) >= 32 && stripped.codePointAt(0) <= 126) c = stripped[0];
    else return 556;
  }
  const idx = c.codePointAt(0) - 32;
  return table[idx] ?? 556;
}

function notImplemented(what) {
  throw new Error(`TCPDF.js: ${what} is not implemented in the JavaScript core port`);
}

// ------------------------------------------------------------------
// PNG decoding (8/16-bit, non-interlaced, colour types 0/2/3/4/6)
// ------------------------------------------------------------------

function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504E47) throw new Error('TCPDF.js: not a PNG file');
  let off = 8;
  let ihdr = null; let plte = null; const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'PLTE') plte = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (!ihdr) throw new Error('TCPDF.js: invalid PNG (no IHDR)');
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  const interlace = ihdr[12];
  if (interlace !== 0) throw new Error('TCPDF.js: interlaced PNG images are not supported');
  if (bitDepth !== 8 && bitDepth !== 16) throw new Error('TCPDF.js: PNG bit depth other than 8/16 is not supported');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`TCPDF.js: unsupported PNG colour type ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bytesPerSample = bitDepth / 8;
  const bpp = Math.max(1, Math.round(channels * bytesPerSample));
  const rowBytes = width * channels * bytesPerSample;
  const rows = [];
  let prev = new Uint8Array(rowBytes);
  let pos = 0;
  const paeth = (a, b, c) => {
    const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const row = new Uint8Array(rowBytes);
    for (let i = 0; i < rowBytes; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = raw[pos++];
      if (filter === 1) v = (v + a) & 0xFF;
      else if (filter === 2) v = (v + b) & 0xFF;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xFF;
      else if (filter === 4) v = (v + paeth(a, b, c)) & 0xFF;
      row[i] = v;
    }
    rows.push(row);
    prev = row;
  }

  const hasAlpha = colorType === 4 || colorType === 6;
  const pixels = Buffer.alloc(width * height * (colorType === 2 || colorType === 6 ? 3 : colorType === 3 ? 0 : 1));
  const alpha = hasAlpha ? Buffer.alloc(width * height) : null;
  let p = 0;
  for (let y = 0; y < height; y++) {
    const row = rows[y];
    const sample = (i) => (bitDepth === 16 ? row[i * 2] : row[i]);
    for (let x = 0; x < width; x++) {
      if (colorType === 0) pixels[p++] = sample(x);
      else if (colorType === 2) { pixels[p++] = sample(x * 3); pixels[p++] = sample(x * 3 + 1); pixels[p++] = sample(x * 3 + 2); }
      else if (colorType === 3) {
        const idx = sample(x);
        pixels[p++] = plte ? plte[idx * 3] ?? 0 : 0;
        pixels[p++] = plte ? plte[idx * 3 + 1] ?? 0 : 0;
        pixels[p++] = plte ? plte[idx * 3 + 2] ?? 0 : 0;
      } else if (colorType === 4) {
        pixels[p++] = sample(x * 2);
        if (alpha) alpha[y * width + x] = sample(x * 2 + 1);
      } else if (colorType === 6) {
        pixels[p++] = sample(x * 4); pixels[p++] = sample(x * 4 + 1); pixels[p++] = sample(x * 4 + 2);
        if (alpha) alpha[y * width + x] = sample(x * 4 + 3);
      }
    }
  }
  const gray = colorType === 0 || colorType === 4;
  return { width, height, colorSpace: gray ? 'DeviceGray' : 'DeviceRGB', bits: 8, data: pixels, alpha };
}

function jpegInfo(buf) {
  let off = 2;
  while (off + 9 < buf.length) {
    if (buf[off] !== 0xFF) { off++; continue; }
    const marker = buf[off + 1];
    if (marker === 0xD8 || marker === 0xD9 || (marker >= 0xD0 && marker <= 0xD7)) { off += 2; continue; }
    const len = buf.readUInt16BE(off + 2);
    if ((marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7) ||
        (marker >= 0xC9 && marker <= 0xCB) || (marker >= 0xCD && marker <= 0xCF)) {
      const height = buf.readUInt16BE(off + 5);
      const width = buf.readUInt16BE(off + 7);
      const comps = buf[off + 9];
      return { width, height, components: comps };
    }
    off += 2 + len;
  }
  throw new Error('TCPDF.js: could not parse JPEG dimensions');
}

// ------------------------------------------------------------------
// TCPDF class
// ------------------------------------------------------------------

export class TCPDF {
  // Document / engine state
  _unit = 'mm';
  _kratio = 72 / 25.4;
  _pdfamode = '';
  _deforientation = 'P';
  _defformat = 'A4';
  _curorientation = 'P';
  _curformat = 'A4';
  _pages = [];
  _pageIdx = -1;
  _docstate = 0; // 0 new, 1 open, 2 paged, 3 closed
  _closed = false;
  _built = null;
  _decorated = false;
  _decorating = false;
  _decoratePageNo = null;

  // Margins / cursor
  _lmargin = 10; _tmargin = 10; _rmargin = 10; _bmargin = 20;
  _origLmargin = 10; _origRmargin = 10;
  _autopagebreak = true;
  _x = 0; _y = 0; _lasth = 0;
  _cellheightratio = 1.25;
  _cellpadding = { L: 0, T: 0, R: 0, B: 0 };
  _cellmargin = { L: 0, T: 0, R: 0, B: 0 };
  _imgscale = 96 / 72;
  _imgrbx = 0; _imgrby = 0;
  _headermargin = 5; _footermargin = 10;
  _printheader = true; _printfooter = true;
  _startingPage = 1;

  // Font state
  _fontfamily = 'helvetica';
  _fontstyle = '';
  _fontdecor = { U: false, D: false, O: false };
  _fontsizept = 12;
  _monospacedfont = 'courier';
  _fontspacing = 0;
  _fontstretching = 100;
  _fontsubsetting = true;
  _textshadow = null;

  // Colour state: {space:'g'|'rgb'|'cmyk', vals:[0..1]}
  _textcolor = { space: 'rgb', vals: [0, 0, 0] };
  _drawcolor = { space: 'rgb', vals: [0, 0, 0] };
  _fillcolor = { space: 'rgb', vals: [1, 1, 1] };
  _linewidth = 0.2;
  _linestyle = {}; // {width(user), cap, join, dash:[pt...], phase, colorObj|null}
  _alpha = { stroking: 1, nonstroking: 1, bm: 'Normal', ais: false };
  _alphaSet = false;
  _overprint = { stroking: false, nonstroking: false, mode: 0 };

  // Document info
  _title = ''; _subject = ''; _author = ''; _keywords = ''; _creator = ''; _producer = 'TCPDF-JS';
  _creation = null; _modification = null;
  _extraXmp = '';
  _lang = { ...DEFAULT_LANG };
  _rtl = false; _tmprtl = false;

  _headerdata = { logo: '', logo_width: 30, title: '', string: '', text_color: [0, 0, 0], line_color: [0, 0, 0] };
  _footerdata = { text_color: [0, 0, 0], line_color: [0, 0, 0] };
  _headerfont = ['helvetica', '', 12];
  _footerfont = ['helvetica', '', 12];

  _compress = true;
  _pdfversion = '1.7';
  _displaymode = { zoom: 'fullwidth', layout: 'SinglePage', mode: 'UseNone' };
  _viewerpreferences = {};

  // Registries (object numbers allocated eagerly)
  _objects = [];
  _fonts = new Map(); // base14 -> {key, num, name}
  _fontSeq = 0;
  _images = []; // {key,num,width,height,colorSpace,bits,filter,data,extra,smaskNum}
  _extgstates = new Map(); // key json -> {key,num,dict}
  _bookmarks = []; // {title,level,pageIdx,y}
  _destinations = new Map();
  _linkSeq = 0;
  _internalLinks = new Map(); // id -> {pageIdx,y}
  _spotcolors = {};
  _lastOutputName = '';
  _htmllinkcolor = [0, 0, 255];
  _htmllinkstyle = 'U';

  // Transform state: PDF-space matrix applied after the
  // user->PDF (top-left -> bottom-left) conversion.
  _ctm = [...IDENTITY];
  _ctmStack = [];

  constructor(orientation = 'P', unit = 'mm', format = 'A4', unicode = true, encoding = 'UTF-8', diskcache = false, pdfa = false) {
    void unicode; void encoding; void diskcache;
    this._pdfamode = pdfa && Number(pdfa) > 0 ? String(pdfa) : '';
    this._deforientation = this._normalizeOrientation(orientation);
    this._curorientation = this._deforientation;
    this._defformat = format ?? 'A4';
    this._curformat = this._defformat;
    this._setUnit(unit);
    const margin = 28.35 / this._kratio;
    this.setMargins(margin, margin);
    this._origLmargin = this._lmargin;
    this._origRmargin = this._rmargin;
    this.setCellPaddings(margin / 10, 0, margin / 10, 0);
    this.setCellMargins(0, 0, 0, 0);
    this._linewidth = 0.57 / this._kratio;
    this.setAutoPageBreak(true, 2 * margin);
    this.setImageScale(96 / 72);
    this._headermargin = 5; this._footermargin = 10;
    this.setFont('helvetica', '', 12);
    this._headerfont = ['helvetica', '', 12];
    this._footerfont = ['helvetica', '', 12];
    this._docstate = 1;
  }

  // Legacy protected-property accessors used by subclasses.
  get lMargin() { return this._lmargin; }
  set lMargin(v) { this._lmargin = Number(v); }
  get tMargin() { return this._tmargin; }
  set tMargin(v) { this._tmargin = Number(v); }
  get rMargin() { return this._rmargin; }
  set rMargin(v) { this._rmargin = Number(v); }
  get bMargin() { return this._bmargin; }
  set bMargin(v) { this._bmargin = Number(v); }
  get AutoPageBreak() { return this._autopagebreak; }
  get x() { return this._x; }
  set x(v) { this._x = Number(v); }
  get y() { return this._y; }
  set y(v) { this._y = Number(v); }
  get w() { return this.getPageWidth(); }
  get h() { return this.getPageHeight(); }
  get k() { return this._kratio; }
  get page() { return this.getPage(); }
  get lasth() { return this._lasth; }
  set lasth(v) { this._lasth = Number(v); }
  get FontFamily() { return this._fontfamily; }
  get FontStyle() { return this._fontstyle; }
  get FontSizePt() { return this._fontsizept; }
  get FontSize() { return this.getFontSize(); }
  get l() { return this._lang; }
  get header_margin() { return this._headermargin; }
  get footer_margin() { return this._footermargin; }
  get print_header() { return this._printheader; }
  get print_footer() { return this._printfooter; }
  get rtl() { return this._rtl; }
  get img_rb_x() { return this._imgrbx; }
  get img_rb_y() { return this._imgrby; }
  get imgscale() { return this._imgscale; }
  get original_lMargin() { return this._origLmargin; }
  get original_rMargin() { return this._origRmargin; }

  // --------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------

  _normalizeOrientation(o) {
    const v = String(o ?? '').toUpperCase().slice(0, 1);
    return v === 'L' ? 'L' : 'P';
  }

  _setUnit(unit) {
    const u = String(unit ?? 'mm').toLowerCase().trim() || 'mm';
    if (!(u in UNIT_TO_PT)) throw new Error(`TCPDF.js: unsupported unit '${unit}' (use pt, mm, cm or in)`);
    this._unit = u;
    this._kratio = UNIT_TO_PT[u];
  }

  setPageUnit(unit) {
    if (this._pages.length > 0) this.Error('TCPDF.js: setPageUnit() is only valid before the first page');
    const oldK = this._kratio;
    this._setUnit(unit);
    const f = oldK / this._kratio;
    this._lmargin *= f; this._tmargin *= f; this._rmargin *= f; this._bmargin *= f;
    this._origLmargin *= f; this._origRmargin *= f; this._linewidth *= f;
    for (const k of ['L', 'T', 'R', 'B']) { this._cellpadding[k] *= f; this._cellmargin[k] *= f; }
  }

  _alloc() {
    this._objects.push(null);
    return this._objects.length;
  }

  _setObj(num, content) { this._objects[num - 1] = content; }

  _fontResource(base14) {
    let f = this._fonts.get(base14);
    if (!f) {
      this._fontSeq++;
      f = { key: `F${this._fontSeq}`, num: this._alloc(), name: base14 };
      this._fonts.set(base14, f);
    }
    return f;
  }

  _currentFontResource() {
    return this._fontResource(base14Name(this._fontfamily, this._fontstyle.replace(/[UDO]/g, '')));
  }

  _page() {
    if (this._pageIdx < 0 || !this._pages[this._pageIdx]) {
      this.Error('Unable to print: no page has been started (call AddPage() first)');
    }
    return this._pages[this._pageIdx];
  }

  _emit(str) {
    if (this._closed && !this._decorating) this.Error('Document is closed');
    this._page().content.push(str);
  }

  _pt(user) { return Number(user) * this._kratio; }

  // User (top-left origin) point -> PDF point, with current transform.
  _pp(xUser, yUser) {
    const page = this._pages[this._pageIdx] || { hPt: this.getPageHeight() * this._kratio };
    const px = this._pt(xUser);
    const py = page.hPt - this._pt(yUser);
    return matApply(this._ctm, px, py);
  }

  _colorOp(color, stroke) {
    const v = color.vals.map(fmt).join(' ');
    if (color.space === 'g') return `${v} ${stroke ? 'G' : 'g'}`;
    if (color.space === 'cmyk') return `${v} ${stroke ? 'K' : 'k'}`;
    return `${v} ${stroke ? 'RG' : 'rg'}`;
  }

  _parseColorArgs(col1, col2 = -1, col3 = -1, col4 = -1) {
    if (Array.isArray(col1)) return this._colorFromArray(col1);
    if (typeof col1 === 'string' && NAMED_COLORS[col1.toLowerCase()]) {
      return this._colorFromArray(NAMED_COLORS[col1.toLowerCase()]);
    }
    const c1 = Number(col1) || 0;
    if (col2 === -1 && col3 === -1 && col4 === -1) {
      return { space: 'g', vals: [Math.min(1, Math.max(0, c1 / 255))] };
    }
    if (Number(col4) !== -1) {
      return { space: 'cmyk', vals: [c1, Number(col2) || 0, Number(col3) || 0, Number(col4) || 0].map((v) => Math.min(1, Math.max(0, v / 100))) };
    }
    return { space: 'rgb', vals: [c1, Number(col2) || 0, Number(col3) || 0].map((v) => Math.min(1, Math.max(0, v / 255))) };
  }

  _colorFromArray(arr) {
    const a = [...arr];
    if (a.length >= 5) a.splice(4); // drop legacy spot-colour name
    if (a.length === 1) {
      const v = Number(a[0]) || 0;
      return { space: 'g', vals: [v > 1 ? v / 255 : v] };
    }
    if (a.length === 2) return { space: 'g', vals: [(Number(a[0]) || 0) / 255] };
    if (a.length === 3) return { space: 'rgb', vals: a.map((v) => Math.min(1, Math.max(0, (Number(v) || 0) / 255))) };
    if (a.length >= 4) return { space: 'cmyk', vals: a.slice(0, 4).map((v) => Math.min(1, Math.max(0, (Number(v) || 0) / 100))) };
    return { space: 'rgb', vals: [0, 0, 0] };
  }

  _legacyComponents(color) {
    if (color.space === 'g') return [Math.round(color.vals[0] * 255)];
    if (color.space === 'rgb') return color.vals.map((v) => Math.round(v * 255));
    return color.vals.map((v) => Math.round(v * 100));
  }

  _lineOps(styleOverride) {
    const st = styleOverride || this._linestyle;
    const widthUser = st.width !== undefined ? st.width : this._linewidth;
    const color = st.colorObj || this._drawcolor;
    let ops = `${this._colorOp(color, true)} ${fmt(this._pt(widthUser))} w`;
    const cap = st.cap !== undefined ? st.cap : 0;
    const join = st.join !== undefined ? st.join : 0;
    ops += ` ${cap} J ${join} j`;
    if (Array.isArray(st.dash) && st.dash.length) {
      ops += ` [${st.dash.map((d) => fmt(this._pt(d))).join(' ')}] ${fmt(this._pt(st.phase ?? 0))} d`;
    } else {
      ops += ' [] 0 d';
    }
    return ops;
  }

  _styleToLineStyle(style) {
    // Legacy line-style array: width, cap, join, dash, phase, color.
    if (!style || typeof style !== 'object' || Array.isArray(style)) return null;
    const out = {};
    if (style.width !== undefined) out.width = Number(style.width);
    if (style.cap !== undefined) out.cap = Number(style.cap);
    if (style.join !== undefined) out.join = Number(style.join);
    if (style.phase !== undefined) out.phase = Number(style.phase);
    if (style.color !== undefined) out.colorObj = this._colorFromArray(style.color);
    const dash = style.dash;
    if (Array.isArray(dash) && dash.length) out.dash = dash.map(Number);
    else if (typeof dash === 'number' && dash > 0) out.dash = [dash, dash];
    return Object.keys(out).length ? out : null;
  }

  _path(ops, mode, styleOverride, fillColor) {
    // mode: '', 'D' stroke, 'F' fill, 'DF'/'B' both, 'f' fill only
    const m = String(mode ?? '').toUpperCase();
    const fill = fillColor || this._fillcolor;
    let head = '';
    let paint = 'S';
    if (m.includes('F') || m === 'B') { head += `${this._colorOp(fill, false)} `; }
    if (m.includes('D') || m === '' || m === 'S') { head += `${this._lineOps(styleOverride)} `; }
    if (m === 'F') paint = 'f';
    else if (m.includes('F') && (m.includes('D') || m === 'B')) paint = 'B';
    else if (m.includes('F')) paint = 'f';
    else paint = 'S';
    if (m === 'B*') paint = 'b*';
    return `${head}${ops} ${paint}`;
  }

  _moveTo(x, y) { const [px, py] = this._pp(x, y); return `${fmt(px)} ${fmt(py)} m`; }
  _lineTo(x, y) { const [px, py] = this._pp(x, y); return `${fmt(px)} ${fmt(py)} l`; }
  _curveTo(x1, y1, x2, y2, x3, y3) {
    const a = this._pp(x1, y1); const b = this._pp(x2, y2); const c = this._pp(x3, y3);
    return `${fmt(a[0])} ${fmt(a[1])} ${fmt(b[0])} ${fmt(b[1])} ${fmt(c[0])} ${fmt(c[1])} c`;
  }

  _arcOps(cx, cy, rx, ry, angleDeg, startDeg, endDeg) {
    // Angles in degrees, measured clockwise from 3 o'clock in
    // user space (y down). Produces cubic Bezier segments.
    const rot = (angleDeg * Math.PI) / 180;
    const cosR = Math.cos(rot); const sinR = Math.sin(rot);
    const pt = (deg) => {
      const t = (deg * Math.PI) / 180;
      const ex = rx * Math.cos(t); const ey = ry * Math.sin(t);
      return [cx + ex * cosR - ey * sinR, cy + ex * sinR + ey * cosR];
    };
    let start = startDeg; let end = endDeg;
    if (end <= start) end += 360;
    const ops = [];
    const [sx, sy] = pt(start);
    ops.push(this._moveTo(sx, sy));
    for (let a = start; a < end - 1e-9; a += 90) {
      const a1 = Math.min(a + 90, end);
      const delta = ((a1 - a) * Math.PI) / 180;
      const k = (4 / 3) * Math.tan(delta / 4);
      const p0 = pt(a); const p3 = pt(a1);
      const p1d = pt(a); const p2d = pt(a1);
      // Derivatives in the unrotated ellipse frame, then rotate.
      const t0 = (a * Math.PI) / 180; const t1 = (a1 * Math.PI) / 180;
      const d0 = [-rx * Math.sin(t0), ry * Math.cos(t0)];
      const d1 = [-rx * Math.sin(t1), ry * Math.cos(t1)];
      const rotV = (v) => [v[0] * cosR - v[1] * sinR, v[0] * sinR + v[1] * cosR];
      const rd0 = rotV(d0); const rd1 = rotV(d1);
      void p1d; void p2d;
      const c1 = [p0[0] + k * rd0[0], p0[1] + k * rd0[1]];
      const c2 = [p3[0] - k * rd1[0], p3[1] - k * rd1[1]];
      ops.push(this._curveTo(c1[0], c1[1], c2[0], c2[1], p3[0], p3[1]));
    }
    return ops.join(' ');
  }

  _extGState(params) {
    const key = JSON.stringify(params);
    let g = this._extgstates.get(key);
    if (!g) {
      this._fontSeq++; // share the sequence so keys stay unique-ish
      const seq = this._extgstates.size + 1;
      g = { key: `GS${seq}`, num: this._alloc(), dict: params };
      this._extgstates.set(key, g);
    }
    return g;
  }

  _gsOp(params) { return `/${this._extGState(params).key} gs`; }

  _applyAlphaOps() {
    // Always spell out CA/ca so applying this state also resets a
    // previously applied alpha on the same page.
    const a = this._alpha;
    const params = { CA: a.stroking, ca: a.nonstroking };
    if (a.bm && a.bm !== 'Normal') params.BM = `/${a.bm}`;
    if (a.ais) params.AIS = true;
    return this._gsOp(params);
  }

  _resetAlphaOps() { return this._gsOp({ CA: 1, ca: 1 }); }

  // --------------------------------------------------------------
  // Lifecycle / document state
  // --------------------------------------------------------------

  Error(msg) { throw new Error(String(msg)); }

  Open() { if (!this._pages.length) this._docstate = 1; }

  Close() {
    this._buildPdf();
    this._docstate = 3;
    this._closed = true;
  }

  setPageOrientation(orientation, autopagebreak = null, bottommargin = null) {
    this._deforientation = this._normalizeOrientation(orientation);
    this._curorientation = this._deforientation;
    if (autopagebreak !== null && autopagebreak !== undefined) this.setAutoPageBreak(autopagebreak, bottommargin ?? this._bmargin);
    else if (bottommargin !== null && bottommargin !== undefined) this._bmargin = Number(bottommargin);
  }

  setSpacesRE(_re = '/[^\\S\\xa0]/') { /* stored for API parity */ this._spacesre = _re; }

  setRTL(enable, resetx = true) {
    this._rtl = !!enable;
    if (resetx) this._x = this._rtl ? this.getPageWidth() - this._rmargin : this._lmargin;
  }

  getRTL() { return this._rtl; }
  setTempRTL(mode) { this._tmprtl = mode; }
  isRTLTextDir() { return this._tmprtl === 'R' || this._rtl; }

  setLastH(h) { this._lasth = Number(h) || 0; }
  getLastH() { return this._lasth; }
  resetLastH() { this._lasth = 0; }

  getCellHeight(fontsize, padding = true) {
    const fsUser = Number(fontsize) || this.getFontSize();
    let h = fsUser * this._cellheightratio;
    if (padding) h += this._cellpadding.T + this._cellpadding.B;
    return h;
  }

  setImageScale(scale) { this._imgscale = Number(scale) || 1; }
  getImageScale() { return this._imgscale; }

  getPageDimensions(pagenum = null) {
    const p = this._pageRecord(pagenum);
    const dims = p || this._defaultPageDims();
    return {
      w: dims.wPt / this._kratio,
      h: dims.hPt / this._kratio,
      wk: dims.wPt / this._kratio,
      hk: dims.hPt / this._kratio,
      tm: this._tmargin, bm: this._bmargin,
      lm: this._lmargin, rm: this._rmargin,
      pb: this._autopagebreak,
      or: p ? p.orientation : this._curorientation,
      olm: this._origLmargin, orm: this._origRmargin,
    };
  }

  _pageRecord(pagenum) {
    if (pagenum === null || pagenum === undefined) return this._pages[this._pageIdx] || null;
    return this._pages[Number(pagenum) - 1] || null;
  }

  _formatDims(format) {
    if (Array.isArray(format) && format.length >= 2) {
      return { wPt: this._pt(Number(format[0]) || 0), hPt: this._pt(Number(format[1]) || 0) };
    }
    const key = String(format ?? 'A4').toUpperCase();
    const mm = PAGE_FORMATS_MM[key] || PAGE_FORMATS_MM.A4;
    return { wPt: (mm[0] / MM_PER_PT), hPt: (mm[1] / MM_PER_PT) };
  }

  _defaultPageDims() {
    const d = this._formatDims(this._curformat);
    let { wPt, hPt } = d;
    if (this._curorientation === 'L' && wPt < hPt) [wPt, hPt] = [hPt, wPt];
    if (this._curorientation === 'P' && wPt > hPt) [wPt, hPt] = [hPt, wPt];
    return { wPt, hPt };
  }

  getPageWidth(pagenum = null) {
    const p = this._pageRecord(pagenum);
    if (!p && pagenum === null && this._pages.length === 0) return this._defaultPageDims().wPt / this._kratio;
    if (!p) return 0;
    return p.wPt / this._kratio;
  }

  getPageHeight(pagenum = null) {
    const p = this._pageRecord(pagenum);
    if (!p && pagenum === null && this._pages.length === 0) return this._defaultPageDims().hPt / this._kratio;
    if (!p) return 0;
    return p.hPt / this._kratio;
  }

  getBreakMargin(pagenum = null) {
    const p = this._pageRecord(pagenum);
    return p ? this._bmargin : this._bmargin;
  }

  getScaleFactor() { return this._kratio; }

  setMargins(left, top, right = null, keepmargins = false) {
    this._lmargin = Number(left) || 0;
    this._tmargin = Number(top) || 0;
    if (right !== null && right !== undefined && right !== '') this._rmargin = Number(right);
    if (!keepmargins && this._pages.length) { /* cursor reset happens on AddPage */ }
  }

  setLeftMargin(margin) { this._lmargin = Number(margin) || 0; }
  setTopMargin(margin) { this._tmargin = Number(margin) || 0; }
  setRightMargin(margin) { this._rmargin = Number(margin) || 0; }
  getMargins() { return { L: this._lmargin, T: this._tmargin, R: this._rmargin, B: this._bmargin }; }
  getOriginalMargins() { return { L: this._origLmargin, T: this._tmargin, R: this._origRmargin, B: this._bmargin }; }

  setCellPadding(pad) {
    const p = Number(pad) || 0;
    this._cellpadding = { L: p, T: p, R: p, B: p };
  }

  setCellPaddings(left = null, top = null, right = null, bottom = null) {
    if (left !== null && left !== undefined && left !== '') this._cellpadding.L = Number(left);
    if (top !== null && top !== undefined && top !== '') this._cellpadding.T = Number(top);
    if (right !== null && right !== undefined && right !== '') this._cellpadding.R = Number(right);
    if (bottom !== null && bottom !== undefined && bottom !== '') this._cellpadding.B = Number(bottom);
  }
  getCellPaddings() { return { ...this._cellpadding }; }

  setCellMargins(left = null, top = null, right = null, bottom = null) {
    if (left !== null && left !== undefined && left !== '') this._cellmargin.L = Number(left);
    if (top !== null && top !== undefined && top !== '') this._cellmargin.T = Number(top);
    if (right !== null && right !== undefined && right !== '') this._cellmargin.R = Number(right);
    if (bottom !== null && bottom !== undefined && bottom !== '') this._cellmargin.B = Number(bottom);
  }
  getCellMargins() { return { ...this._cellmargin }; }

  setAutoPageBreak(auto, margin = 0) {
    this._autopagebreak = !!auto;
    if (Number(margin) > 0) this._bmargin = Number(margin);
    else if (auto && margin === 0 && this._bmargin === 0) this._bmargin = 2 * (28.35 / this._kratio);
  }
  getAutoPageBreak() { return this._autopagebreak; }

  setDisplayMode(zoom, layout = 'SinglePage', mode = 'UseNone') {
    this._displaymode = { zoom, layout, mode };
  }
  setCompression(compress = true) { this._compress = !!compress; }
  setSRGBmode(_mode = false) { /* accepted for API parity */ }
  setDocInfoUnicode(_unicode = true) { /* PDF info always UTF-16BE here */ }
  setTitle(title) { this._title = String(title ?? ''); }
  setSubject(subject) { this._subject = String(subject ?? ''); }
  setAuthor(author) { this._author = String(author ?? ''); }
  setKeywords(keywords) { this._keywords = String(keywords ?? ''); }
  setCreator(creator) { this._creator = String(creator ?? ''); }
  setAllowLocalFiles(_allow) { /* Node reads local files given by the caller */ }

  setPDFVersion(version = '1.7') {
    const v = String(version);
    if (/^1\.[0-9]$/.test(v) || v === '2.0') this._pdfversion = v;
  }
  setViewerPreferences(preferences) {
    if (preferences && typeof preferences === 'object') this._viewerpreferences = { ...preferences };
  }

  // --------------------------------------------------------------
  // Pages
  // --------------------------------------------------------------

  AddPage(orientation = '', format = '', keepmargins = false, tocpage = false) {
    void tocpage;
    if (this._closed) this.Error('Document is closed');
    const ori = orientation === '' || orientation === null || orientation === undefined
      ? this._curorientation : this._normalizeOrientation(orientation);
    const fmt = format === '' || format === null || format === undefined ? this._curformat : format;
    this._curorientation = ori;
    this._curformat = fmt;
    let { wPt, hPt } = this._formatDims(fmt);
    if (ori === 'L' && wPt < hPt) [wPt, hPt] = [hPt, wPt];
    if (ori === 'P' && wPt > hPt) [wPt, hPt] = [hPt, wPt];
    const page = {
      wPt, hPt, orientation: ori, format: fmt,
      content: [], annots: [],
      printHeader: this._printheader, printFooter: this._printfooter,
    };
    this._pages.push(page);
    this._pageIdx = this._pages.length - 1;
    this._docstate = 2;
    this._x = this._rtl ? this.getPageWidth() - this._rmargin : this._lmargin;
    if (!keepmargins) this._y = this._tmargin;
    this._lasth = 0;
    return this.getPage();
  }

  startPage(orientation = '', format = '', tocpage = false) { return this.AddPage(orientation, format, false, tocpage); }
  endPage(tocpage = false) { void tocpage; /* footers are rendered at close */ }
  addTOCPage(orientation = '', format = '', keepmargins = false) { return this.AddPage(orientation, format, keepmargins, true); }
  endTOCPage() { /* no-op in the core port */ }

  setPageMark() { /* content mark: accepted, nothing emitted */ }

  setPage(pnum, resetmargins = false) {
    const idx = Number(pnum) - 1;
    if (idx < 0 || idx >= this._pages.length) this.Error(`TCPDF.js: page ${pnum} does not exist`);
    this._pageIdx = idx;
    if (resetmargins) { this._x = this._lmargin; this._y = this._tmargin; }
  }

  lastPage(resetmargins = false) {
    if (!this._pages.length) return;
    this.setPage(this._pages.length, resetmargins);
  }

  getPage() { return this._pageIdx + 1; }
  getNumPages() { return this._pages.length; }

  PageNo() {
    const idx = this._decoratePageNo !== null && this._decoratePageNo !== undefined
      ? this._decoratePageNo : this._pageIdx;
    return idx + this._startingPage;
  }
  PageNoFormatted() { return String(this.PageNo()); }

  deletePage(pnum) {
    const idx = (pnum === undefined || pnum === null ? this._pageIdx : Number(pnum) - 1);
    if (idx < 0 || idx >= this._pages.length || this._pages.length <= 1) return false;
    this._pages.splice(idx, 1);
    this._pageIdx = Math.min(this._pageIdx, this._pages.length - 1);
    return true;
  }

  copyPage(pagenum = -1) {
    const srcIdx = pagenum === -1 || pagenum === null || pagenum === undefined ? this._pageIdx : Number(pagenum) - 1;
    const src = this._pages[srcIdx];
    if (!src) return;
    const clone = {
      ...src,
      content: [...src.content],
      annots: src.annots.map((a) => ({ ...a, objNum: this._alloc() })),
      printHeader: src.printHeader, printFooter: src.printFooter,
    };
    this._pages.splice(srcIdx + 1, 0, clone);
    this._pageIdx = srcIdx + 1;
  }

  movePage(from, to) {
    const f = Number(from) - 1; const t = Number(to) - 1;
    if (f < 0 || t < 0 || f >= this._pages.length || t >= this._pages.length) return;
    const [page] = this._pages.splice(f, 1);
    this._pages.splice(t, 0, page);
    this._pageIdx = t;
  }

  startPageGroup(page = null) { void page; /* single-group documents only */ }
  setStartingPageNumber(num = 1) { this._startingPage = Math.max(1, Number(num) || 1); }

  getAliasRightShift() { return 0; }
  getAliasNbPages() { return this._decorating ? String(this.getNumPages() + this._startingPage - 1) : '{nb}'; }
  getAliasNumPage() { return this._decorating ? String(this.PageNo()) : '{p}'; }
  getPageGroupAlias() { return this.getAliasNbPages(); }
  getPageNumGroupAlias() { return this.getAliasNumPage(); }
  getGroupPageNo() { return this.PageNo(); }
  getGroupPageNoFormatted() { return String(this.PageNo()); }

  // --------------------------------------------------------------
  // Header / footer
  // --------------------------------------------------------------

  setHeaderData(ln = '', lw = 0, ht = '', hs = '', tc = [0, 0, 0], lc = [0, 0, 0]) {
    this._headerdata = {
      logo: ln ?? '', logo_width: Number(lw) || 30, title: ht ?? '', string: hs ?? '',
      text_color: tc, line_color: lc,
    };
  }
  setFooterData(tc = [0, 0, 0], lc = [0, 0, 0]) { this._footerdata = { text_color: tc, line_color: lc }; }
  getHeaderData() { return { ...this._headerdata }; }
  setHeaderMargin(hm = 10) { this._headermargin = Number(hm) || 0; }
  getHeaderMargin() { return this._headermargin; }
  setFooterMargin(fm = 10) { this._footermargin = Number(fm) || 0; }
  getFooterMargin() { return this._footermargin; }
  setPrintHeader(val = true) {
    this._printheader = !!val;
    const p = this._pages[this._pageIdx];
    if (p) p.printHeader = this._printheader;
  }
  setPrintFooter(val = true) {
    this._printfooter = !!val;
    const p = this._pages[this._pageIdx];
    if (p) p.printFooter = this._printfooter;
  }
  getImageRBX() { return this._imgrbx; }
  getImageRBY() { return this._imgrby; }
  resetHeaderTemplate() { /* intentional no-op (headers render directly) */ }
  setHeaderTemplateAutoreset(_val = true) { /* intentional no-op */ }

  setHeaderFont(font) { if (Array.isArray(font)) this._headerfont = [font[0] ?? 'helvetica', font[1] ?? '', Number(font[2]) || 12]; }
  getHeaderFont() { return [...this._headerfont]; }
  setFooterFont(font) { if (Array.isArray(font)) this._footerfont = [font[0] ?? 'helvetica', font[1] ?? '', Number(font[2]) || 12]; }
  getFooterFont() { return [...this._footerfont]; }

  Header() {
    const d = this._headerdata;
    if (!d.title && !d.string) return;
    const saved = this._saveTextState();
    const [fam, style, size] = this._headerfont;
    this.setFont(fam, style, size);
    this._textcolor = this._colorFromArray(d.text_color || [0, 0, 0]);
    const x = this._origLmargin;
    let y = this._headermargin;
    if (d.title) {
      this.setXY(x, y);
      this.Cell(0, 0, d.title, 0, 1, 'L');
      y += this.getCellHeight(this.getFontSize());
    }
    if (d.string) {
      this.setXY(x, y);
      this.Cell(0, 0, d.string, 0, 1, 'L');
    }
    const lineY = y + (d.string ? this.getCellHeight(this.getFontSize()) : 0) + 1;
    this._drawcolor = this._colorFromArray(d.line_color || [0, 0, 0]);
    this.setLineWidth(0.57 / this._kratio);
    this.Line(this._origLmargin, lineY, this.getPageWidth() - this._origRmargin, lineY);
    this._restoreTextState(saved);
  }

  Footer() {
    const saved = this._saveTextState();
    const [fam, style, size] = this._footerfont;
    this.setFont(fam, style, size);
    this._textcolor = this._colorFromArray(this._footerdata.text_color || [0, 0, 0]);
    const pageH = this.getPageHeight();
    const lineW = 0.57 / this._kratio;
    this._drawcolor = this._colorFromArray(this._footerdata.line_color || [0, 0, 0]);
    this.setLineWidth(lineW);
    const lineY = pageH - this._footermargin + this.getCellHeight(this.getFontSize()) + 2 / this._kratio;
    this.Line(this._origLmargin, lineY, this.getPageWidth() - this._origRmargin, lineY);
    this.setXY(this._origLmargin, pageH - this._footermargin);
    this.Cell(0, 0, `${this.PageNo()} / ${this.getNumPages()}`, 0, 1, 'C');
    this._restoreTextState(saved);
  }

  _saveTextState() {
    return {
      x: this._x, y: this._y, lasth: this._lasth,
      family: this._fontfamily, style: this._fontstyle, decor: { ...this._fontdecor },
      size: this._fontsizept, textcolor: this._textcolor, drawcolor: this._drawcolor,
      fillcolor: this._fillcolor, linewidth: this._linewidth, linestyle: this._linestyle,
      ctm: [...this._ctm],
    };
  }

  _restoreTextState(s) {
    this._x = s.x; this._y = s.y; this._lasth = s.lasth;
    this._fontfamily = s.family; this._fontstyle = s.style; this._fontdecor = s.decor;
    this._fontsizept = s.size; this._textcolor = s.textcolor; this._drawcolor = s.drawcolor;
    this._fillcolor = s.fillcolor; this._linewidth = s.linewidth; this._linestyle = s.linestyle;
    this._ctm = s.ctm;
  }

  // --------------------------------------------------------------
  // Colour setters
  // --------------------------------------------------------------

  _setColor(which, c1, c2, c3, c4) {
    const col = this._parseColorArgs(c1, c2, c3, c4);
    if (which === 'text') this._textcolor = col;
    else if (which === 'draw') this._drawcolor = col;
    else this._fillcolor = col;
    return col;
  }

  setColor(type, col1 = 0, col2 = -1, col3 = -1, col4 = -1, ret = false, name = '') {
    void name;
    const t = String(type).toLowerCase();
    const col = this._setColor(t === 'text' ? 'text' : t.includes('draw') ? 'draw' : 'fill', col1, col2, col3, col4);
    if (ret) return this._colorReturn(col, t.includes('draw') ? true : false, t);
    return col;
  }

  _colorReturn(col, stroke, type) {
    // Legacy *_COLOR with $ret: return the PDF operator string.
    return this._colorOp(col, stroke);
  }

  setDrawColor(col1 = 0, col2 = -1, col3 = -1, col4 = -1, ret = false, name = '') {
    const col = this._setColor('draw', col1, col2, col3, col4);
    if (ret) return this._colorOp(col, true);
  }
  setFillColor(col1 = 0, col2 = -1, col3 = -1, col4 = -1, ret = false, name = '') {
    const col = this._setColor('fill', col1, col2, col3, col4);
    if (ret) return this._colorOp(col, false);
  }
  setTextColor(col1 = 0, col2 = -1, col3 = -1, col4 = -1, ret = false, name = '') {
    const col = this._setColor('text', col1, col2, col3, col4);
    if (ret) return this._colorOp(col, false);
  }

  setColorArray(type, color, ret = false) {
    const t = String(type).toLowerCase();
    const col = this._colorFromArray(color);
    if (t === 'text') this._textcolor = col;
    else if (t.includes('draw')) this._drawcolor = col;
    else this._fillcolor = col;
    if (ret) return this._colorOp(col, t.includes('draw'));
  }
  setDrawColorArray(color, ret = false) { return this.setColorArray('draw', color, ret); }
  setFillColorArray(color, ret = false) { return this.setColorArray('fill', color, ret); }
  setTextColorArray(color, ret = false) { return this.setColorArray('text', color, ret); }

  AddSpotColor(name, c, m, y, k) { this._spotcolors[name] = [c, m, y, k]; return true; }
  getAllSpotColors() { return { ...this._spotcolors }; }
  setSpotColor(..._args) { notImplemented('spot colours'); }
  setDrawSpotColor(..._a) { notImplemented('spot colours'); }
  setFillSpotColor(..._a) { notImplemented('spot colours'); }
  setTextSpotColor(..._a) { notImplemented('spot colours'); }

  // --------------------------------------------------------------
  // Fonts / metrics
  // --------------------------------------------------------------

  setFont(family, style = '', size = null, fontfile = '', subset = 'default', out = true) {
    void fontfile; void subset; void out;
    const fam = String(family ?? 'helvetica').toLowerCase();
    this._fontfamily = fam;
    const st = String(style ?? '').toUpperCase();
    this._fontstyle = st.replace(/[^BI]/g, '');
    this._fontdecor = { U: st.includes('U'), D: st.includes('D'), O: st.includes('O') };
    if (size !== null && size !== undefined && size !== '') this._fontsizept = Number(size);
    // Register the Base-14 resource eagerly.
    this._currentFontResource();
  }

  setFontSize(size, out = true) {
    void out;
    this._fontsizept = Number(size);
  }
  getFontSize() { return this._fontsizept / this._kratio; }
  getFontSizePt() { return this._fontsizept; }
  getFontFamily() { return this._fontfamily; }
  getFontStyle() { return this._fontstyle; }
  getFontFamilyName(family = '') { return base14Name(family || this._fontfamily, ''); }
  isUnicodeFont(_font = '', _style = '') { return false; }
  setDefaultMonospacedFont(font) { this._monospacedfont = String(font).toLowerCase(); }
  setFontSubsetting(subset = true) { this._fontsubsetting = !!subset; }
  getFontSubsetting() { return this._fontsubsetting; }
  setFontStretching(stretching) { this._fontstretching = Number(stretching) || 100; }
  getFontStretching() { return this._fontstretching; }
  setFontSpacing(spacing) { this._fontspacing = Number(spacing) || 0; }
  getFontSpacing() { return this._fontspacing; }

  AddFont(family, style = '', fontfile = '', subset = 'default') {
    // Only the Base-14 families are available; unknown families
    // are aliased to Helvetica so scripts keep running.
    this.setFont(family, style, this._fontsizept, fontfile, subset, false);
    return true;
  }

  _measurePt(txt, family, style, sizePt) {
    let group = fontGroup(family || this._fontfamily);
    let base = base14Name(family || this._fontfamily, style ?? this._fontstyle);
    if (base.startsWith('Times')) group = 'times';
    else if (base.startsWith('Courier')) group = 'courier';
    else if (base.startsWith('Helvetica')) group = 'helvetica';
    const size = sizePt || this._fontsizept;
    let w = 0;
    for (const ch of String(txt ?? '')) w += charWidth1000(ch, group);
    return (w / 1000) * size;
  }

  GetStringWidth(s, fontname = '', fontstyle = '', fontsize = 0, getarray = false) {
    const pt = this._measurePt(s, fontname || null, fontstyle || null, fontsize ? Number(fontsize) : this._fontsizept);
    void getarray;
    return pt / this._kratio;
  }

  GetArrStringWidth(sa, fontname = '', fontstyle = '', fontsize = 0, getarray = false) {
    void getarray;
    const list = Array.isArray(sa) ? sa : [sa];
    return list.map((s) => this.GetStringWidth(s, fontname, fontstyle, fontsize));
  }

  GetCharWidth(char, notlast = true) {
    void notlast;
    return this._measurePt(String(char ?? ''), null, null, this._fontsizept) / this._kratio;
  }
  getRawCharWidth(char) { return this.GetCharWidth(char); }

  GetNumChars(s) { return [...String(s ?? '')].length; }

  getFontBBox() {
    const g = fontGroup(this._fontfamily);
    if (g === 'times') return [-209, -218, 1225, 898];
    if (g === 'courier') return [-23, -250, 715, 850];
    return [-166, -225, 1000, 931];
  }
  getAbsFontMeasure(s) { return this.GetStringWidth(s); }
  getCharBBox(char) {
    void char;
    const bb = this.getFontBBox();
    const scale = this._fontsizept / 1000;
    return { x1: bb[0] * scale / this._kratio, y1: bb[1] * scale / this._kratio, x2: bb[2] * scale / this._kratio, y2: bb[3] * scale / this._kratio };
  }
  getFontDescent(font = '', style = '', size = 0) {
    void font; void style;
    const s = size ? Number(size) : this._fontsizept;
    return (-0.212 * s) / this._kratio;
  }
  getFontAscent(font = '', style = '', size = 0) {
    void font; void style;
    const s = size ? Number(size) : this._fontsizept;
    return (0.718 * s) / this._kratio;
  }
  isCharDefined(char, font = '', style = '') {
    void font; void style;
    const cp = String(char ?? '').codePointAt(0);
    return cp !== undefined && cp >= 32 && cp <= 0xFF;
  }
  replaceMissingChars(text, font = '', style = '', subs = []) {
    void font; void style;
    return String(text ?? '').split('').map((ch) => {
      const cp = ch.codePointAt(0);
      return cp <= 0xFF ? ch : (subs[0] ?? '?');
    }).join('');
  }

  setTextRenderingMode(mode) { this._textrendermode = Number(mode) || 0; }
  setTextShadow(shadow) {
    if (!shadow) { this._textshadow = null; return; }
    if (shadow === true) shadow = { enabled: true };
    this._textshadow = {
      enabled: shadow.enabled !== false,
      depth_w: Number(shadow.depth_w ?? 0.2),
      depth_h: Number(shadow.depth_h ?? 0.2),
      color: Array.isArray(shadow.color) ? this._colorFromArray(shadow.color) : { space: 'g', vals: [0.77] },
      opacity: shadow.opacity !== undefined ? Number(shadow.opacity) : 1,
      blend_mode: shadow.blend_mode ?? 'Normal',
    };
  }
  getTextShadow() { return this._textshadow ? { ...this._textshadow } : null; }
  hyphenateText(text) { return String(text ?? ''); }

  // --------------------------------------------------------------
  // Text layout helpers
  // --------------------------------------------------------------

  _wrapLine(text, availUser, measure) {
    // measure(str) -> width in user units with current font.
    if (availUser <= 0) availUser = 1;
    const lines = [];
    const paragraphs = String(text ?? '').split('\n');
    if (String(text ?? '').endsWith('\n')) paragraphs.pop();
    for (const para of paragraphs) {
      if (para === '') { lines.push({ text: '', explicit: true }); continue; }
      const tokens = para.match(/ +|[^ ]+/g) || [];
      let cur = '';
      let curW = 0;
      const flush = (explicit = false) => { lines.push({ text: cur, explicit }); cur = ''; curW = 0; };
      for (const tok of tokens) {
        const tw = measure(tok);
        if (cur !== '' && curW + tw > availUser) {
          flush();
          if (/^ +$/.test(tok)) continue; // leading spaces of the new line are dropped
        }
        if (tok.length > 1 && !/^ +$/.test(tok) && measure(tok) > availUser) {
          // Break a single over-long word by characters.
          let word = tok;
          while (word.length) {
            let room = availUser - curW;
            let take = 0;
            let acc = 0;
            for (const ch of word) {
              const cw = measure(ch);
              if (take > 0 && acc + cw > room) break;
              acc += cw; take += ch.length;
              if (acc > room && take <= ch.length) break;
            }
            if (take === 0) take = word[0].length;
            cur += word.slice(0, take);
            curW += measure(word.slice(0, take));
            word = word.slice(take);
            if (word.length) flush();
            room = availUser;
            void room;
          }
          continue;
        }
        cur += tok;
        curW += tw;
      }
      flush(true);
    }
    if (!lines.length) lines.push({ text: '', explicit: true });
    // Mark paragraph-final lines as explicit (no justification).
    return lines;
  }

  _drawTextRun(txt, xUser, baselineYUser, opts = {}) {
    // opts: font(resource override), sizePt, color, wordSpacingPt,
    // charSpacingUser, horizScale, shadow(true/false skip), decor(bool)
    if (txt === '') return 0;
    const sizePt = opts.sizePt ?? this._fontsizept;
    const res = opts.fontRes || this._currentFontResource();
    const color = opts.color || this._textcolor;
    const render = () => {
      let ops = this._alphaSet ? `${this._applyAlphaOps()} ` : '';
      ops += `BT /${res.key} ${fmt(sizePt)} Tf ${this._colorOp(color, false)}`;
      if (opts.wordSpacingPt) ops += ` ${fmt(opts.wordSpacingPt)} Tw`;
      if (opts.charSpacingUser) ops += ` ${fmt(this._pt(opts.charSpacingUser))} Tc`;
      if (opts.horizScale && opts.horizScale !== 100) ops += ` ${fmt(opts.horizScale)} Tz`;
      if (this._fontspacing) ops += ` ${fmt(this._pt(this._fontspacing))} Tc`;
      if (this._fontstretching !== 100) ops += ` ${fmt(this._fontstretching)} Tz`;
      const [px, py] = this._pp(xUser, baselineYUser);
      const c = this._ctm;
      const tm = (c[0] === 1 && c[1] === 0 && c[2] === 0 && c[3] === 1 && c[4] === 0 && c[5] === 0)
        ? `1 0 0 1 ${fmt(px)} ${fmt(py)}`
        : `${fmt(c[0])} ${fmt(c[1])} ${fmt(c[2])} ${fmt(c[3])} ${fmt(px)} ${fmt(py)}`;
      ops += ` ${tm} Tm (${pdfText(txt)}) Tj ET`;
      if (opts.decor !== false) {
        const sizeUser = sizePt / this._kratio;
        const wUser = this._measurePt(txt, opts.family || null, opts.style || null, sizePt) / this._kratio;
        if (this._fontdecor.U || opts.underline) {
          const uy = baselineYUser + sizeUser * 0.12;
          ops += ` ${this._colorOp(color, true)} ${fmt(this._pt(Math.max(0.01, sizeUser * 0.04)))} w ${this._moveTo(xUser, uy)} ${this._lineTo(xUser + wUser, uy)} S`;
        }
        if (this._fontdecor.D || opts.strike) {
          const sy = baselineYUser - sizeUser * 0.3;
          ops += ` ${this._colorOp(color, true)} ${fmt(this._pt(Math.max(0.01, sizeUser * 0.04)))} w ${this._moveTo(xUser, sy)} ${this._lineTo(xUser + wUser, sy)} S`;
        }
        if (this._fontdecor.O) {
          const oy = baselineYUser - sizeUser * 0.85;
          ops += ` ${this._colorOp(color, true)} ${fmt(this._pt(Math.max(0.01, sizeUser * 0.04)))} w ${this._moveTo(xUser, oy)} ${this._lineTo(xUser + wUser, oy)} S`;
        }
      }
      return ops;
    };
    const sh = this._textshadow;
    // Headers/footers render shadow-free (legacy parity).
    if (sh && sh.enabled && !opts.noShadow && !this._inShadowRun && !this._decorating) {
      this._inShadowRun = true;
      let shadowOps = '';
      const params = {};
      if (sh.opacity < 1) params.ca = sh.opacity;
      if (sh.blend_mode && sh.blend_mode !== 'Normal') params.BM = `/${sh.blend_mode}`;
      if (Object.keys(params).length) shadowOps += `/${this._extGState(params).key} gs `;
      shadowOps += renderShadow(this, txt, xUser + sh.depth_w, baselineYUser + sh.depth_h, sizePt, res, sh.color, opts);
      this._emit(shadowOps);
      this._inShadowRun = false;
      // Reset the shadow graphics state before the real text.
      this._emit(this._resetAlphaOps());
    }
    this._emit(render());
    return this._measurePt(txt, opts.family || null, opts.style || null, sizePt) / this._kratio;
  }

  _baselineOffset(lineHeightUser) {
    const fs = this.getFontSize();
    return (lineHeightUser - fs) / 2 + fs * 0.8;
  }

  _parseBorder(border) {
    // Returns {T,R,B,L} each true or a style object or null.
    const sides = { T: null, R: null, B: null, L: null };
    if (border === 0 || border === '' || border === null || border === undefined || border === false) return sides;
    if (border === 1 || border === true) { sides.T = sides.R = sides.B = sides.L = true; return sides; }
    if (typeof border === 'string') {
      for (const ch of border.toUpperCase()) if (ch in sides) sides[ch] = true;
      return sides;
    }
    if (Array.isArray(border)) {
      // Legacy array form: [width, type, color, dash] applies to all sides.
      sides.T = sides.R = sides.B = sides.L = true;
      return sides;
    }
    if (typeof border === 'object') {
      for (const k of ['T', 'R', 'B', 'L', 'all']) {
        if (border[k]) {
          const v = border[k] === true ? true : border[k];
          if (k === 'all') { sides.T = sides.R = sides.B = sides.L = v; }
          else sides[k] = v;
        }
      }
    }
    return sides;
  }

  _borderStyleFor(sideVal) {
    if (!sideVal || sideVal === true) return null;
    if (typeof sideVal === 'object') return this._styleToLineStyle(sideVal) || sideVal;
    return null;
  }

  _drawBox(x, y, w, h, border, fill, styleOverride) {
    const sides = this._parseBorder(border);
    let ops = '';
    const anySide = sides.T || sides.R || sides.B || sides.L;
    if (fill) {
      ops += `${this._colorOp(this._fillcolor, false)} ${this._moveTo(x, y)} ${this._lineTo(x + w, y)} ${this._lineTo(x + w, y + h)} ${this._lineTo(x, y + h)} h f `;
    }
    if (anySide) {
      const seg = (x1, y1, x2, y2, v) => {
        const st = this._borderStyleFor(v);
        let o = '';
        if (st && st.colorObj) o += `${this._colorOp(st.colorObj, true)} `;
        o += this._lineOps(st);
        o += ` ${this._moveTo(x1, y1)} ${this._lineTo(x2, y2)} S`;
        return o;
      };
      if (sides.T) ops += seg(x, y, x + w, y, sides.T) + ' ';
      if (sides.R) ops += seg(x + w, y, x + w, y + h, sides.R) + ' ';
      if (sides.B) ops += seg(x + w, y + h, x, y + h, sides.B) + ' ';
      if (sides.L) ops += seg(x, y + h, x, y, sides.L) + ' ';
    }
    if (ops) this._emit(ops.trim());
  }

  _boxOps(x, y, w, h, border, fill) {
    const pageIdx = this._pageIdx;
    const before = this._pages[pageIdx].content.length;
    this._drawBox(x, y, w, h, border, fill);
    const ops = this._pages[pageIdx].content.splice(before).join('\n');
    return ops;
  }

  _requirePage() { this._page(); }

  _breakTriggerUser() { return this.getPageHeight() - this._bmargin; }

  _canBreak() {
    return this._autopagebreak && !this._decorating && this.AcceptPageBreak();
  }

  breakIfNeeded(heightUser) {
    if (!this._canBreak()) return false;
    if (this._y + (Number(heightUser) || 0) > this._breakTriggerUser() + 1e-6) {
      if (this._y > this._tmargin + 1e-6 || this._pages.length === 0) {
        this.AddPage();
        return true;
      }
    }
    return false;
  }

  AcceptPageBreak() { return this._autopagebreak; }

  // --------------------------------------------------------------
  // Cursor
  // --------------------------------------------------------------

  Ln(h = null, cell = false) {
    void cell;
    const lh = h === null || h === undefined ? this._lasth : Number(h);
    this._y = this._y + lh + (h !== null && h !== undefined ? 0 : 0);
    this._x = this._rtl ? this.getPageWidth() - this._rmargin : this._lmargin;
  }

  GetX() { return this._x; }
  GetAbsX() { return this._x; }
  GetY() { return this._y; }

  setX(x, rtloff = false) {
    void rtloff;
    const v = Number(x);
    this._x = this._rtl ? Math.min(v, this.getPageWidth()) : v;
  }
  setY(y, resetx = true, rtloff = false) {
    void rtloff;
    this._y = Number(y);
    if (resetx) this._x = this._rtl ? this.getPageWidth() - this._rmargin : this._lmargin;
  }
  setXY(x, y, rtloff = false) { this.setX(x, rtloff); this._y = Number(y); }
  setAbsX(x) { this._x = Number(x); }
  setAbsY(y) { this._y = Number(y); }
  setAbsXY(x, y) { this._x = Number(x); this._y = Number(y); }

  // --------------------------------------------------------------
  // Text primitives
  // --------------------------------------------------------------

  Text(x, y, txt, fstroke = 0, fclip = false, ffill = true, border = 0, ln = 0, align = '', fill = false, link = '', stretch = 0, ignoreMinHeight = false, calign = 'T', valign = 'M', rtloff = false) {
    void fstroke; void fclip; void ffill;
    this.setXY(Number(x), Number(y), rtloff);
    this.Cell(0, 0, txt, border, ln, align, fill, link, stretch, ignoreMinHeight, calign, valign);
  }

  Cell(w, h = 0, txt = '', border = 0, ln = 0, align = '', fill = false, link = '', stretch = 0, ignoreMinHeight = false, calign = 'T', valign = 'M') {
    this._requirePage();
    if (this._closed && !this._decorating) this.Error('Document is closed');
    const text = String(txt ?? '');
    const lineH = this.getCellHeight(this.getFontSize(), false);
    let height = Number(h) || 0;
    if (!ignoreMinHeight) {
      const minH = this.getCellHeight(this.getFontSize(), true);
      height = Math.max(height, text === '' && !(border && border !== 0) && !fill ? height : minH);
      if (text === '' && height === 0 && !fill && !(border && border !== 0)) height = 0;
    }
    if (text !== '' || fill || (border && border !== 0)) this.breakIfNeeded(height);

    let width = Number(w) || 0;
    if (width <= 0) width = Math.max(0, this.getPageWidth() - this._rmargin - this._x);

    const cellx = this._rtl ? this._x - width : this._x;
    const celly = this._y;

    // Box first (fill, then border), then the text run.
    if (fill || (border && border !== 0)) this._drawBox(cellx, celly, width, height, border, fill);

    const lines = text === '' ? [] : text.split('\n');
    if (lines.length) {
      const padL = this._cellpadding.L; const padR = this._cellpadding.R;
      const padT = this._cellpadding.T; const padB = this._cellpadding.B;
      const blockH = lines.length * lineH;
      const innerTop = celly + padT;
      const innerH = Math.max(0, height - padT - padB);
      let textTop = innerTop;
      const vg = String(valign || 'M').toUpperCase();
      if (vg === 'M' || vg === 'C') textTop = innerTop + Math.max(0, (innerH - blockH) / 2);
      else if (vg === 'B') textTop = innerTop + Math.max(0, innerH - blockH);
      void calign;
      lines.forEach((line, i) => {
        const lw = this.GetStringWidth(line);
        let tx = cellx + padL;
        const a = String(align || '').toUpperCase();
        if (a === 'C') tx = cellx + Math.max(padL, (width - lw) / 2);
        else if (a === 'R') tx = cellx + width - padR - lw;
        const opts = {};
        const sm = Number(stretch) || 0;
        const avail = width - padL - padR;
        if (sm === 2 && lw > 0) opts.horizScale = (avail / lw) * 100;
        else if (sm === 1 && lw > avail && lw > 0) opts.horizScale = (avail / lw) * 100;
        else if (sm === 4) {
          const spaces = (line.match(/ /g) || []).length;
          if (spaces) opts.wordSpacingPt = ((avail - lw) * this._kratio) / spaces;
        } else if (sm === 3 && lw > avail) {
          const spaces = (line.match(/ /g) || []).length;
          if (spaces) opts.wordSpacingPt = ((avail - lw) * this._kratio) / spaces;
        }
        this._drawTextRun(line, tx, textTop + i * lineH + this._baselineOffset(lineH), opts);
      });
    }
    if (link !== '' && link !== null && link !== undefined) this._attachLink(link, cellx, celly, width, height);
    this._lasth = height;
    const l = Number(ln) || 0;
    if (l === 1) {
      this._y = celly + height;
      this._x = this._rtl ? this.getPageWidth() - this._rmargin : this._lmargin;
    } else if (l === 2) {
      this._y = celly + height;
    } else if (this._rtl) {
      this._x -= width;
    } else {
      this._x = cellx + width;
    }
  }

  MultiCell(w, h, txt, border = 0, align = 'J', fill = false, ln = 1, x = null, y = null, reseth = true, stretch = 0, ishtml = false, autopadding = true, maxh = 0, valign = 'T', fitcell = false) {
    this._requirePage();
    void stretch; void fitcell;
    if (x !== null && x !== undefined && x !== '' && Number(x) !== 0) this.setX(Number(x));
    if (y !== null && y !== undefined && y !== '' && Number(y) !== 0) this.setY(Number(y), false);
    if (ishtml) {
      this.writeHTMLCell(w, h, this._x, this._y, txt, border, ln, fill, reseth, align, autopadding);
      return 1;
    }
    const text = String(txt ?? '');
    let width = Number(w) || 0;
    if (width <= 0) width = Math.max(0, this.getPageWidth() - this._rmargin - this._x);
    const padL = autopadding ? this._cellpadding.L : 0;
    const padR = autopadding ? this._cellpadding.R : 0;
    const padT = autopadding ? this._cellpadding.T : 0;
    const padB = autopadding ? this._cellpadding.B : 0;
    let lineH = this.getCellHeight(this.getFontSize(), false);
    if (!reseth && this._lasth > lineH) lineH = this._lasth;

    const avail = Math.max(0.1, width - padL - padR);
    const lines = text === '' ? [] : this._wrapLine(text, avail, (s) => this.GetStringWidth(s));
    const textH = lines.length * lineH;
    let height = Math.max(Number(h) || 0, textH + padT + padB);
    if (maxh && Number(maxh) > 0) height = Math.min(height, Number(maxh));
    if (text === '' && height === 0) height = lineH + padT + padB;

    const vg = String(valign || 'T').toUpperCase();
    let valignOff = 0;
    const extra = height - (textH + padT + padB);
    if (extra > 0) {
      if (vg === 'M' || vg === 'C') valignOff = extra / 2;
      else if (vg === 'B') valignOff = extra;
    }

    const startPageIdx = this._pageIdx;
    const startX = this._x;
    const startY = this._y;

    // If the whole block fits on one page, break first and draw the
    // box before the text so fills sit behind the glyphs.
    const fitsHere = startY + height <= this._breakTriggerUser() + 1e-6;
    if (text !== '' && fitsHere === false && this._canBreak() && height <= (this.getPageHeight() - this._tmargin - this._bmargin)) {
      this.breakIfNeeded(height);
    }

    const boxX = this._rtl ? this._x - width : this._x;
    let segPage = this._pageIdx;
    let segTop = this._y;
    let segContentStart = this._pages[segPage].content.length;
    let firstSeg = true;
    let curY = this._y + padT + valignOff;
    let endY = curY;
    let endPageIdx = segPage;
    const closeSegment = (bottomY, isFinal) => {
      if (!fill && !(border && border !== 0)) return;
      const top = segTop;
      const bottom = bottomY + (isFinal ? padB : 0);
      const segH = Math.max(0, bottom - top);
      const savedPage = this._pageIdx;
      this._pageIdx = segPage;
      const ops = this._boxOps(boxX, top, width, segH, border, fill);
      if (ops) {
        const arr = this._pages[segPage].content;
        arr.splice(Math.min(segContentStart, arr.length), 0, ops);
      }
      this._pageIdx = savedPage;
    };

    const a = String(align || 'J').toUpperCase();
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (this._canBreak() && curY + lineH > this._breakTriggerUser() + 1e-6 && curY > this._tmargin + 1e-6) {
        closeSegment(curY, false);
        this.AddPage();
        segPage = this._pageIdx;
        segTop = this._tmargin;
        segContentStart = this._pages[segPage].content.length;
        firstSeg = false;
        curY = this._tmargin + (firstSeg ? padT : 0);
        this._x = this._rtl ? this.getPageWidth() - this._rmargin - width : startX;
      }
      const lw = this.GetStringWidth(line.text);
      let tx = boxX + padL;
      let wordSpacingPt = 0;
      if (a === 'C') tx = boxX + Math.max(padL, (width - lw) / 2);
      else if (a === 'R') tx = boxX + width - padR - lw;
      else if (a === 'J' && !line.explicit && li < lines.length - 1) {
        const spaces = (line.text.match(/ /g) || []).length;
        if (spaces) wordSpacingPt = ((avail - lw) * this._kratio) / spaces;
      }
      if (line.text !== '') {
        this._drawTextRun(line.text, tx, curY + this._baselineOffset(lineH), wordSpacingPt ? { wordSpacingPt } : {});
      }
      curY += lineH;
      endY = curY;
      endPageIdx = this._pageIdx;
    }
    closeSegment(endY, true);
    void segTop;

    this._lasth = lineH;
    const l = Number(ln) || 0;
    if (l === 0) {
      if (endPageIdx > startPageIdx) this.setPage(startPageIdx + 1);
      this._y = startY;
      this._x = startX + width + this._cellmargin.L + this._cellmargin.R;
    } else {
      this._y = endY + padB + this._cellmargin.B;
      if (l === 2) this._x = startX + width + this._cellmargin.L + this._cellmargin.R;
      else this._x = this._rtl ? this.getPageWidth() - this._rmargin : this._lmargin;
    }
    return Math.max(1, lines.length);
  }

  Write(h, txt, link = '', fill = false, align = '', ln = false, stretch = 0, firstline = false, firstblock = false, maxh = 0, wadj = 0, margin = null) {
    this._requirePage();
    void stretch; void firstline; void firstblock; void wadj; void margin;
    const text = String(txt ?? '');
    if (text === '') return 0;
    const padL = this._cellpadding.L; const padR = this._cellpadding.R;
    const padT = this._cellpadding.T; const padB = this._cellpadding.B;
    const pitch = Math.max(Number(h) || 0, this.getCellHeight(this.getFontSize(), true));
    const flowL = this._lmargin;
    const rightEdge = this.getPageWidth() - this._rmargin - padR;
    const innerRight = rightEdge;
    const a = String(align || '').toUpperCase();
    const endsWithNl = text.endsWith('\n');

    let numlines = 0;
    let lastTextEndX = this._x;
    let lastLineTop = this._y;
    let firstLine = true;
    let curY = this._y;
    let blockStartPage = this._pageIdx;
    let blockStartX = flowL + padL;
    let blockStartY = curY;

    // Break before the first line if it cannot fit at all.
    if (this._canBreak() && curY + pitch > this._breakTriggerUser() + 1e-6 && curY > this._tmargin + 1e-6) {
      this.AddPage();
      curY = this._tmargin;
      blockStartY = curY;
      blockStartPage = this._pageIdx;
    }

    // Wrap paragraph by paragraph so maxh / page breaks can stop us.
    const paragraphs = text.split('\n');
    if (endsWithNl) paragraphs.pop();
    const measure = (s) => this.GetStringWidth(s);
    for (const para of paragraphs) {
      const paraLines = this._wrapParagraph(para, () => {
        // width for the next line being built
        const segL = firstLine ? this._x + padL : flowL + padL;
        return Math.max(0.1, (this.getPageWidth() - this._rmargin - padR) - segL);
      }, measure, firstLine, this._x + padL, flowL + padL, this.getPageWidth() - this._rmargin - padR);
      for (const line of paraLines) {
        if (this._canBreak() && curY + pitch > this._breakTriggerUser() + 1e-6 && curY > this._tmargin + 1e-6) {
          this.AddPage();
          curY = this._tmargin;
          firstLine = true;
        }
        if (maxh && Number(maxh) > 0 && (curY - blockStartY + pitch) > Number(maxh) + 1e-6) break;
        const segL = firstLine ? this._x + padL : flowL + padL;
        const segW = innerRight - segL;
        const lw = measure(line.text);
        let tx = segL;
        if (a === 'C') tx = segL + Math.max(0, (segW - lw) / 2);
        else if (a === 'R') tx = segL + Math.max(0, segW - lw);
        let wordSpacingPt = 0;
        if (a === 'J' && !line.explicit) {
          const spaces = (line.text.match(/ /g) || []).length;
          if (spaces) wordSpacingPt = ((segW - lw) * this._kratio) / spaces;
        }
        if (fill) {
          this._drawBox(segL - padL, curY + padT * 0, segW + padL + padR, pitch, 0, true);
        }
        const textTop = curY + padT;
        if (line.text !== '') {
          this._drawTextRun(line.text, tx, textTop + this._baselineOffset(pitch - padT - padB), wordSpacingPt ? { wordSpacingPt } : {});
        }
        lastTextEndX = tx + lw;
        lastLineTop = curY;
        numlines++;
        curY += pitch;
        firstLine = false;
      }
      if (maxh && Number(maxh) > 0 && (curY - blockStartY) > Number(maxh)) break;
    }

    this._lasth = pitch;
    if (ln || endsWithNl) {
      this._y = lastLineTop + pitch;
      this._x = this._rtl ? this.getPageWidth() - this._rmargin : flowL;
    } else {
      this._y = lastLineTop;
      this._x = Math.max(flowL, lastTextEndX - padL);
    }
    if (link !== '' && link !== null && link !== undefined) {
      this._attachLink(link, blockStartX, blockStartY, Math.max(0, lastTextEndX - blockStartX), Math.max(pitch, curY - blockStartY));
    }
    void blockStartPage;
    return Math.max(1, numlines);
  }

  _wrapParagraph(para, widthFn, measure, firstLine, firstSegL, restSegL, rightEdge) {
    // Greedy wrap where the first line may be shorter (cursor offset).
    const lines = [];
    if (para === '') return [{ text: '', explicit: true }];
    const tokens = para.match(/ +|[^ ]+/g) || [];
    let isFirst = firstLine;
    let avail = Math.max(0.1, rightEdge - (isFirst ? firstSegL : restSegL));
    let cur = ''; let curW = 0;
    const flush = (explicit) => {
      lines.push({ text: cur, explicit: !!explicit });
      cur = ''; curW = 0;
      isFirst = false;
      avail = Math.max(0.1, rightEdge - restSegL);
    };
    for (const tok of tokens) {
      const tw = measure(tok);
      if (cur !== '' && curW + tw > avail) {
        flush(false);
        if (/^ +$/.test(tok)) continue;
      }
      if (!/^ +$/.test(tok) && measure(tok) > avail && tok.length > 1) {
        let word = tok;
        while (word.length) {
          const room = avail - curW;
          let take = 0; let acc = 0;
          for (const ch of word) {
            const cw = measure(ch);
            if (take > 0 && acc + cw > room) break;
            acc += cw; take += ch.length;
            if (acc > room) break;
          }
          if (take === 0) take = word[0].length;
          cur += word.slice(0, take);
          curW += measure(word.slice(0, take));
          word = word.slice(take);
          if (word.length) flush(false);
        }
        continue;
      }
      cur += tok; curW += tw;
    }
    flush(true);
    void widthFn;
    return lines;
  }

  getNumLines(txt, w = 0, reseth = false, autopadding = true, cellpadding = null, border = 0) {
    void reseth; void border;
    let width = Number(w) || 0;
    if (width <= 0) width = Math.max(0, this.getPageWidth() - this._rmargin - this._x);
    const pads = cellpadding && typeof cellpadding === 'object' ? cellpadding : autopadding ? this._cellpadding : { L: 0, T: 0, R: 0, B: 0 };
    const textW = Math.max(0.1, width - (pads.L || 0) - (pads.R || 0));
    const lines = this._wrapLine(String(txt ?? ''), textW, (s) => this.GetStringWidth(s));
    return Math.max(1, lines.length);
  }

  getStringHeight(txt, w = 0, reseth = false, autopadding = true, cellpadding = null, border = 0) {
    const lines = this.getNumLines(txt, w, reseth, autopadding, cellpadding, border);
    const padT = cellpadding?.T ?? (autopadding ? this._cellpadding.T : 0);
    const padB = cellpadding?.B ?? (autopadding ? this._cellpadding.B : 0);
    return lines * this.getCellHeight(this.getFontSize(), false) + padT + padB;
  }

  stringLeftTrim(s) { return String(s ?? '').replace(/^\s+/, ''); }
  stringRightTrim(s) { return String(s ?? '').replace(/\s+$/, ''); }
  stringTrim(s) { return String(s ?? '').trim(); }

  // --------------------------------------------------------------
  // Minimal HTML support (writeHTML / writeHTMLCell)
  // --------------------------------------------------------------

  unhtmlentities(text) {
    return String(text ?? '')
      .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#039;/gi, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
  }

  fixHTMLCode(html) { return String(html ?? ''); }
  getCSSPadding(css) { return this._cssBox(css, 'padding'); }
  getCSSMargin(css) { return this._cssBox(css, 'margin'); }
  getCSSBorderMargin(css) { return this.getCSSMargin(css); }
  _cssBox(css, prop) {
    const m = String(css ?? '').match(new RegExp(`${prop}\\s*:\\s*([^;]+)`, 'i'));
    if (!m) return { T: 0, R: 0, B: 0, L: 0 };
    const vals = m[1].trim().split(/\s+/).map((v) => this.getHTMLUnitToUnits(v) || 0);
    if (vals.length === 1) return { T: vals[0], R: vals[0], B: vals[0], L: vals[0] };
    if (vals.length === 2) return { T: vals[0], B: vals[0], R: vals[1], L: vals[1] };
    if (vals.length === 3) return { T: vals[0], R: vals[1], B: vals[2], L: vals[1] };
    return { T: vals[0] || 0, R: vals[1] || 0, B: vals[2] || 0, L: vals[3] || 0 };
  }
  getHTMLFontUnits(_html) { return this.getFontSize(); }
  getHTMLUnitToUnits(unit) {
    const m = String(unit ?? '').trim().match(/^(-?[\d.]+)([a-z%]*)$/i);
    if (!m) return 0;
    const v = Number(m[1]) || 0;
    const u = (m[2] || '').toLowerCase();
    if (u === 'pt') return v / this._kratio;
    if (u === 'mm') return v;
    if (u === 'cm') return v * 10;
    if (u === 'in') return v * 25.4;
    if (u === 'px') return v / (this._kratio * this._imgscale);
    if (u === 'em') return v * this.getFontSize();
    return v / this._kratio; // unitless treated as pt-ish fallback
  }
  pixelsToUnits(px) { return Number(px) / (this._kratio * this._imgscale); }
  serializeTCPDFtag(_tag) { return _tag; }
  setLIsymbol(_symbol) { /* list marker optional */ }
  setHtmlVSpace(_vspace) { /* accepted */ }
  setListIndentWidth(_w) { /* accepted */ }
  setOpenCell(_open) { /* accepted */ }
  setHtmlLinksStyle(style) {
    if (style && typeof style === 'object') {
      if (Array.isArray(style.color)) this._htmllinkcolor = style.color;
      if (style.style) this._htmllinkstyle = String(style.style);
    }
  }
  addHtmlLink(url, txt = '', spaces = 0) {
    void spaces;
    const savedFamily = this._fontfamily; const savedStyle = this._fontstyle;
    const savedColor = this._textcolor; const savedDecor = { ...this._fontdecor };
    this._fontstyle = this._fontstyle.replace(/B|I/g, '') + (this._htmllinkstyle.includes('U') ? 'U' : '');
    this._fontdecor.U = this._htmllinkstyle.includes('U');
    this._textcolor = this._colorFromArray(this._htmllinkcolor);
    const beforeX = this._x; const beforeY = this._y;
    const n = this.Write(0, String(txt ?? ''), String(url ?? ''), false, '', false);
    void n;
    void beforeX; void beforeY;
    this._fontfamily = savedFamily; this._fontstyle = savedStyle;
    this._textcolor = savedColor; this._fontdecor = savedDecor;
  }

  // Build a word stream: [{text, style:{B,I,U}, sizePt, link, break}]
  _htmlWords(html) {
    const words = [];
    const stack = [{ B: false, I: false, U: false, link: '', sizePt: this._fontsizept }];
    let skipDepth = 0;
    const pushText = (raw) => {
      if (skipDepth > 0) return;
      const text = this.unhtmlentities(raw);
      const top = stack[stack.length - 1];
      for (const tok of text.match(/\s+|\S+/g) || []) {
        if (tok === '\n' || tok === '\r') continue;
        const isSpace = /^\s+$/.test(tok);
        words.push({
          text: isSpace ? ' ' : tok,
          isSpace,
          bold: top.B, ital: top.I, under: top.U,
          sizePt: top.sizePt, family: this._fontfamily,
          link: top.link || '',
        });
      }
    };
    const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g;
    let last = 0;
    let m;
    const topOf = () => stack[stack.length - 1];
    while ((m = tagRe.exec(String(html ?? ''))) !== null) {
      pushText(String(html).slice(last, m.index));
      last = m.index + m[0].length;
      const closing = m[1] === '/';
      const tag = m[2].toLowerCase();
      const attrs = m[3] || '';
      if (tag === 'script' || tag === 'style') { skipDepth = closing ? Math.max(0, skipDepth - 1) : skipDepth + 1; continue; }
      if (closing) {
        if (['b', 'strong', 'i', 'em', 'u', 'a', 'span', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag) && stack.length > 1) stack.pop();
        if (tag === 'p' || tag === 'div' || tag === 'li' || /^h[1-6]$/.test(tag)) words.push({ brk: true, sizePt: topOf().sizePt });
        continue;
      }
      if (tag === 'br') { words.push({ brk: true, sizePt: topOf().sizePt }); continue; }
      if (tag === 'p' || tag === 'div' || tag === 'li' || /^h[1-6]$/.test(tag)) {
        words.push({ brk: true, sizePt: topOf().sizePt });
        if (tag === 'li') words.push({ text: '• ', isSpace: false, bold: false, ital: false, under: false, sizePt: this._fontsizept, family: this._fontfamily, link: '' });
      }
      const cur = { ...topOf() };
      if (tag === 'b' || tag === 'strong') cur.B = true;
      if (tag === 'i' || tag === 'em') cur.I = true;
      if (tag === 'u') cur.U = true;
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        cur.B = true;
        cur.sizePt = this._fontsizept * [1.9, 1.6, 1.4, 1.2, 1.1, 1.0][level - 1];
      }
      if (tag === 'a') {
        const href = attrs.match(/href\s*=\s*["']([^"']*)["']/i);
        if (href) { cur.link = href[1]; cur.U = true; }
      }
      if (['b', 'strong', 'i', 'em', 'u', 'a', 'span', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'p', 'li'].includes(tag)) {
        stack.push(cur);
      }
    }
    pushText(String(html ?? '').slice(last));
    return words;
  }

  _renderHtmlFlow(html, opts) {
    // opts: {leftX, width, topY, align, fill, border, ln}
    // Returns {bottomY, lines, endX, endPageIdx}
    const words = this._htmlWords(html);
    const padL = opts.cell ? this._cellpadding.L : 0;
    const padR = opts.cell ? this._cellpadding.R : 0;
    const innerW = Math.max(0.1, opts.width - padL - padR);
    const measureWord = (wd) => {
      const st = `${wd.bold ? 'B' : ''}${wd.ital ? 'I' : ''}`;
      return this._measurePt(wd.text, wd.family, st, wd.sizePt) / this._kratio;
    };
    // Pre-wrap into visual lines of word runs.
    const visualLines = [];
    let cur = []; let curW = 0;
    const flushLine = () => { visualLines.push(cur); cur = []; curW = 0; };
    for (const wd of words) {
      if (wd.brk) { flushLine(); continue; }
      const ww = measureWord(wd);
      if (cur.length && curW + ww > innerW && !wd.isSpace) flushLine();
      if (wd.isSpace && !cur.length) continue;
      cur.push({ ...wd, w: ww });
      curW += ww;
    }
    if (cur.length || visualLines.length === 0) flushLine();

    const a = String(opts.align || '').toUpperCase();
    let curY = opts.topY;
    let linesDrawn = 0;
    let lastLineTop = opts.topY;
    let minX = opts.leftX + padL;
    let maxX = minX;
    const baseLineH = this.getCellHeight(this.getFontSize(), false);
    // Group lines into page segments for optional fill/border.
    const segments = [];
    let segStartY = curY;
    let segPage = this._pageIdx;
    const segContentStart = this._pages[segPage].content.length;
    let curSeg = { page: segPage, top: segStartY, contentStart: segContentStart, bottom: segStartY };
    segments.push(curSeg);

    for (const lineWords of visualLines) {
      const lineH = Math.max(baseLineH, ...lineWords.map((wd) => (wd.sizePt / this._kratio) * this._cellheightratio), baseLineH);
      if (this._canBreak() && curY + lineH > this._breakTriggerUser() + 1e-6 && curY > this._tmargin + 1e-6) {
        curSeg.bottom = curY;
        this.AddPage();
        curSeg = { page: this._pageIdx, top: this._tmargin, contentStart: this._pages[this._pageIdx].content.length, bottom: this._tmargin };
        segments.push(curSeg);
        curY = this._tmargin;
      }
      const lineW = lineWords.reduce((s, wd) => s + wd.w, 0);
      let tx = opts.leftX + padL;
      if (a === 'C') tx = opts.leftX + padL + Math.max(0, (innerW - lineW) / 2);
      else if (a === 'R') tx = opts.leftX + padL + Math.max(0, innerW - lineW);
      const baseline = curY + this._baselineOffset(lineH);
      let x = tx;
      lastLineTop = curY;
      for (const wd of lineWords) {
        if (wd.isSpace && wd.text === ' ') { x += wd.w; continue; }
        const savedFamily = this._fontfamily; const savedStyle = this._fontstyle;
        const savedDecor = { ...this._fontdecor }; const savedSize = this._fontsizept;
        const savedColor = this._textcolor;
        this._fontfamily = wd.family || this._fontfamily;
        this._fontstyle = `${wd.bold ? 'B' : ''}${wd.ital ? 'I' : ''}`;
        this._fontdecor = { U: !!wd.under, D: false, O: false };
        this._fontsizept = wd.sizePt;
        if (wd.link) this._textcolor = this._colorFromArray(this._htmllinkcolor);
        this._drawTextRun(wd.text, x, baseline, {});
        if (wd.link) this._attachLink(wd.link, x, curY, wd.w, lineH);
        this._fontfamily = savedFamily; this._fontstyle = savedStyle;
        this._fontdecor = savedDecor; this._fontsizept = savedSize; this._textcolor = savedColor;
        x += wd.w;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
      curY += lineH;
      linesDrawn++;
      curSeg.bottom = curY;
    }
    // Box segments (fill/border) inserted before each segment's text.
    if (opts.fill || (opts.border && opts.border !== 0)) {
      for (const seg of segments) {
        const segH = seg.bottom - seg.top;
        if (segH <= 0) continue;
        const saved = this._pageIdx;
        this._pageIdx = seg.page;
        const ops = this._boxOps(opts.leftX, seg.top, opts.width, segH, opts.border, opts.fill);
        if (ops) this._pages[seg.page].content.splice(Math.min(seg.contentStart, this._pages[seg.page].content.length), 0, ops);
        this._pageIdx = saved;
      }
    }
    return { bottomY: curY, lines: linesDrawn, endX: maxX, lastLineTop };
  }

  writeHTML(html, ln = true, fill = false, reseth = true, cell = false, align = '') {
    this._requirePage();
    void reseth;
    const padL = cell ? this._cellpadding.L : 0;
    const leftX = cell ? this._x : this._lmargin;
    let width = Math.max(0.1, this.getPageWidth() - this._rmargin - this._x);
    if (!cell) width = Math.max(0.1, this.getPageWidth() - this._rmargin - this._lmargin);
    const startY = this._y;
    const startX = this._x;
    const res = this._renderHtmlFlow(String(html ?? ''), {
      leftX, width, topY: startY, align, fill, border: 0, cell,
    });
    void padL;
    this._lasth = this.getCellHeight(this.getFontSize(), false);
    if (ln) {
      this._y = res.bottomY;
      this._x = this._rtl ? this.getPageWidth() - this._rmargin : this._lmargin;
    } else {
      this._y = res.lastLineTop;
      this._x = Math.max(this._lmargin, res.endX - this._cellpadding.L);
    }
    void startX;
    return res.lines;
  }

  writeHTMLCell(w, h, x = '', y = '', html = '', border = 0, ln = 0, fill = false, reseth = true, align = '', autopadding = true) {
    this._requirePage();
    void reseth; void autopadding; void h;
    const startPageIdx = this._pageIdx;
    const startX = x === '' || x === null || x === undefined ? this._x : Number(x);
    const startY = y === '' || y === null || y === undefined ? this._y : Number(y);
    let width = Number(w) || 0;
    if (width <= 0) width = Math.max(0, this.getPageWidth() - this._rmargin - startX);
    this._x = startX; this._y = startY;
    const res = this._renderHtmlFlow(String(html ?? ''), {
      leftX: startX, width, topY: startY, align, fill, border, cell: true,
    });
    this._lasth = this.getCellHeight(this.getFontSize(), false);
    const l = Number(ln) || 0;
    if (l === 0) {
      if (this._pageIdx > startPageIdx) this.setPage(startPageIdx + 1);
      this._y = startY;
      this._x = startX + width + this._cellmargin.L + this._cellmargin.R;
    } else {
      this._y = res.bottomY + this._cellmargin.B;
      if (l === 2) this._x = startX + width;
      else this._x = this._rtl ? this.getPageWidth() - this._rmargin : this._lmargin;
    }
    return res.lines;
  }

  // --------------------------------------------------------------
  // Links / annotations / bookmarks
  // --------------------------------------------------------------

  AddLink() {
    const id = ++this._linkSeq;
    this._internalLinks.set(id, { pageIdx: this._pageIdx, y: this._y });
    return id;
  }

  setLink(link, y = 0, page = -1) {
    const pid = page === -1 || page === null || page === undefined ? this._pageIdx : Number(page) - 1;
    this._internalLinks.set(link, { pageIdx: pid, y: Number(y) || this._tmargin });
    return link;
  }

  Link(x, y, w, h, link, spaces = 0) {
    void spaces;
    this._attachLink(link, Number(x), Number(y), Number(w), Number(h));
  }

  _attachLink(link, x, y, w, h) {
    if (link === '' || link === null || link === undefined) return;
    const page = this._pages[this._pageIdx];
    if (!page) return;
    const annot = { type: 'link', rect: [x, y, x + w, y + h], objNum: this._alloc() };
    if (typeof link === 'number' || (typeof link === 'string' && this._internalLinks.has(Number(link)) && /^\d+$/.test(link))) {
      const dest = this._internalLinks.get(typeof link === 'number' ? link : Number(link));
      annot.dest = dest || { pageIdx: this._pageIdx, y };
    } else {
      annot.uri = String(link);
    }
    page.annots.push(annot);
  }

  Annotation(x, y, w, h, text, opt = { Subtype: 'Text' }, spaces = 0) {
    void spaces;
    const page = this._pages[this._pageIdx];
    if (!page) return;
    page.annots.push({
      type: 'annot',
      subtype: opt.Subtype || opt.subtype || 'Text',
      rect: [Number(x), Number(y), Number(x) + Number(w), Number(y) + Number(h)],
      contents: String(text ?? ''),
      objNum: this._alloc(),
    });
  }

  setBookmark(title, level = 0, y = -1, page = -1) {
    const pageIdx = page === -1 || page === null || page === undefined ? this._pageIdx : Number(page) - 1;
    const yy = y === -1 || y === null || y === undefined ? this._y : Number(y);
    this._bookmarks.push({ title: String(title ?? ''), level: Math.max(0, Number(level) || 0), pageIdx, y: yy });
    return this._bookmarks.length;
  }

  Bookmark(title, level = 0, y = -1, page = -1, _style = '') { return this.setBookmark(title, level, y, page); }

  setDestination(name, y = -1, page = '', x = -1) {
    const pageIdx = page === '' || page === null || page === undefined || page === -1 ? this._pageIdx : Number(page) - 1;
    this._destinations.set(String(name), {
      pageIdx,
      y: y === -1 || y === null || y === undefined ? this._tmargin : Number(y),
      x: x === -1 || x === null || x === undefined ? 0 : Number(x),
    });
  }
  getDestination() { return Object.fromEntries(this._destinations); }

  // --------------------------------------------------------------
  // Graphics
  // --------------------------------------------------------------

  setLineWidth(width) { this._linewidth = Number(width) || 0; }
  GetLineWidth() { return this._linewidth; }

  setLineStyle(style, ret = false) {
    const parsed = this._styleToLineStyle(style);
    if (parsed) this._linestyle = { ...this._linestyle, ...parsed };
    if (ret) {
      const st = this._linestyle;
      const dashArr = Array.isArray(st.dash) ? `[${st.dash.map((d) => fmt(this._pt(d))).join(' ')}]` : '[]';
      return `${dashArr} ${fmt(this._pt(st.phase ?? 0))} d`;
    }
  }

  _shapeStyle(lineStyle, fillColor) {
    const parsed = this._styleToLineStyle(lineStyle) || {};
    if (Array.isArray(fillColor) && fillColor.length) parsed.colorObjFill = this._colorFromArray(fillColor);
    return parsed;
  }

  _paintPath(ops, style, lineStyle, fillColor) {
    const st = { ...(lineStyle || {}) };
    if (fillColor && Array.isArray(fillColor) && fillColor.length) st.fillColorObj = this._colorFromArray(fillColor);
    let head = '';
    let paint;
    const mode = String(style ?? '').toUpperCase();
    const fillC = st.fillColorObj || this._fillcolor;
    if (mode.includes('F') || mode === 'B') head += `${this._colorOp(fillC, false)} `;
    if (mode === '' || mode.includes('D') || mode === 'S') head += `${this._lineOps(st)} `;
    if (mode === 'F') paint = 'f';
    else if (mode.includes('F') && (mode.includes('D') || mode === 'B')) paint = 'B';
    else if (mode.includes('F')) paint = 'f';
    else paint = 'S';
    this._emit(`${head}${ops} ${paint}`);
  }

  Line(x1, y1, x2, y2, style = []) {
    if (!this._pages.length) return;
    let st = null;
    if (style && typeof style === 'object' && !Array.isArray(style) && Object.keys(style).length) {
      st = this._styleToLineStyle(style);
      if (st) this._linestyle = { ...this._linestyle, ...st };
    }
    const ops = `${this._lineOps(null)} ${this._moveTo(x1, y1)} ${this._lineTo(x2, y2)} S`;
    this._emit(ops);
  }

  Rect(x, y, w, h, style = '', borderStyle = [], fillColor = []) {
    if (!this._pages.length) return;
    const st = this._shapeStyle(borderStyle, fillColor);
    // Per-side border styles: draw each side as a line.
    if (borderStyle && typeof borderStyle === 'object' && !Array.isArray(borderStyle) &&
        ['L', 'T', 'R', 'B'].some((k) => borderStyle[k] !== undefined)) {
      const mode = String(style ?? '').toUpperCase();
      if (mode.includes('F') || mode === 'B') {
        const fillC = st.fillColorObj || this._fillcolor;
        this._emit(`${this._colorOp(fillC, false)} ${this._moveTo(x, y)} ${this._lineTo(x + w, y)} ${this._lineTo(x + w, y + h)} ${this._lineTo(x, y + h)} h f`);
      }
      if (borderStyle.L) this.Line(x, y, x, y + h, borderStyle.L);
      if (borderStyle.T) this.Line(x, y, x + w, y, borderStyle.T);
      if (borderStyle.R) this.Line(x + w, y, x + w, y + h, borderStyle.R);
      if (borderStyle.B) this.Line(x, y + h, x + w, y + h, borderStyle.B);
      return;
    }
    const ops = `${this._moveTo(x, y)} ${this._lineTo(x + w, y)} ${this._lineTo(x + w, y + h)} ${this._lineTo(x, y + h)} h`;
    this._paintPath(ops, style === '' ? 'D' : style, st, fillColor);
  }

  Curve(x0, y0, x1, y1, x2, y2, x3, y3, style = '', lineStyle = [], fillColor = []) {
    if (!this._pages.length) return;
    const st = this._shapeStyle(lineStyle, fillColor);
    const ops = `${this._moveTo(x0, y0)} ${this._curveTo(x1, y1, x2, y2, x3, y3)}`;
    this._paintPath(ops, style === '' ? 'D' : style, st, fillColor);
  }

  Polycurve(x0, y0, segments, style = '', lineStyle = [], fillColor = []) {
    if (!this._pages.length) return;
    const st = this._shapeStyle(lineStyle, fillColor);
    let ops = this._moveTo(x0, y0);
    for (const seg of segments || []) {
      if (Array.isArray(seg) && seg.length >= 6) ops += ` ${this._curveTo(seg[0], seg[1], seg[2], seg[3], seg[4], seg[5])}`;
    }
    this._paintPath(ops, style === '' ? 'D' : style, st, fillColor);
  }

  Ellipse(x0, y0, rx, ry = 0, angle = 0, astart = 0, afinish = 360, style = '', lineStyle = [], fillColor = [], nc = 2) {
    void nc;
    if (!this._pages.length) return;
    const vrad = Number(ry) > 0 ? Number(ry) : Number(rx);
    const st = this._shapeStyle(lineStyle, fillColor);
    let ops = this._arcOps(Number(x0), Number(y0), Number(rx), vrad, Number(angle) || 0, Number(astart) || 0, Number(afinish) === 0 ? 360 : Number(afinish));
    if (Number(astart) === 0 && Number(afinish) >= 360) ops += ' h';
    this._paintPath(ops, style === '' ? 'D' : style, st, fillColor);
  }

  Circle(x0, y0, r, angstr = 0, angend = 360, style = '', lineStyle = [], fillColor = [], nc = 2) {
    return this.Ellipse(x0, y0, r, r, 0, angstr, angend, style, lineStyle, fillColor, nc);
  }

  PolyLine(p, style = '', lineStyle = [], fillColor = []) {
    if (!this._pages.length) return;
    const st = this._shapeStyle(lineStyle, fillColor);
    const pts = Array.isArray(p) ? p : [];
    let ops = '';
    for (let i = 0; i + 1 < pts.length; i += 2) {
      ops += `${i === 0 ? this._moveTo(pts[i], pts[i + 1]) : this._lineTo(pts[i], pts[i + 1])} `;
    }
    this._paintPath(ops.trim(), style === '' ? 'D' : style, st, fillColor);
  }

  Polygon(p, style = '', lineStyle = [], fillColor = [], closed = true) {
    if (!this._pages.length) return;
    const st = this._shapeStyle(lineStyle, fillColor);
    const pts = Array.isArray(p) ? p : [];
    let ops = '';
    for (let i = 0; i + 1 < pts.length; i += 2) {
      ops += `${i === 0 ? this._moveTo(pts[i], pts[i + 1]) : this._lineTo(pts[i], pts[i + 1])} `;
    }
    if (closed) ops += 'h ';
    this._paintPath(ops.trim(), style === '' ? 'D' : style, st, fillColor);
  }

  RegularPolygon(x0, y0, r, ns, angle = 0, drawCircle = false, style = '', lineStyle = [], fillColor = [], circleStyle = '', circleOutLineStyle = [], circleFillColor = []) {
    const n = Math.max(3, Number(ns) || 3);
    const pts = [];
    for (let i = 0; i < n; i++) {
      const t = (((-90 + (Number(angle) || 0)) + (360 / n) * i) * Math.PI) / 180;
      pts.push(Number(x0) + r * Math.cos(t), Number(y0) + r * Math.sin(t));
    }
    if (drawCircle) this.Circle(x0, y0, r, 0, 360, circleStyle === '' ? 'D' : circleStyle, circleOutLineStyle, circleFillColor);
    else if (circleStyle || (circleOutLineStyle && Object.keys(circleOutLineStyle).length)) {
      this.Circle(x0, y0, r, 0, 360, circleStyle === '' ? 'D' : circleStyle, circleOutLineStyle, circleFillColor);
    }
    this.Polygon(pts, style === '' ? 'D' : style, lineStyle, fillColor, true);
  }

  StarPolygon(x0, y0, r, nv, ng, angle = 0, drawCircle = false, style = '', lineStyle = [], fillColor = [], circleStyle = '', circleOutLineStyle = [], circleFillColor = []) {
    const n = Math.max(3, Number(nv) || 5);
    const step = Math.max(1, Number(ng) || 2);
    const outer = [];
    for (let i = 0; i < n; i++) {
      const t = (((-90 + (Number(angle) || 0)) + (360 / n) * i) * Math.PI) / 180;
      outer.push([Number(x0) + r * Math.cos(t), Number(y0) + r * Math.sin(t)]);
    }
    const seq = [];
    let idx = 0;
    const seen = new Set();
    while (!seen.has(idx)) { seen.add(idx); seq.push(outer[idx]); idx = (idx + step) % n; }
    const flat = seq.flat();
    if (drawCircle) this.Circle(x0, y0, r, 0, 360, circleStyle === '' ? 'D' : circleStyle, circleOutLineStyle, circleFillColor);
    this.Polygon(flat, style === '' ? 'D' : style, lineStyle, fillColor, true);
  }

  RoundedRect(x, y, w, h, r, roundCorner = '1111', style = '', borderStyle = [], fillColor = []) {
    this.RoundedRectXY(x, y, w, h, r, r, roundCorner, style, borderStyle, fillColor);
  }

  RoundedRectXY(x, y, w, h, rx, ry, roundCorner = '1111', style = '', borderStyle = [], fillColor = []) {
    if (!this._pages.length) return;
    const st = this._shapeStyle(borderStyle, fillColor);
    const corners = String(roundCorner ?? '1111').padEnd(4, '1').slice(0, 4);
    const crx = Math.min(Number(rx) || 0, Math.abs(Number(w)) / 2);
    const cry = Math.min(Number(ry) || 0, Math.abs(Number(h)) / 2);
    const k = 0.5523;
    const [tlF, trF, brF, blF] = corners.split('').map((c) => c === '1');
    const rxT = tlF ? crx : 0; const ryT = tlF ? cry : 0;
    const rxR = trF ? crx : 0; const ryR = trF ? cry : 0;
    const rxB = brF ? crx : 0; const ryB = brF ? cry : 0;
    const rxL = blF ? crx : 0; const ryL = blF ? cry : 0;
    // Walk clockwise from the top edge, cubic quarter-corners.
    let ops = this._moveTo(x + rxT, y);
    ops += ` ${this._lineTo(x + w - rxR, y)}`;
    if (trF) {
      const cx = x + w - crx; const cy = y + cry;
      ops += ` ${this._curveTo(cx + crx * k, y, x + w, cy - cry * k, x + w, cy)}`;
    }
    ops += ` ${this._lineTo(x + w, y + h - ryB)}`;
    if (brF) {
      const cx = x + w - crx; const cy = y + h - cry;
      ops += ` ${this._curveTo(x + w, cy + cry * k, cx + crx * k, y + h, cx, y + h)}`;
    }
    ops += ` ${this._lineTo(x + rxL, y + h)}`;
    if (blF) {
      const cx = x + crx; const cy = y + h - cry;
      ops += ` ${this._curveTo(cx - crx * k, y + h, x, cy + cry * k, x, cy)}`;
    }
    ops += ` ${this._lineTo(x, y + ryT)}`;
    if (tlF) {
      const cx = x + crx; const cy = y + cry;
      ops += ` ${this._curveTo(x, cy - cry * k, cx - crx * k, y, cx, y)}`;
    }
    ops += ' h';
    this._paintPath(ops, style === '' ? 'D' : style, st, fillColor);
  }

  Arrow(x0, y0, x1, y1, headStyle = 0, armSize = 5, armAngle = 15) {
    if (!this._pages.length) return;
    void headStyle;
    this.Line(x0, y0, x1, y1);
    const ang = Math.atan2(Number(y1) - Number(y0), Number(x1) - Number(x0));
    const spread = (armAngle * Math.PI) / 180;
    const len = Number(armSize) || 5;
    for (const s of [1, -1]) {
      const a = ang + Math.PI + s * spread;
      this.Line(x1, y1, Number(x1) + len * Math.cos(a), Number(y1) + len * Math.sin(a));
    }
  }

  PieSector(x, y, r, angstr, angend, style = '', lineStyle = [], fillColor = []) {
    if (!this._pages.length) return;
    const st = this._shapeStyle(lineStyle, fillColor);
    let ops = this._arcOps(Number(x), Number(y), Number(r), Number(r), 0, Number(angstr) || 0, Number(angend) || 0);
    // Centre -> arc start (line), then the arc, then close.
    ops = `${this._moveTo(x, y)} ${ops.replace(/(\S+ \S+) m/, '$1 l')} h`;
    this._paintPath(ops, style === '' ? 'DF' : style, st, fillColor);
  }

  PieSectorXY(x, y, rx, ry, angstr, angend, style = '', lineStyle = [], fillColor = []) {
    this.PieSector(x, y, rx, angstr, angend, style, lineStyle, fillColor);
  }

  // --------------------------------------------------------------
  // Transforms
  // --------------------------------------------------------------

  StartTransform() { this._ctmStack.push([...this._ctm]); }
  StopTransform() { if (this._ctmStack.length) this._ctm = this._ctmStack.pop(); }

  _compose(m) { this._ctm = matMul(m, this._ctm); }

  _pagePt(xUser, yUser) {
    const page = this._pages[this._pageIdx] || this._defaultPageDims();
    const hPt = page.hPt ?? page.hPt;
    return [this._pt(xUser ?? 0), hPt - this._pt(yUser ?? 0)];
  }

  ScaleX(sx, x = '', y = '') { this.Scale(sx, 100, x, y); }
  ScaleY(sy, x = '', y = '') { this.Scale(100, sy, x, y); }
  ScaleXY(s, x = '', y = '') { this.Scale(s, s, x, y); }
  Scale(sx, sy, x = null, y = null) {
    const cxu = x === null || x === undefined || x === '' ? this._x : Number(x);
    const cyu = y === null || y === undefined || y === '' ? this._y : Number(y);
    const [cx, cy] = this._pagePt(cxu, cyu);
    const fx = (Number(sx) || 100) / 100;
    const fy = (Number(sy) || 100) / 100;
    this._compose([fx, 0, 0, fy, cx * (1 - fx), cy * (1 - fy)]);
  }

  MirrorH(x = null) {
    const xu = x === null || x === undefined || x === '' ? this._x : Number(x);
    const [cx] = this._pagePt(xu, 0);
    this._compose([-1, 0, 0, 1, 2 * cx, 0]);
  }
  MirrorV(y = null) {
    const yu = y === null || y === undefined || y === '' ? this._y : Number(y);
    const [, cy] = this._pagePt(0, yu);
    this._compose([1, 0, 0, -1, 0, 2 * cy]);
  }
  MirrorP(x = null, y = null) { this.MirrorH(x); this.MirrorV(y); }
  MirrorL(angle = 0, x = null, y = null) {
    const xu = x === null || x === undefined || x === '' ? this._x : Number(x);
    const yu = y === null || y === undefined || y === '' ? this._y : Number(y);
    const [cx, cy] = this._pagePt(xu, yu);
    const th = (-(Number(angle) || 0) * Math.PI) / 180; // PDF-space line angle
    const c2 = Math.cos(2 * th); const s2 = Math.sin(2 * th);
    const a = c2; const b = s2; const c = s2; const d = -c2;
    this._compose([a, b, c, d, cx - (a * cx + c * cy), cy - (b * cx + d * cy)]);
  }

  TranslateX(tx) { this._compose([1, 0, 0, 1, this._pt(Number(tx) || 0), 0]); }
  TranslateY(ty) { this._compose([1, 0, 0, 1, 0, -this._pt(Number(ty) || 0)]); }
  Translate(tx, ty) { this._compose([1, 0, 0, 1, this._pt(Number(tx) || 0), -this._pt(Number(ty) || 0)]); }

  Rotate(angle, x = null, y = null) {
    const xu = x === null || x === undefined || x === '' ? this._x : Number(x);
    const yu = y === null || y === undefined || y === '' ? this._y : Number(y);
    const [cx, cy] = this._pagePt(xu, yu);
    const a = (-(Number(angle) || 0) * Math.PI) / 180; // user clockwise -> PDF CCW negative
    const cos = Math.cos(a); const sin = Math.sin(a);
    const m = [cos, sin, -sin, cos, 0, 0];
    m[4] = cx - (m[0] * cx + m[2] * cy);
    m[5] = cy - (m[1] * cx + m[3] * cy);
    this._compose(m);
  }

  SkewX(angleX, x = null, y = null) {
    const xu = x === null || x === undefined || x === '' ? this._x : Number(x);
    const yu = y === null || y === undefined || y === '' ? this._y : Number(y);
    const [cx, cy] = this._pagePt(xu, yu);
    const t = Math.tan(((Number(angleX) || 0) * Math.PI) / 180);
    this._compose([1, 0, t, 1, cx - (cx + t * cy), 0]);
  }
  SkewY(angleY, x = null, y = null) {
    const xu = x === null || x === undefined || x === '' ? this._x : Number(x);
    const yu = y === null || y === undefined || y === '' ? this._y : Number(y);
    const [cx, cy] = this._pagePt(xu, yu);
    const t = Math.tan(((Number(angleY) || 0) * Math.PI) / 180);
    this._compose([1, t, 0, 1, 0, cy - (t * cx + cy)]);
  }
  Skew(angleX, angleY, x = null, y = null) { this.SkewX(angleX, x, y); this.SkewY(angleY, x, y); }

  setVisibility(v) {
    if (!v) notImplemented('optional-content layers (setVisibility)');
  }
  startLayer(..._a) { notImplemented('layers (startLayer)'); }
  endLayer() { notImplemented('layers (endLayer)'); }

  setOverprint(stroking = true, nonstroking = null, mode = 0) {
    this._overprint = { stroking: !!stroking, nonstroking: nonstroking === null ? !!stroking : !!nonstroking, mode: Number(mode) || 0 };
    const params = { OPM: this._overprint.mode };
    if (this._overprint.stroking) params.OP = true;
    if (this._overprint.nonstroking) params.op = true;
    if (this._pages.length) this._emit(`/${this._extGState(params).key} gs`);
  }
  getOverprint() { return { ...this._overprint }; }
  setAlpha(stroking = 1, bm = 'Normal', nonstroking = null, ais = false) {
    this._alphaSet = true;
    this._alpha = {
      stroking: Number(stroking),
      bm: bm || 'Normal',
      nonstroking: nonstroking === null || nonstroking === undefined ? Number(stroking) : Number(nonstroking),
      ais: !!ais,
    };
    if (this._pages.length) {
      const ops = this._applyAlphaOps();
      if (ops) this._emit(ops);
    }
  }
  getAlpha() { return { ...this._alpha }; }
  setJPEGQuality(_quality) { /* JPEG data is embedded unchanged */ }

  colorRegistrationBar(..._a) { notImplemented('colour registration bars'); }
  cropMark(..._a) { notImplemented('crop marks'); }
  registrationMark(..._a) { notImplemented('registration marks'); }
  registrationMarkCMYK(..._a) { notImplemented('registration marks'); }
  LinearGradient(..._a) { notImplemented('gradients'); }
  RadialGradient(..._a) { notImplemented('gradients'); }
  CoonsPatchMesh(..._a) { notImplemented('gradients'); }
  Gradient(..._a) { notImplemented('gradients'); }

  // --------------------------------------------------------------
  // Images
  // --------------------------------------------------------------

  _loadImageData(file) {
    // file: local path, '@'+binary string, or data: URI.
    if (typeof file === 'string' && file.startsWith('@')) {
      return Buffer.from(file.slice(1), 'latin1');
    }
    if (typeof file === 'string' && file.startsWith('data:')) {
      const comma = file.indexOf(',');
      const meta = file.slice(0, comma);
      const data = file.slice(comma + 1);
      return meta.includes('base64') ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data), 'latin1');
    }
    if (Buffer.isBuffer(file) || file instanceof Uint8Array) return Buffer.from(file);
    return fs.readFileSync(String(file));
  }

  Image(file, x = '', y = '', w = 0, h = 0, type = '', fitbox = false, palign = '', dpi = 0, _palign = '', _ismask = false, _imgmask = false, _border = 0, _fitonpage = false) {
    this._requirePage();
    void type; void _palign; void _ismask; void _imgmask; void _border; void _fitonpage; void dpi;
    let buf;
    try { buf = this._loadImageData(file); }
    catch (e) { this.Error(`Unable to load image '${file}': ${e.message}`); }
    let img;
    if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) {
      const dec = decodePng(buf);
      img = {
        width: dec.width, height: dec.height, colorSpace: dec.colorSpace, bits: dec.bits,
        filter: 'FlateDecode', data: zlib.deflateSync(dec.data), extra: '',
        alphaData: dec.alpha ? zlib.deflateSync(dec.alpha) : null,
      };
    } else {
      const info = jpegInfo(buf);
      const cs = info.components === 1 ? 'DeviceGray' : info.components === 4 ? 'DeviceCMYK' : 'DeviceRGB';
      img = {
        width: info.width, height: info.height, colorSpace: cs, bits: 8,
        filter: 'DCTDecode', data: buf,
        extra: info.components === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : '',
        alphaData: null,
      };
    }
    const key = `Im${this._images.length + 1}`;
    img.key = key;
    img.num = this._alloc();
    if (img.alphaData) {
      img.smaskNum = this._alloc();
      img.smask = { width: img.width, height: img.height, data: img.alphaData };
    }
    this._images.push(img);

    // Resolve target size in user units.
    const pxW = img.width; const pxH = img.height;
    let tw = Number(w) || 0;
    let th = Number(h) || 0;
    const naturalW = pxW / (this._kratio * this._imgscale);
    const naturalH = pxH / (this._kratio * this._imgscale);
    if (tw <= 0 && th <= 0) { tw = naturalW; th = naturalH; }
    else if (tw <= 0) { tw = th * (pxW / pxH); }
    else if (th <= 0) { th = tw * (pxH / pxW); }
    if (fitbox) {
      const bw = Array.isArray(fitbox) ? Number(fitbox[0]) || tw : tw;
      const bh = Array.isArray(fitbox) ? Number(fitbox[1]) || th : th;
      const s = Math.min(bw / tw, bh / th, 1);
      tw *= s; th *= s;
    }

    const ix = x === '' || x === null || x === undefined ? this._x : Number(x);
    let iy = y === '' || y === null || y === undefined ? this._y : Number(y);
    if (this._canBreak() && iy + th > this._breakTriggerUser() + 1e-6 && iy > this._tmargin + 1e-6) {
      this.AddPage();
      iy = this._tmargin;
    }
    const drawX = ix; const drawY = iy;
    // Honour palign horizontally when a box width is implicit: only 'C'/'R' shift within the available width.
    let finalX = drawX;
    const availW = this.getPageWidth() - this._rmargin - drawX;
    const pa = String(palign || '').toUpperCase();
    if (pa === 'C') finalX = drawX + Math.max(0, (availW - tw) / 2);
    else if (pa === 'R') finalX = drawX + Math.max(0, availW - tw);

    const [px, pyTop] = this._pp(finalX, drawY);
    const pw = this._pt(tw); const ph = this._pt(th);
    const m = this._ctm;
    // Image unit square -> target rect, then current transform.
    const corners = [
      matApply(m, px, pyTop - ph), matApply(m, px + pw, pyTop - ph),
      matApply(m, px, pyTop), matApply(m, px + pw, pyTop),
    ];
    void corners;
    // PDF: cm maps the unit square; with a transform we must bake
    // it: build matrix from transformed corners.
    const [x0, y0] = matApply(m, px, pyTop - ph);
    const [x1, y1] = matApply(m, px + pw, pyTop - ph);
    const [x2, y2] = matApply(m, px, pyTop);
    const a = x1 - x0; const b = y1 - y0;
    const c = x2 - x0; const d = y2 - y0;
    this._emit(`q ${fmt(a)} ${fmt(b)} ${fmt(c)} ${fmt(d)} ${fmt(x0)} ${fmt(y0)} cm /${key} Do Q`);
    this._imgrbx = finalX + tw;
    this._imgrby = drawY + th;
    this._lasth = th;
    return [tw, th];
  }

  ImageSVG(..._a) { notImplemented('SVG images (ImageSVG)'); }
  ImageEps(..._a) { notImplemented('EPS images (ImageEps)'); }
  setRasterizeVectorImages(_r) { /* accepted */ }

  // --------------------------------------------------------------
  // Bookmarks / TOC / columns / templates / forms (stubs)
  // --------------------------------------------------------------

  addTOC(..._a) { notImplemented('table of contents (addTOC)'); }
  addHTMLTOC(..._a) { notImplemented('HTML table of contents (addHTMLTOC)'); }
  setEqualColumns(..._a) { notImplemented('page columns'); }
  resetColumns() { notImplemented('page columns'); }
  setColumnsArray(..._a) { notImplemented('page columns'); }
  selectColumn(..._a) { notImplemented('page columns'); }
  getColumn() { return 0; }
  getNumberOfColumns() { return 1; }
  getPageRegions() { return []; }
  setPageRegions(..._a) { notImplemented('page regions'); }
  addPageRegion(..._a) { notImplemented('page regions'); }
  removePageRegion(..._a) { /* accepted */ }

  startTemplate(..._a) { notImplemented('templates (startTemplate)'); }
  endTemplate(..._a) { notImplemented('templates (endTemplate)'); }
  printTemplate(..._a) { notImplemented('templates (printTemplate)'); }

  write1DBarcode(..._a) { notImplemented('1D barcodes'); }
  write2DBarcode(..._a) { notImplemented('2D barcodes'); }
  setBarcode(..._a) { /* stored state only */ }
  getBarcode() { return null; }

  getAllSpotColorsAlias() { return this.getAllSpotColors(); }

  // Forms / annotations with JS actions
  IncludeJS(..._a) { notImplemented('embedded JavaScript (IncludeJS)'); }
  addJavascriptObject(..._a) { notImplemented('embedded JavaScript objects'); }
  setFormDefaultProp(prop = []) { this._formdefaultprop = prop; }
  getFormDefaultProp() { return this._formdefaultprop || []; }
  TextField(..._a) { notImplemented('AcroForm text fields'); }
  RadioButton(..._a) { notImplemented('AcroForm radio buttons'); }
  ListBox(..._a) { notImplemented('AcroForm list boxes'); }
  ComboBox(..._a) { notImplemented('AcroForm combo boxes'); }
  CheckBox(..._a) { notImplemented('AcroForm check boxes'); }
  Button(..._a) { notImplemented('AcroForm buttons'); }
  EmbedFile(..._a) { notImplemented('embedded files'); }
  EmbedFileFromString(..._a) { notImplemented('embedded files'); }

  setProtection(..._a) { notImplemented('PDF encryption (setProtection)'); }
  setUserRights(..._a) { notImplemented('PDF user rights'); }
  setSignature(..._a) { notImplemented('digital signatures'); }
  setSignatureAppearance(..._a) { notImplemented('digital signatures'); }
  addEmptySignatureAppearance(..._a) { notImplemented('digital signatures'); }
  setTimeStamp(..._a) { notImplemented('signature timestamps'); }

  setExtraXMP(xmp) { this._extraXmp = String(xmp ?? ''); }
  setExtraXMPRDF(xmp) { this.setExtraXMP(xmp); }
  setExtraXMPPdfaextension(xmp) { this.setExtraXMP(xmp); }
  setDocCreationTimestamp(time) { this._creation = toDate(time); }
  setDocModificationTimestamp(time) { this._modification = toDate(time); }
  getDocCreationTimestamp() { return this._creation ? Math.floor(this._creation.getTime() / 1000) : 0; }
  getDocModificationTimestamp() { return this._modification ? Math.floor(this._modification.getTime() / 1000) : 0; }
  setLanguageArray(language) {
    if (language && typeof language === 'object') this._lang = { ...this._lang, ...language };
  }

  setDefaultTableColumns(_cols = 4) { /* accepted */ }
  setCellHeightRatio(h) { this._cellheightratio = Number(h) || 1.25; }
  getCellHeightRatio() { return this._cellheightratio; }

  startTransaction() { notImplemented('transactions'); }
  commitTransaction() { notImplemented('transactions'); }
  rollbackTransaction() { notImplemented('transactions'); }

  // --------------------------------------------------------------
  // Output
  // --------------------------------------------------------------

  Output(name = 'doc.pdf', dest = 'I') {
    const bytes = this._buildPdf();
    const d = String(dest || 'I').toUpperCase();
    this._lastOutputName = String(name).split(/[\\/]/).pop() || 'doc.pdf';
    if (d === 'S') return bytes;
    if (d === 'E') return bytes.toString('base64');
    if (d === 'F' || d === 'FI' || d === 'FD') {
      fs.writeFileSync(String(name), bytes);
      return true;
    }
    // 'I' / 'D' have no HTTP context under Node: return the bytes
    // so the caller can stream/download them itself.
    return bytes;
  }

  getPDFData() { return this._buildPdf(); }
  getPDFFilename() { return this._lastOutputName; }

  _decorate() {
    if (this._decorated) return;
    this._decorated = true;
    this._decorating = true;
    const savedPageIdx = this._pageIdx;
    const savedState = this._saveTextState();
    try {
      for (let i = 0; i < this._pages.length; i++) {
        const page = this._pages[i];
        this._pageIdx = i;
        this._decoratePageNo = i;
        this._x = this._lmargin; this._y = this._tmargin;
        if (page.printHeader) {
          const before = page.content.length;
          this.Header();
          const headerOps = page.content.splice(before);
          page.content.unshift(...headerOps);
        }
        this._pageIdx = i;
        if (page.printFooter) {
          this._x = this._lmargin; this._y = this._tmargin;
          this.Footer();
        }
      }
    } finally {
      this._decorating = false;
      this._decoratePageNo = null;
      this._pageIdx = savedPageIdx;
      this._restoreTextState(savedState);
    }
  }

  _buildPdf() {
    if (this._built) return this._built;
    this._decorate();
    if (!this._pages.length) {
      // Like TCPDF, an empty document still yields a valid file
      // with a single blank page.
      this.AddPage();
      this._decorate();
    }
    const bytes = this._assemble();
    this._built = bytes;
    this._docstate = 3;
    this._closed = true;
    return bytes;
  }

  _assemble() {
    const catalogNum = this._alloc();
    const pagesNum = this._alloc();
    const infoNum = this._alloc();
    const metaNum = this._alloc();

    const pageNums = this._pages.map(() => this._alloc());
    const contentNums = this._pages.map(() => this._alloc());

    // Fonts
    for (const f of this._fonts.values()) {
      this._setObj(f.num, `<< /Type /Font /Subtype /Type1 /BaseFont /${f.name} /Encoding /WinAnsiEncoding >>`);
    }
    // ExtGStates
    for (const g of this._extgstates.values()) {
      const parts = Object.entries(g.dict).map(([k, v]) => `/${k} ${v === true ? 'true' : v}`);
      this._setObj(g.num, `<< /Type /ExtGState ${parts.join(' ')} >>`);
    }
    // Images
    for (const img of this._images) {
      let dict = `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /${img.colorSpace} /BitsPerComponent ${img.bits} /Filter /${img.filter}${img.extra || ''}`;
      if (img.smaskNum) dict += ` /SMask ${img.smaskNum} 0 R`;
      dict += ` /Length ${img.data.length} >>`;
      this._setObj(img.num, Buffer.concat([Buffer.from(dict + '\nstream\n', 'latin1'), img.data, Buffer.from('\nendstream', 'latin1')]));
      if (img.smaskNum) {
        const sd = `<< /Type /XObject /Subtype /Image /Width ${img.smask.width} /Height ${img.smask.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.smask.data.length} >>`;
        this._setObj(img.smaskNum, Buffer.concat([Buffer.from(sd + '\nstream\n', 'latin1'), img.smask.data, Buffer.from('\nendstream', 'latin1')]));
      }
    }

    // Annotations
    const annotNumsPerPage = this._pages.map((page, pi) => {
      return page.annots.map((a) => {
        const [rx1, ry1, rx2, ry2] = a.rect;
        const py1 = this._pages[pi].hPt - this._pt(ry2);
        const py2 = this._pages[pi].hPt - this._pt(ry1);
        const rect = `[${fmt(this._pt(rx1))} ${fmt(py1)} ${fmt(this._pt(rx2))} ${fmt(py2)}]`;
        if (a.type === 'link') {
          if (a.uri !== undefined) {
            this._setObj(a.objNum, `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /A << /S /URI /URI (${pdfText(a.uri)}) >> >>`);
          } else {
            const dest = a.dest || { pageIdx: pi, y: this._tmargin };
            const dpage = pageNums[Math.max(0, Math.min(dest.pageIdx, this._pages.length - 1))];
            const dy = this._pages[dest.pageIdx]?.hPt ?? this._pages[pi].hPt;
            this._setObj(a.objNum, `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /Dest [${dpage} 0 R /XYZ 0 ${fmt(dy - this._pt(dest.y || 0))} 0] >>`);
          }
        } else {
          this._setObj(a.objNum, `<< /Type /Annot /Subtype /${a.subtype} /Rect ${rect} /Contents (${pdfText(a.contents)}) /Open false >>`);
        }
        return a.objNum;
      });
    });

    // Pages + content streams
    const fontRes = [...this._fonts.values()].map((f) => `/${f.key} ${f.num} 0 R`).join(' ');
    const imgRes = this._images.map((im) => `/${im.key} ${im.num} 0 R`).join(' ');
    const gstateRes = [...this._extgstates.values()].map((g) => `/${g.key} ${g.num} 0 R`).join(' ');
    const resources = `<< /Font << ${fontRes} >>${imgRes ? ` /XObject << ${imgRes} >>` : ''}${gstateRes ? ` /ExtGState << ${gstateRes} >>` : ''} >>`;

    this._pages.forEach((page, i) => {
      const annots = annotNumsPerPage[i].length ? ` /Annots [${annotNumsPerPage[i].map((n) => `${n} 0 R`).join(' ')}]` : '';
      this._setObj(pageNums[i],
        `<< /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 ${fmt(page.wPt)} ${fmt(page.hPt)}] /Contents ${contentNums[i]} 0 R /Resources ${resources}${annots} >>`);
      let data = Buffer.from(page.content.join('\n'), 'latin1');
      let filter = '';
      if (this._compress) { data = zlib.deflateSync(data); filter = ' /Filter /FlateDecode'; }
      this._setObj(contentNums[i], Buffer.concat([
        Buffer.from(`<< /Length ${data.length}${filter} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1'),
      ]));
    });

    this._setObj(pagesNum, `<< /Type /Pages /Kids [${pageNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageNums.length} >>`);

    // Outline (bookmarks)
    let outlinesRef = '';
    if (this._bookmarks.length) {
      const items = this._bookmarks.map((b) => ({ ...b, num: this._alloc(), children: [], parent: null }));
      const roots = [];
      const stack = [];
      for (const it of items) {
        while (stack.length && stack[stack.length - 1].level >= it.level) stack.pop();
        it.parent = stack.length ? stack[stack.length - 1] : null;
        if (it.parent) it.parent.children.push(it); else roots.push(it);
        stack.push(it);
      }
      const outlinesNum = this._alloc();
      const countDesc = (it) => it.children.reduce((s, c) => s + 1 + countDesc(c), 0);
      const writeItem = (it, siblings, idx) => {
        const prev = idx > 0 ? siblings[idx - 1] : null;
        const next = idx < siblings.length - 1 ? siblings[idx + 1] : null;
        const destPageIdx = Math.max(0, Math.min(it.pageIdx ?? 0, this._pages.length - 1));
        const dpage = pageNums[destPageIdx];
        const dy = (this._pages[destPageIdx]?.hPt ?? 0) - this._pt(it.y || 0);
        let s = `<< /Title ${pdfUtf16Hex(it.title)} /Parent ${it.parent ? it.parent.num : outlinesNum} 0 R`;
        if (prev) s += ` /Prev ${prev.num} 0 R`;
        if (next) s += ` /Next ${next.num} 0 R`;
        if (it.children.length) {
          s += ` /First ${it.children[0].num} 0 R /Last ${it.children[it.children.length - 1].num} 0 R /Count ${countDesc(it)}`;
        }
        s += ` /Dest [${dpage} 0 R /XYZ 0 ${fmt(dy)} 0] >>`;
        this._setObj(it.num, s);
        it.children.forEach((c, ci) => writeItem(c, it.children, ci));
      };
      roots.forEach((r, ri) => writeItem(r, roots, ri));
      this._setObj(outlinesNum, `<< /Type /Outlines /First ${roots[0].num} 0 R /Last ${roots[roots.length - 1].num} 0 R /Count ${items.length} >>`);
      outlinesRef = ` /Outlines ${outlinesNum} 0 R /PageMode /UseOutlines`;
    }

    // Named destinations
    let destsRef = '';
    if (this._destinations.size) {
      const entries = [...this._destinations.entries()].map(([name, d]) => {
        const pidx = Math.max(0, Math.min(d.pageIdx ?? 0, this._pages.length - 1));
        const dy = (this._pages[pidx]?.hPt ?? 0) - this._pt(d.y || 0);
        return `/${name.replace(/[^A-Za-z0-9_-]/g, '_')} [${pageNums[pidx]} 0 R /XYZ ${fmt(this._pt(d.x || 0))} ${fmt(dy)} 0]`;
      }).join(' ');
      destsRef = ` /Dests << ${entries} >>`;
    }

    // Viewer preferences / display mode
    let viewerRef = '';
    const dm = this._displaymode;
    const validLayouts = ['SinglePage', 'OneColumn', 'TwoColumnLeft', 'TwoColumnRight', 'TwoPageLeft', 'TwoPageRight'];
    if (validLayouts.includes(dm.layout)) viewerRef += ` /PageLayout /${dm.layout}`;
    if (dm.mode && dm.mode !== 'UseNone') viewerRef += ` /PageMode /${dm.mode}`;
    if (typeof dm.zoom === 'number' && dm.zoom > 0) {
      viewerRef += ` /OpenAction [${pageNums[0]} 0 R /XYZ null null ${fmt(dm.zoom / 100)}]`;
    } else if (dm.zoom === 'fullwidth') {
      viewerRef += ` /OpenAction [${pageNums[0]} 0 R /FitH null]`;
    }

    this._setObj(catalogNum, `<< /Type /Catalog /Pages ${pagesNum} 0 R${outlinesRef}${destsRef}${viewerRef} /Metadata ${metaNum} 0 R >>`);

    // Info dictionary
    const now = new Date();
    const creation = this._creation || now;
    const modification = this._modification || now;
    const info = [
      `/Title ${pdfUtf16Hex(this._title)}`,
      `/Subject ${pdfUtf16Hex(this._subject)}`,
      `/Author ${pdfUtf16Hex(this._author)}`,
      `/Creator ${pdfUtf16Hex(this._creator)}`,
      `/Producer ${pdfUtf16Hex(this._producer)}`,
      `/Keywords ${pdfUtf16Hex(this._keywords)}`,
      `/CreationDate (${pdfDate(creation)})`,
      `/ModDate (${pdfDate(modification)})`,
      '/Trapped /False',
    ].join(' ');
    this._setObj(infoNum, `<< ${info} >>`);

    // XMP metadata
    const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n` +
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
      `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/">` +
      `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escXml(this._title)}</rdf:li></rdf:Alt></dc:title>` +
      `<dc:creator><rdf:Seq><rdf:li>${escXml(this._author)}</rdf:li></rdf:Seq></dc:creator>` +
      `<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${escXml(this._subject)}</rdf:li></rdf:Alt></dc:description>` +
      `<pdf:Producer>${escXml(this._producer)}</pdf:Producer>` +
      `<xmp:CreatorTool>${escXml(this._creator)}</xmp:CreatorTool>` +
      `<xmp:CreateDate>${creation.toISOString().replace(/\.\d+Z$/, 'Z')}</xmp:CreateDate>` +
      `<xmp:ModifyDate>${modification.toISOString().replace(/\.\d+Z$/, 'Z')}</xmp:ModifyDate>` +
      `</rdf:Description></rdf:RDF></x:xmpmeta>\n<?xpacket end="w"?>`;
    const xmpData = Buffer.from(xmp + (this._extraXmp ? `\n${this._extraXmp}` : ''), 'utf8');
    this._setObj(metaNum, Buffer.concat([
      Buffer.from(`<< /Type /Metadata /Subtype /XML /Length ${xmpData.length} >>\nstream\n`, 'latin1'),
      xmpData,
      Buffer.from('\nendstream', 'latin1'),
    ]));

    // Serialise with xref table
    const version = this._pdfversion === '2.0' ? '2.0' : this._pdfversion;
    const chunks = [];
    const header = Buffer.from(`%PDF-${version}\n%\xE2\xE3\xCF\xD3\n`, 'latin1');
    chunks.push(header);
    let offset = header.length;
    const offsets = [0];
    for (let i = 0; i < this._objects.length; i++) {
      const num = i + 1;
      const objHeader = Buffer.from(`${num} 0 obj\n`, 'latin1');
      const body = this._objects[i];
      if (body === null || body === undefined) throw new Error(`TCPDF.js: internal error - object ${num} was not filled`);
      const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'latin1');
      const footer = Buffer.from('\nendobj\n', 'latin1');
      offsets[num] = offset;
      chunks.push(objHeader, bodyBuf, footer);
      offset += objHeader.length + bodyBuf.length + footer.length;
    }
    const xrefPos = offset;
    let xref = `xref\n0 ${this._objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= this._objects.length; i++) {
      xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    xref += `trailer\n<< /Size ${this._objects.length + 1} /Root ${catalogNum} 0 R /Info ${infoNum} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    chunks.push(Buffer.from(xref, 'latin1'));
    return Buffer.concat(chunks);
  }
}

// Shadow pass for _drawTextRun (separate to keep the recursion guard simple)
function renderShadow(self, txt, x, y, sizePt, res, color, opts) {
  let ops = `BT /${res.key} ${fmt(sizePt)} Tf ${self._colorOp(color, false)}`;
  const [px, py] = self._pp(x, y);
  const c = self._ctm;
  const tm = (c[0] === 1 && c[1] === 0 && c[2] === 0 && c[3] === 1 && c[4] === 0 && c[5] === 0)
    ? `1 0 0 1 ${fmt(px)} ${fmt(py)}`
    : `${fmt(c[0])} ${fmt(c[1])} ${fmt(c[2])} ${fmt(c[3])} ${fmt(px)} ${fmt(py)}`;
  ops += ` ${tm} Tm (${pdfText(txt)}) Tj ET`;
  void opts;
  return ops;
}

// camelCase aliases (the PHP names above remain the primary API).
const ALIASES = {
  addPage: 'AddPage', endPage: 'endPage', startPage: 'startPage',
  setPage: 'setPage', getPage: 'getPage', lastPage: 'lastPage',
  deletePage: 'deletePage', copyPage: 'copyPage', movePage: 'movePage',
  setMargins: 'setMargins', setMargin: 'setMargins',
  getMargins: 'getMargins', getOriginalMargins: 'getOriginalMargins',
  setAutoPageBreak: 'setAutoPageBreak', getAutoPageBreak: 'getAutoPageBreak',
  setPrintHeader: 'setPrintHeader', setPrintFooter: 'setPrintFooter',
  setHeaderData: 'setHeaderData', setFooterData: 'setFooterData',
  setHeaderMargin: 'setHeaderMargin', setFooterMargin: 'setFooterMargin',
  setFont: 'setFont', setFontSize: 'setFontSize',
  getStringWidth: 'GetStringWidth', getCharWidth: 'GetCharWidth',
  getNumChars: 'GetNumChars', getNumLines: 'getNumLines', getStringHeight: 'getStringHeight',
  cell: 'Cell', multiCell: 'MultiCell', write: 'Write', text: 'Text',
  writeHTML: 'writeHTML', writeHTMLCell: 'writeHTMLCell',
  setTextColor: 'setTextColor', setDrawColor: 'setDrawColor', setFillColor: 'setFillColor',
  setTextColorArray: 'setTextColorArray', setDrawColorArray: 'setDrawColorArray', setFillColorArray: 'setFillColorArray',
  setColor: 'setColor', setColorArray: 'setColorArray',
  line: 'Line', rect: 'Rect', curve: 'Curve', ellipse: 'Ellipse', circle: 'Circle',
  polygon: 'Polygon', polyLine: 'PolyLine', roundedRect: 'RoundedRect', roundedRectXY: 'RoundedRectXY',
  arrow: 'Arrow', pieSector: 'PieSector',
  startTransform: 'StartTransform', stopTransform: 'StopTransform',
  scale: 'Scale', scaleX: 'ScaleX', scaleY: 'ScaleY', scaleXY: 'ScaleXY',
  translate: 'Translate', translateX: 'TranslateX', translateY: 'TranslateY',
  rotate: 'Rotate', mirrorH: 'MirrorH', mirrorV: 'MirrorV', mirrorP: 'MirrorP', mirrorL: 'MirrorL',
  skew: 'Skew', skewX: 'SkewX', skewY: 'SkewY',
  setLineWidth: 'setLineWidth', getLineWidth: 'GetLineWidth', setLineStyle: 'setLineStyle',
  setAlpha: 'setAlpha', getAlpha: 'getAlpha', setOverprint: 'setOverprint',
  image: 'Image', ln: 'Ln', getX: 'GetX', getY: 'GetY',
  setX: 'setX', setY: 'setY', setXY: 'setXY', setAbsXY: 'setAbsXY', setAbsX: 'setAbsX', setAbsY: 'setAbsY',
  getPageWidth: 'getPageWidth', getPageHeight: 'getPageHeight', getNumPages: 'getNumPages',
  pageNo: 'PageNo', output: 'Output', getPDFData: 'getPDFData', getPdfData: 'getPDFData',
  setTitle: 'setTitle', setAuthor: 'setAuthor', setCreator: 'setCreator',
  setSubject: 'setSubject', setKeywords: 'setKeywords',
  setProtection: 'setProtection', close: 'Close', open: 'Open',
  link: 'Link', addLink: 'AddLink', setLink: 'setLink', annotation: 'Annotation',
  setBookmark: 'setBookmark', bookmark: 'Bookmark',
  setDestination: 'setDestination', getDestination: 'getDestination',
  setTextShadow: 'setTextShadow', getTextShadow: 'getTextShadow',
  setCellPadding: 'setCellPadding', setCellPaddings: 'setCellPaddings', getCellPaddings: 'getCellPaddings',
  setCellMargins: 'setCellMargins', getCellMargins: 'getCellMargins',
  setCellHeightRatio: 'setCellHeightRatio', getCellHeightRatio: 'getCellHeightRatio', getCellHeight: 'getCellHeight',
  setLeftMargin: 'setLeftMargin', setTopMargin: 'setTopMargin', setRightMargin: 'setRightMargin',
  setDisplayMode: 'setDisplayMode', setCompression: 'setCompression', setPDFVersion: 'setPDFVersion',
  setViewerPreferences: 'setViewerPreferences',
  setRTL: 'setRTL', getRTL: 'getRTL',
  acceptPageBreak: 'AcceptPageBreak',
  addFont: 'AddFont', getFontSize: 'getFontSize', getFontSizePt: 'getFontSizePt',
  getFontFamily: 'getFontFamily', getFontStyle: 'getFontStyle',
  setDefaultMonospacedFont: 'setDefaultMonospacedFont',
  setFontSubsetting: 'setFontSubsetting', getFontSubsetting: 'getFontSubsetting',
  setFontStretching: 'setFontStretching', getFontStretching: 'getFontStretching',
  setFontSpacing: 'setFontSpacing', getFontSpacing: 'getFontSpacing',
};
for (const [alias, target] of Object.entries(ALIASES)) {
  if (typeof TCPDF.prototype[target] === 'function' && !TCPDF.prototype[alias]) {
    TCPDF.prototype[alias] = TCPDF.prototype[target];
  }
}
TCPDF.prototype.addHTMLLink = TCPDF.prototype.addHtmlLink;

export default TCPDF;
