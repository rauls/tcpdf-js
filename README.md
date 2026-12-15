# TCPDF JavaScript (Node.js) core port

A JavaScript conversion of `tcpdf.php` ([TCPDF 7.0.33](https://github.com/tecnickcom/TCPDF)) for Node.js,
from the PHP original. Older version was choosen first as its simpler
and still very feature packed.

The PHP file is a 294-method compatibility facade over the external
`tc-lib-pdf` engine, so a line-by-line transliteration would produce
dead code in JS. This port therefore re-implements the commonly used
TCPDF API directly against the PDF specification: classic xref
tables, Flate-compressed content streams, Base-14 fonts, and no
dependencies beyond Node built-ins (`node:fs`, `node:zlib`).

## Quick start

```js
import { TCPDF } from './tcpdf.js';

const pdf = new TCPDF('P', 'mm', 'A4', true, 'UTF-8', false);
pdf.setCreator('TCPDF-JS');
pdf.setTitle('My document');
pdf.setHeaderData('', 30, 'My Title', 'www.example.com', [0, 64, 255], [0, 64, 128]);
pdf.setPrintFooter(true);
pdf.setMargins(15, 27, 15);
pdf.setAutoPageBreak(true, 25);

pdf.setFont('helvetica', '', 14);
pdf.AddPage();
pdf.setFont('times', 'B', 20);
pdf.Cell(0, 12, 'Hello from JavaScript', 0, 1, 'C');
pdf.setFont('helvetica', '', 12);
pdf.MultiCell(0, 0, 'Wrapping works, with justification, page breaks...', 0, 'J');
pdf.Write(0, 'Flowing text can ');
pdf.setFont('helvetica', 'I', 12);
pdf.Write(0, 'mix styles freely.');

pdf.Output('hello.pdf', 'F');        // write file (Node)
const bytes = pdf.Output('h.pdf', 'S'); // Buffer with the PDF
const b64 = pdf.Output('h.pdf', 'E');   // base64 string
```

Run the converted example and the tests:

```sh
cd javascript
node example_001.js   # writes example_001.pdf
npm test              # node --test tcpdf.test.js
```

## API coverage

Method names match the PHP API (PascalCase), with camelCase aliases
added (`addPage`, `cell`, `getStringWidth`, …). Coordinates are
always in the document unit with a top-left origin, exactly like
TCPDF, so PHP snippets port almost mechanically.

Implemented:

- **Lifecycle/output** – `constructor(orientation, unit, format, …)`,
  `Open`, `Close`, `Output` (`S`/`E`/`F`; `I`/`D` return the `Buffer`
  since Node has no HTTP response to write to), `getPDFData`,
  `getPDFFilename`, `setCompression`, `setPDFVersion`,
  `setDisplayMode`, `setViewerPreferences`, metadata setters,
  `setDocCreationTimestamp`/`setDocModificationTimestamp`,
  `setLanguageArray`, `setExtraXMP`.
- **Pages** – `AddPage`, `startPage`, `endPage`, `setPage`, `lastPage`,
  `getPage`, `PageNo`, `getNumPages`, `deletePage`, `copyPage`,
  `movePage`, `getPageWidth/Height/Dimensions`, `getBreakMargin`,
  `getScaleFactor`, `setPageUnit` (before first page), page formats
  A0–A7, B0–B7, Letter, Legal, Ledger, Tabloid, Executive, Folio,
  Quarto, Statement, or `[width, height]` in user units; automatic
  and manual page breaks (`AcceptPageBreak` is overridable).
- **Margins/cursor** – `setMargins`, `set{Left,Top,Right}Margin`,
  `getMargins`, `getOriginalMargins`, cell padding/margins,
  `setAutoPageBreak`, `GetX/GetY/GetAbsX/GetAbsY`, `setX/Y/XY`,
  `setAbsX/setAbsY/setAbsXY`, `Ln`, `setLastH/getLastH`, `getCellHeight`,
  `setCellHeightRatio`.
- **Text** – `Cell`, `MultiCell`, `Write` (consecutive calls continue
  on the same line), `Text`, `getNumLines`, `getStringHeight`,
  justification (`J` via word spacing), cell stretch modes 1–4,
  underline/strikethrough/overline via font style letters, text
  shadow (`setTextShadow`), font spacing/stretching.
- **Fonts/metrics** – Base-14 families (`helvetica`, `times`,
  `courier`, `symbol`, `zapfdingbats`, plus common aliases such as
  `arial`, `serif`, `mono`) in regular/bold/italic/bold-italic;
  `setFont`, `setFontSize`, `getFontSize`, `getFontSizePt`,
  `getFontFamily/Style`, `GetStringWidth`, `GetArrStringWidth`,
  `GetCharWidth`, `GetNumChars`, `getFontBBox`, `getFontAscent/
  Descent`, `setDefaultMonospacedFont`, `setFontSubsetting`
  (accepted, no-op). Unknown families (e.g. `dejavusans`) fall back
  to Helvetica metrics/base font rather than failing.
- **Colour** – `setTextColor`/`setDrawColor`/`setFillColor` and the
  `*ColorArray` variants with legacy component conventions
  (1 arg = grey 0–255, 3 args = RGB 0–255, 4 args = CMYK 0–100);
  named colours; `setAlpha`, `setOverprint` via ExtGState.
- **Graphics** – `Line`, `Rect` (incl. per-side border styles),
  `RoundedRect`, `RoundedRectXY`, `Curve`, `Polycurve`, `Ellipse`,
  `Circle`, `PolyLine`, `Polygon`, `RegularPolygon`, `StarPolygon`,
  `PieSector`, `Arrow`, `setLineWidth`, `setLineStyle`, and the full
  transform family (`StartTransform`/`StopTransform`, `Scale*`,
  `Translate*`, `Rotate`, `Mirror*`, `Skew*`) implemented as a
  baked PDF-space matrix stack.
- **Images** – `Image()` with embedded JPEG (DCTDecode passthrough)
  and PNG (decoded in pure JS: colour types 0/2/3/4/6, 8/16-bit,
  alpha → SMask), `@`‑string and `data:` URI sources, `dpi`/`imgscale`
  sizing, `fitbox`, `palign`, `getImageRBX/getImageRBY`.
- **Header/footer** – `setHeaderData`, `setFooterData`,
  `setHeaderFont`/`setFooterFont`, `setHeaderMargin`/
  `setFooterMargin`, `setPrintHeader/Footer`, default header/footer
  rendering, and subclass overrides:

  ```js
  class MyPdf extends TCPDF {
    Header() { this.Cell(0, 10, 'My header', 0, 1, 'R'); }
    Footer() { this.Cell(0, 10, `Page ${this.PageNo()}`, 0, 1, 'C'); }
  }
  ```

  Headers/footers are rendered at close time (like the PHP facade),
  so `PageNo()`/`getAliasNbPages()` return real values.
- **Links/annotations/bookmarks** – `Link`, cell/`Write` link
  parameter (URL or internal link id), `AddLink`/`setLink`,
  `Annotation`, `setBookmark`/`Bookmark` (outline tree),
  `setDestination`/`getDestination`.
- **HTML (minimal)** – `writeHTML`/`writeHTMLCell` understand
  `b/strong`, `i/em`, `u`, `a href`, `br`, `p`, `div`, `li`, `h1–h6`
  and entities; other tags are stripped without layout effect.
  CSS/layout fidelity is not comparable to tc-lib-pdf.

Not implemented (methods throw `Error: … not implemented`):
barcodes (`write1DBarcode`, `write2DBarcode`), gradients, spot
colours, AcroForm fields (`TextField`, `CheckBox`, …), embedded
files/JavaScript, digital signatures, encryption (`setProtection`),
layers, templates, page columns/regions, TOC generation,
transactions, and SVG/EPS images. RTL is only partially honoured
(cursor direction for cells); shaping/bidi is not performed.

Known limitations vs. the PHP engine: Base-14 WinAnsi text only
(characters outside Latin-1/Windows-1252 render as `?`), font
metrics for bold/italic reuse the regular widths, `ImageSVG` is
unavailable, and PDF/A output is not produced (`pdfa` constructor
argument is accepted and ignored).

Legacy property accessors used by PHP subclasses are provided as
getters: `lMargin`, `tMargin`, `rMargin`, `bMargin`, `x`, `y`, `w`,
`h`, `k`, `page`, `lasth`, `FontFamily`, `FontSize`, `header_margin`,
`footer_margin`, `print_header`, `print_footer`, `rtl`, `imgscale`.

## Files

- `tcpdf.js` – the library (single file, ESM, Node ≥ 18).
- `example_001.js` – conversion of `examples/example_001.php`;
  writes `example_001.pdf` next to itself.
- `tcpdf.test.js` – `node:test` suite validating PDF structure
  (xref offsets, page tree, metadata), text/graphics output,
  header/footer decoration, links/bookmarks, HTML, PNG embedding
  and output destinations.
