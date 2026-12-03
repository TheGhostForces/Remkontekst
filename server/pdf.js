'use strict';
const PdfPrinter = require('pdfmake');
const fonts = require('pdfmake/build/vfs_fonts');
const roboto = variant => Buffer.from(fonts['Roboto-' + variant + '.ttf'], 'base64');
const printer = new PdfPrinter({
  Roboto: { normal: roboto('Regular'), bold: roboto('Medium'), italics: roboto('Italic'), bolditalics: roboto('MediumItalic') },
});

const formatMoney = n => Number(n).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function renderPdf(title, content) {
  const doc = printer.createPdfKitDocument({
    info: { title },
    defaultStyle: { font: 'Roboto', fontSize: 10 },
    pageMargins: [40, 42, 40, 42],
    content,
  });
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.once('error', reject);
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.end();
  });
}

module.exports = { renderPdf, formatMoney };
