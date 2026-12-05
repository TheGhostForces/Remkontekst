'use strict';

const { randomUUID } = require('node:crypto');
const { storeFieldMedia } = require('./files');
const jobIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jobId(x, value) {
  if (typeof value !== 'string' || !jobIdPattern.test(value)) x.fail('Некорректный номер задания');
  return value;
}

function workDate(x, value) {
  const date = value ?? x.today;
  const ms = Date.parse(date);
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(ms) ||
      date < '2000-01-01' || new Date(ms).toISOString().slice(0, 10) !== date) x.fail('Укажите дату задания');
  return date;
}

async function createJob(x, property, a) {
  const id = a.id===undefined&&!x.offline?randomUUID():jobId(x,a.id);
  const kind = a.kind ?? 'assignment';
  if (!['assignment', 'defect'].includes(kind)) x.fail('Неизвестный тип задания');
  if (kind === 'assignment' && x.user.role === 'foreman') x.fail('Задания назначает менеджер', 403);
  if (property.handed && kind === 'assignment') x.fail('Объект уже сдан', 409);
  const title = typeof a.title === 'string' ? a.title.trim() : '';
  if (title.length < 3 || title.length > 1000) x.fail('Введите от 3 до 1000 символов');
  const date = workDate(x, a.date);
  const rows = await x.q(`INSERT INTO field_jobs(id,property_id,kind,title,work_date,created_by)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING RETURNING id`, [id, property.id, kind, title, date, x.user.uid]);
  if (!rows.length) x.fail('Задание с таким номером уже существует', 409);
  if (kind === 'defect') await x.notify(property.id, 'warn', 'Дефект · ' + property.address + ' · ' + title);
  await x.event(property.id, kind === 'defect' ? 'Полевой дефект зарегистрирован' : 'Назначено отдельное задание прорабу');
  return { id };
}

async function finishJob(x, property, a) {
  const [job] = await x.q(`UPDATE field_jobs SET completed_at=coalesce(completed_at,now())
    WHERE id=$1 AND property_id=$2 RETURNING id`, [jobId(x, a.id), property.id]);
  if (!job) x.fail('Задание не найдено', 404);
  return job;
}

async function attachJobMedia(x, property, a) {
  const [job] = await x.q('SELECT id FROM field_jobs WHERE id=$1 AND property_id=$2', [jobId(x, a.id), property.id]);
  if (!job) x.fail('Задание не найдено', 404);
  const file = await storeFieldMedia(x, property.id, x.photo);
  if (!file) x.fail('Прикрепите JPEG, PNG, WebP, MP4 или WebM до 25 МБ', 415);
  await x.q('INSERT INTO field_job_media(job_id,file_id) VALUES($1,$2)', [job.id, file.id]);
  return { id: file.id };
}

module.exports = { createJob, finishJob, attachJobMedia };
