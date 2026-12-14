// JavaScript (Node.js) conversion of ../examples/example_001.php
// "Default Header and Footer". Run with: node example_001.js
// It writes example_001.pdf next to this file.
import { TCPDF } from './tcpdf.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// create new PDF document
const pdf = new TCPDF('P', 'mm', 'A4', true, 'UTF-8', false);

// set document information
pdf.setCreator('TCPDF-JS');
pdf.setAuthor('Nicola Asuni');
pdf.setTitle('TCPDF Example 001');
pdf.setSubject('TCPDF Tutorial');
pdf.setKeywords('TCPDF, PDF, example, test, guide');

// set default header data (logo omitted: the JS core has no logo file handy)
pdf.setHeaderData('', 30, 'TCPDF Example 001', 'www.tcpdf.org', [0, 64, 255], [0, 64, 128]);
pdf.setFooterData([0, 64, 0], [0, 64, 128]);

// set header and footer fonts
pdf.setHeaderFont(['helvetica', '', 12]);
pdf.setFooterFont(['courier', '', 12]);

// set default monospaced font
pdf.setDefaultMonospacedFont('courier');

// set margins
pdf.setMargins(15, 27, 15);
pdf.setHeaderMargin(5);
pdf.setFooterMargin(10);

// set auto page breaks
pdf.setAutoPageBreak(true, 25);

// set image scale factor
pdf.setImageScale(96 / 72);

// set font ('dejavusans' in the PHP original; the JS core only ships
// the Base-14 fonts, so helvetica is used here)
pdf.setFont('helvetica', '', 14);

// Add a page
pdf.AddPage();

// set text shadow effect
pdf.setTextShadow({
  enabled: true,
  depth_w: 0.2,
  depth_h: 0.2,
  color: [196, 196, 196],
  opacity: 1,
  blend_mode: 'Normal',
});

// Print text using writeHTMLCell()
const html = `
  <h1>Welcome to <a href="http://www.tcpdf.org">TCPDF</a>!</h1>
  <i>This is the first example of TCPDF library.</i>
  <p>This text is printed using the <i>writeHTMLCell()</i> method but you can also use: <i>MultiCell(), writeHTML(), Write(), Cell() and Text()</i>.</p>
  <p>Please check the source code documentation and other examples for further information.</p>
  <p>TO IMPROVE AND EXPAND TCPDF I NEED YOUR SUPPORT, PLEASE MAKE A DONATION!</p>
`;
pdf.writeHTMLCell(0, 0, '', '', html, 0, 1, 0, true, '', true);

// Close and output PDF document
const out = path.join(here, 'example_001.pdf');
pdf.Output(out, 'F');
console.log(`Wrote ${out} (${pdf.getPDFData().length} bytes)`);
