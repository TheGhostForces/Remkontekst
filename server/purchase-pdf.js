'use strict';
const PdfPrinter = require('pdfmake');
const fonts = require('pdfmake/build/vfs_fonts');
const roboto = variant => Buffer.from(fonts['Roboto-' + variant + '.ttf'], 'base64');
const printer = new PdfPrinter({
  Roboto: { normal: roboto('Regular'), bold: roboto('Medium'), italics: roboto('Italic'), bolditalics: roboto('MediumItalic') },
});

function createOrderPdf(order) {
  const formatMoney = n => Number(n).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cell = text => ({ text, alignment: 'right' });
  const rows = order.lines.map(line => [
    line.name, line.sku || '—', cell(`${Number(line.quantity).toLocaleString('ru-RU')} ${line.unit}`),
    cell(formatMoney(line.unit_price)), cell(formatMoney(line.total)),
  ]);
  const doc = printer.createPdfKitDocument({
    info: { title: `Заказ №${order.id}` },
    defaultStyle: { font: 'Roboto', fontSize: 10 },
    pageMargins: [40, 42, 40, 42],
    content: [
      { text: `Заказ №${order.id}`, fontSize: 21, bold: true, margin: [0, 0, 0, 12] },
      { text: `Поставщик  ${order.supplier}` },
      ...(order.address ? [{ text: `Объект  ${order.address}` }] : []),
      { text: `Дата заказа  ${order.created_on || '—'}` },
      { text: `Поставка к  ${order.delivery_due || 'по согласованию'}`, margin: [0, 0, 0, 12] },
      {
        table: {
          headerRows: 1, widths: ['*', 65, 65, 67, 67],
          body: [
            ['Материал', 'Артикул', 'Количество', 'Цена, ₽', 'Сумма, ₽'].map(text => ({text, bold: true})),
            ...rows,
          ],
        },
        layout: 'lightHorizontalLines',
      },
      { text: `Итого  ${formatMoney(order.total_amount)} ₽`, bold: true, alignment: 'right', margin: [0, 12, 0, 0] },
    ],
  });
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.once('error', reject);
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.end();
  });
}

module.exports = { createOrderPdf };
