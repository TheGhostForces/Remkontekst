'use strict';

const { createHash } = require('node:crypto');

const { renderPdf, formatMoney } = require('./pdf');

const { storeGeneratedDocument } = require('./files');

function identity(snapshot, title) {
  return [
    {text: title, fontSize: 21, bold: true, margin: [0, 0, 0, 12]},
    {text: `Договор  ${snapshot.contract}`},
    {text: `Объект  ${snapshot.address}`},
    {text: `Заказчик  ${snapshot.client}`},
    {text: `Исполнитель  ${snapshot.company}`},
    {text: `Дата сдачи  ${snapshot.handoverDate}`, margin: [0, 0, 0, 14]},
  ];
}

function createActPdf(snapshot, signature) {
  const title = `Акт выполненных работ №${snapshot.number}`;
  const numCell = n => ({text: Number(n).toLocaleString('ru-RU'), alignment: 'right'});
  const header = ['Работы и материалы', 'Ед.', 'Объём', 'Сумма, ₽'].map(text => ({text, bold: true}));
  const workLines = snapshot.lines.map(line => [
    line.title, line.unit, numCell(line.quantity), {text: formatMoney(line.line_total), alignment: 'right'},
  ]);
  const details = signature ? [
    {text: signature.mode === 'demo' ? 'Подтверждён в демо-режиме' : 'Подписан заказчиком по СМС-коду', bold: true},
    {text: `${snapshot.client} · ${signature.at} (МСК)`},
    {text: `Номер телефона заканчивается на ${signature.phoneTail}`},
    {text: 'SHA-256 экземпляра акта до подписания', margin: [0, 7, 0, 2]},
    {text: signature.draftHash, fontSize: 8},
  ] : [{text: 'Экземпляр для ознакомления. Ожидает подписи заказчика.', bold: true}];
  return renderPdf(title, [
    ...identity(snapshot, title),
    {
      table: {headerRows: 1, widths: ['*', 52, 48, 80], body: [header, ...workLines]},
      layout: 'lightHorizontalLines',
    },
    {text: `Итого по смете  ${formatMoney(snapshot.total)} ₽`, bold: true, alignment: 'right', margin: [0, 12, 0, 16]},
    ...details,
  ]);
}

function createWarrantyPdf(snapshot) {
  const title = `Гарантийный паспорт №${snapshot.number}`;
  const header = ['Этап', 'Гарантия с даты сдачи'].map(text => ({text, bold: true}));
  const rows = snapshot.stages.map(stage => [stage.name, new Intl.NumberFormat('ru-RU',{style:'unit',unit:'year',unitDisplay:'long'}).format(stage.years)]);
  return renderPdf(title, [
    ...identity(snapshot, title),
    {table: {headerRows: 1, widths: ['*', 150], body: [header, ...rows]}, layout: 'lightHorizontalLines'},
    {text: snapshot.servicePhone ? `Сервисная служба  ${snapshot.servicePhone}` : 'Гарантийную заявку можно подать через клиентский портал.', margin: [0, 14, 0, 0]},
  ]);
}

async function currentPackage(q, property) {
  return (await q('SELECT * FROM handover_packages WHERE property_id=$1 AND superseded_at IS NULL', [property]))[0];
}

async function issueDocuments(x, property, handoverDate) {
  const [estimate] = await x.q("SELECT id, total_amount FROM estimates WHERE property_id=$1 AND status='active'", [property.id]);
  if (!estimate) return null;
  const lines = await x.q(`SELECT l.title, i.unit, l.quantity, l.line_total
    FROM estimate_lines l JOIN items i ON i.id=l.item_id WHERE l.estimate_id=$1 ORDER BY l.id`, [estimate.id]);
  if (!lines.length) return null;
  const tasks = await x.q(`SELECT t.warranty_years, t.name, t.assignee_id, t.subcontractor, u.full_name
    FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id WHERE t.property_id=$1 ORDER BY t.id`, [property.id]);
  const stages = tasks.map(t => ({
    name: t.name, assigneeId: t.assignee_id, assigneeName: t.full_name, subcontractor:t.subcontractor,
    years: t.warranty_years ?? 2,
  }));
  const [{number}] = await x.q("SELECT nextval(pg_get_serial_sequence('handover_packages','id'))::int number");
  const snapshot = {
    number, handoverDate, lines, stages, total: estimate.total_amount,
    contract: property.contract_no, address: property.address, client: property.client_name,
    company: process.env.DOCUMENT_COMPANY_NAME || 'РемКонтекст',
    servicePhone: process.env.WARRANTY_PHONE || '',
  };
  const warranty = await storeGeneratedDocument(x, property.id, `Гарантийный паспорт №${number}.pdf`, await createWarrantyPdf(snapshot));
  let draftId = null, draftHash = null;
  if (!property.handed || !property.act_signed) {
    const pdf = await createActPdf(snapshot);
    const draft = await storeGeneratedDocument(x, property.id, `Акт №${number} для ознакомления.pdf`, pdf);
    draftId = draft.id;
    draftHash = createHash('sha256').update(pdf).digest('hex');
  }
  await x.q(`INSERT INTO handover_packages(id,property_id,handover_date,snapshot,draft_file_id,draft_hash,warranty_file_id)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [number, property.id, handoverDate, snapshot, draftId, draftHash, warranty.id]);
  return { number };
}

async function signDocument(x, pack, proof) {
  const [time] = await x.q("SELECT now() signed_at, to_char(now() AT TIME ZONE 'Europe/Moscow','DD.MM.YYYY HH24:MI:SS') time_msk");
  const pdf = await createActPdf(pack.snapshot, {...proof, at:time.time_msk, draftHash:pack.draft_hash});
  const signed = await storeGeneratedDocument(x, pack.property_id, `Подтверждённый акт №${pack.id}.pdf`, pdf);
  await x.q(`UPDATE handover_packages SET signed_file_id=$1,signed_at=$2,signature_mode=$3,
    signature_phone_tail=$4,signature_message_id=$5 WHERE id=$6`,
    [signed.id, time.signed_at, proof.mode, proof.phoneTail, proof.messageId, pack.id]);
  await x.q('UPDATE properties SET act_signed=true WHERE id=$1', [pack.property_id]);
  await x.q('DELETE FROM act_sms_challenges WHERE package_id=$1', [pack.id]);
  return { file: signed.id };
}

module.exports = { currentPackage, issueDocuments, signDocument };
