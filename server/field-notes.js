'use strict';
const { storeFieldMedia } = require('./files');

const fieldRoles = ['director', 'manager', 'foreman'];
const positiveId = n => Number.isInteger(n) && n > 0 && n <= 2147483647;

async function findContext(q, user, property, kind, target) {
  if (!positiveId(property) || !positiveId(target) || !['task', 'photo', 'report'].includes(kind)) return null;
  const [context] = await q(`SELECT p.id FROM properties p WHERE p.id=$1
    AND ($2<>'manager' OR p.manager_id=$3) AND ($2<>'foreman' OR p.foreman_id=$3)
    AND CASE WHEN $4='photo' THEN EXISTS (SELECT 1 FROM property_photos ph
      WHERE ph.id=$5 AND ph.property_id=p.id AND ph.file_id IS NOT NULL)
    ELSE EXISTS (SELECT 1 FROM tasks t WHERE t.id=$5 AND t.property_id=p.id) END`,
    [property, user.role, user.uid, kind, target]);
  return context;
}

async function loadEntries(q, user, args) {
  const { property, kind, target, before } = args;
  if (!await findContext(q, user, property, kind, target)) return null;
  const rows = await q(`SELECT e.id,e.body,e.file_id file,f.mime,u.full_name author,
    to_char(coalesce(e.occurred_at,e.created_at) AT TIME ZONE 'Europe/Moscow','DD.MM.YYYY HH24:MI') time
    FROM field_entries e JOIN users u ON u.id=e.author_id LEFT JOIN files f ON f.id=e.file_id
    WHERE e.property_id=$1 AND e.kind=$2
      AND (($2='photo' AND e.photo_id=$3) OR ($2<>'photo' AND e.task_id=$3))
      AND ($4::int IS NULL OR e.id<$4) ORDER BY e.id DESC LIMIT 51`, [property, kind, target, before]);
  const entries = rows.slice(0, 50);
  return { entries, next: rows.length > 50 ? entries.at(-1).id : null };
}

async function addEntry(x, a, occurredAt) {
  const property=Number(a.property), target=Number(a.target), kind=a.kind;
  if (!await findContext(x.q,x.user,property,kind,target)) x.fail('Задача или фото не найдены',404);
  if (a.body !== undefined && typeof a.body !== 'string') x.fail('Проверьте текст записи');
  const body=(a.body || '').trim();
  if (body.length > 2000 || (!body && !x.photo)) x.fail('Добавьте текст до 2000 символов, фото или видео к отчёту');
  let file=null;
  if (x.photo) {
    if (kind!=='report') x.fail('Медиа можно добавить к ежедневному отчёту');
    file=await storeFieldMedia(x,property,x.photo,a.videoOnly?'video':undefined);
    if (!file) x.fail('Поддерживаются фото JPEG, PNG, WebP до 15 МБ и видео MP4, WebM до 25 МБ',415);
  }
  const [entry]=await x.q(`INSERT INTO field_entries(property_id,kind,task_id,photo_id,author_id,body,file_id,occurred_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [property,kind,kind==='photo'?null:target,kind==='photo'?target:null,x.user.uid,body,file?.id??null,occurredAt]);
  return entry;
}

module.exports={fieldRoles,positiveId,loadEntries,addEntry};
