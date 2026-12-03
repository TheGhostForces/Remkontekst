'use strict';
const { renderPdf, formatMoney } = require('./pdf');

function createOrderPdf(order) {
  const cell = text => ({ text, alignment: 'right' });
  const rows = order.lines.map(line => [
    line.name, line.sku || '—', cell(`${Number(line.quantity).toLocaleString('ru-RU')} ${line.unit}`),
    cell(formatMoney(line.unit_price)), cell(formatMoney(line.total)),
  ]);
  return renderPdf(`Заказ №${order.id}`, [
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
  ]);
}

module.exports = { createOrderPdf };
