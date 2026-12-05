'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pool } = require('./db');

const UP = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
fs.mkdirSync(UP, { recursive: true });

function sniff(b) {
  if (b.length > 12 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return ['image/jpeg', '.jpg'];
  if (b.length > 12 && b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return ['image/png', '.png'];
  if (b.length > 12 && b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return ['image/webp', '.webp'];
  if (b.length > 5 && b.slice(0, 5).toString() === '%PDF-') return ['application/pdf', '.pdf'];
  return null;
}
async function access(user, pid) {
  const p = (await pool.query('SELECT id, manager_id, foreman_id FROM properties WHERE id=$1', [pid])).rows[0];
  if (!p) return null;
  if (user.role === 'manager' && p.manager_id !== user.uid) return null;
  if (user.role === 'foreman' && p.foreman_id !== user.uid) return null;
  if (user.role === 'client' && user.pid !== p.id) return null;
  return p;
}
const canReadHandover = role => ['director', 'manager', 'accountant', 'client'].includes(role);
const UPLOAD_ROLES = { photo: ['director', 'manager', 'foreman'], document: ['director', 'manager', 'estimator'] };

async function upload(req, res) {
  const { property, kind, title, room, phase, attach } = req.query;
  if (!UPLOAD_ROLES[kind]) return res.status(400).json({ error: 'Неизвестный тип файла' });
  if (!UPLOAD_ROLES[kind].includes(req.user.role)) return res.status(403).json({ error: 'Недостаточно прав для загрузки' });
  const p = await access(req.user, +property);
  if (!p) return res.status(403).json({ error: 'Нет доступа к объекту' });
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'Пустой файл' });
  const t = sniff(buf);
  if (!t || (kind === 'photo' && t[0] === 'application/pdf')) return res.status(415).json({ error: 'Допустимы JPEG, PNG, WebP' + (kind === 'document' ? ' и PDF' : '') });
  const name = crypto.randomUUID() + t[1];
  await fs.promises.writeFile(path.join(UP, name), buf);
  const f = (await pool.query('INSERT INTO files(property_id,kind,title,mime,size,storage_name,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [p.id, kind, String(title || '').slice(0, 200) || null, t[0], buf.length, name, req.user.name])).rows[0];
  if (kind === 'photo' && attach && room) {
    const ph = ['До', 'В процессе', 'После'].includes(phase) ? phase : 'В процессе';
    await pool.query("INSERT INTO property_photos(property_id,room,phase,photo_date,hue,file_id) VALUES($1,$2,$3,current_date,0,$4)", [p.id, String(room).slice(0, 60), ph, f.id]);
  }
  if (kind === 'document') {
    await pool.query("INSERT INTO timeline_events(property_id,event_date,event_time,actor,event_text,ip) VALUES($1,current_date,to_char(now(),'HH24:MI'),$2,$3,$4)",
      [p.id, req.user.name, 'Загружен документ: ' + (title || name), req.ip2]);
    await pool.query("INSERT INTO app_meta(key,value) VALUES('version','1') ON CONFLICT (key) DO UPDATE SET value=(app_meta.value::int+1)::text");
  }
  res.json({ id: f.id });
}
async function storeGeneratedDocument(x, property, title, buffer) {
  return storeFile(x, property, 'document', title, ['application/pdf', '.pdf'], buffer);
}

async function storeChecklistPhoto(x, property, buffer) {
  const format = Buffer.isBuffer(buffer) ? sniff(buffer) : null;
  if (!format || format[0] === 'application/pdf') return null;
  return storeFile(x, property, 'photo', null, format, buffer);
}

async function storeFieldMedia(x, property, buffer, type) {
  const image = Buffer.isBuffer(buffer) ? sniff(buffer) : null;
  if (type!=='video' && image?.[0].startsWith('image/') && buffer.length<=15*1024*1024) {
    return storeFile(x,property,'photo','Фото'+image[1],image,buffer,true);
  }
  if(type==='image')return null;
  if (!Buffer.isBuffer(buffer) || buffer.length < 16 || buffer.length > 25 * 1024 * 1024) return null;
  const mp4=buffer.toString('ascii',4,8)==='ftyp' && buffer.readUInt32BE(0)>=16 && buffer.readUInt32BE(0)<=buffer.length;
  const webm=buffer.readUInt32BE(0)===0x1a45dfa3 && buffer.subarray(0,128).includes(Buffer.from([0x42,0x82,0x84,0x77,0x65,0x62,0x6d]));
  if (!mp4&&!webm) return null;
  const format=mp4?['video/mp4','.mp4']:['video/webm','.webm'];
  return storeFile(x,property,'document','Видео отчёта'+format[1],format,buffer,true);
}

async function storeFile(x, property, kind, title, format, buffer, internal=false) {
  const name = crypto.randomUUID() + format[1];
  const target = path.join(UP, name);
  x.rollbackFiles.push(() => fs.promises.unlink(target));
  await fs.promises.writeFile(target, buffer, { flag: 'wx' });
  return (await x.q(`INSERT INTO files(property_id,kind,title,mime,size,storage_name,uploaded_by,generated_document,internal_report)
    VALUES($1,$2,$3,$4,$5,$6,$7,$2='document' AND NOT $8,$8) RETURNING id,mime`, [property, kind, title, format[0], buffer.length, name, x.user.name, internal]))[0];
}

async function download(req, res) {
  const f = (await pool.query('SELECT * FROM files WHERE id=$1', [+req.params.id])).rows[0];
  if (!f || (f.internal_report && !UPLOAD_ROLES.photo.includes(req.user.role)) ||
      (f.generated_document && !canReadHandover(req.user.role)) || !(await access(req.user, f.property_id))) {
    return res.status(404).json({ error: 'Файл не найден' });
  }
  res.setHeader('Content-Type', f.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', f.generated_document || f.internal_report ? 'no-store' : 'private, max-age=86400');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.title || 'file' + path.extname(f.storage_name))}`);
  if (f.internal_report) {
    return new Promise(resolve=>res.sendFile(f.storage_name,{root:UP,cacheControl:false},error=>{
      if(error&&!res.headersSent)res.status(error.statusCode||404).end();
      resolve();
    }));
  }
  fs.createReadStream(path.join(UP, f.storage_name)).on('error', () => res.status(404).end()).pipe(res);
}
// очищаем содержимое, а не сам каталог: в Docker это точка монтирования тома, её удалить нельзя (EBUSY)
const wipe = () => {
  fs.mkdirSync(UP, { recursive: true });
  for (const f of fs.readdirSync(UP)) fs.rmSync(path.join(UP, f), { recursive: true, force: true });
};
module.exports = { upload, download, wipe, storeChecklistPhoto, storeGeneratedDocument, storeFieldMedia, canReadHandover, sniff };
