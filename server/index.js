'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const { pool } = require('./db');
const auth = require('./auth');
const { loadState } = require('./state');
const { fieldRoles, positiveId, loadEntries } = require('./field-notes');
const mapConfig = require('./map-config');
const { apply, Err } = require('./ops');
const { purchasePlan, planSignature, loadPurchaseOrder } = require('./purchasing');
const { createOrderPdf } = require('./purchase-pdf');
const { sendSms } = require('./sms');
const { seedDatabase } = require('./seed');
const { initializeTemplates } = require('./project-templates');
const { loadSettings } = require('./settings');
const { loadEstimateCatalog, loadVersions } = require('./estimate-versions');
const files = require('./files');
const push = require('./push');

const q = (s, p) => pool.query(s, p).then(r => r.rows);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'remkontekst';
const SEED = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8'));

async function init() {
  for (let i = 1; ; i++) {
    try { await pool.query('SELECT 1'); break; }
    catch (e) { if (i > 40) throw e; console.log(`Ждём базу данных (${i})…`); await sleep(1500); }
  }
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  for (const u of await q('SELECT id FROM users WHERE password_hash IS NULL'))
    await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2', [auth.hash(DEMO_PASSWORD), u.id]);
  if (!(await q("SELECT 1 FROM app_meta WHERE key='seeded_v2'")).length) {
    await seedDatabase(SEED());
    files.wipe();
    await pool.query("INSERT INTO app_meta(key,value) VALUES('seeded_v2','1')");
    console.log('Демо-данные загружены в БД');
  }
  await initializeTemplates(pool);
  try { await push.initializePush(q); }
  catch { console.error('Уведомления отключены: проверьте WEB_PUSH_CONTACT и настройки базы'); }
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: " + mapConfig.origin + "; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'");
  next();
});
const csrf = (req, res, next) => (req.method === 'GET' || req.headers['x-rk'] ? next() : res.status(403).json({ error: 'Запрос отклонён' }));
const wrap = f => (req, res) => f(req, res).catch(e => {
  if (e instanceof Err) return res.status(e.code).json({ error: e.message });
  console.error(e); res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});
const scope = u => ({ role: u.role, uid: u.uid, pid: u.pid, name: u.name, exp: u.exp });

app.get('/api/health', wrap(async (_, res) => {
  await pool.query('SELECT 1');
  if (process.env.DEMO_HINTS === '0') return res.json({ ok: true });
  const cl = await q('SELECT p.contract_no, cl.phone FROM properties p JOIN clients cl ON cl.id=p.client_id ORDER BY p.id LIMIT 3');
  res.json({ ok: true, demo: true, pw: DEMO_PASSWORD, clients: cl.map(c => ({ contract: c.contract_no, code: c.phone.replace(/\D/g, '').slice(-4) })) });
}));
app.use('/api', csrf);

app.post('/api/login', express.json(), wrap(async (req, res) => {
  const ip = auth.clientIp(req);
  if (auth.tooMany(ip)) return res.status(429).json({ error: 'Слишком много попыток. Подождите 15 минут' });
  const { login, password } = req.body || {};
  const u = (await q('SELECT * FROM users WHERE login=$1 AND active', [String(login || '').trim().toLowerCase()]))[0];
  if (!u || !auth.verify(String(password || ''), u.password_hash)) { auth.fail(ip); return res.status(401).json({ error: 'Неверный логин или пароль' }); }
  auth.setCookie(res, auth.sign({ uid: u.id, role: u.role, name: u.full_name, rev:u.auth_version }));
  res.json({ ok: true, role: u.role });
}));
app.post('/api/client-login', express.json(), wrap(async (req, res) => {
  const ip = auth.clientIp(req);
  if (auth.tooMany(ip)) return res.status(429).json({ error: 'Слишком много попыток. Подождите 15 минут' });
  let c = String((req.body || {}).contract || '').trim().toUpperCase().replace(/^D-/, 'Д-');
  if (/^\d+$/.test(c)) c = 'Д-' + c;
  const p = (await q('SELECT p.id, cl.full_name, cl.phone FROM properties p JOIN clients cl ON cl.id=p.client_id WHERE p.contract_no=$1', [c]))[0];
  const code = String((req.body || {}).code || '').trim();
  if (!p || code.length !== 4 || code !== p.phone.replace(/\D/g, '').slice(-4)) { auth.fail(ip); return res.status(401).json({ error: 'Неверный номер договора или код' }); }
  auth.setCookie(res, auth.sign({ role: 'client', pid: p.id, name: p.full_name }));
  res.json({ ok: true, role: 'client' });
}));
app.post('/api/logout', (req, res) => { auth.setCookie(res, ''); res.json({ ok: true }); });

const purchasingRoles = ['director', 'manager', 'buyer'];
app.get('/api/purchase-plan', auth.authenticate, wrap(async (req, res) => {
  const { role, uid } = req.user;
  if (!purchasingRoles.includes(role)) throw new Err('Недостаточно прав для этого действия', 403);
  const props = await q('SELECT id, address FROM properties WHERE $1<>\'manager\' OR manager_id=$2 ORDER BY address', [role, uid]);
  const lines = await purchasePlan(q);
  res.json(props.flatMap(p => {
    const orderLines = lines.filter(line => line.property === p.id);
    return orderLines.length ? [{ property: p.id, address: p.address, lines: orderLines, signature: planSignature(orderLines) }] : [];
  }));
}));

app.get(['/api/purchase-orders/:id', '/api/purchase-orders/:id/pdf'], auth.authenticate, wrap(async (req, res) => {
  if (![...purchasingRoles, 'accountant'].includes(req.user.role)) throw new Err('Недостаточно прав для этого действия', 403);
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw new Err('Заказ не найден', 404);
  const order = await loadPurchaseOrder(q, id, req.user);
  if (!order) throw new Err('Заказ не найден', 404);
  if (req.path.endsWith('/pdf')) {
    const pdf = await createOrderPdf(order);
    return res.type('application/pdf').attachment('order-' + id + '.pdf').send(pdf);
  }
  res.json(order);
}));

app.get('/api/settings', auth.authenticate, wrap(async (req,res) => {
  if (req.user.role!=='director') throw new Err('Недостаточно прав для этого действия',403);
  res.set('Cache-Control','no-store').json(await loadSettings(q));
}));
app.get('/api/catalog/photos/:id', auth.authenticate, wrap(async (req,res) => {
  const id=Number(req.params.id);
  if (req.user.role==='client'||!Number.isInteger(id)||id<1||id>2147483647) throw new Err('Фото не найдено',404);
  const [photo]=await q('SELECT mime,data FROM catalog_photos WHERE item_id=$1',[id]);
  if (!photo) throw new Err('Фото не найдено',404);
  res.set('Cache-Control','no-store').type(photo.mime).send(photo.data);
}));
app.post('/api/catalog/photos/:id', auth.authenticate, express.raw({type:()=>true,limit:'4mb'}), wrap(async(req,res)=>{
  const result=await apply(req.user,req.ip2,'settings.item.photo',{id:req.params.id},undefined,req.body);
  res.json(result);
}));

const estimateRoles=['director','manager','estimator'];
app.get('/api/estimate/catalog', auth.authenticate, wrap(async(req,res)=>{
  if(!estimateRoles.includes(req.user.role))throw new Err('Недостаточно прав для этого действия',403);
  res.json(await loadEstimateCatalog(q));
}));
app.get('/api/properties/:id/estimate-versions',auth.authenticate,wrap(async(req,res)=>{
  const {role,uid}=req.user;
  if(!estimateRoles.includes(role))throw new Err('Недостаточно прав для этого действия',403);
  const id=Number(req.params.id),from=Number(req.query.from);
  const to=req.query.to==='current'||req.query.to===undefined?null:Number(req.query.to);
  const valid=n=>Number.isInteger(n)&&n>=1&&n<=2147483647;
  if(!valid(id)||!valid(from)||(to!==null&&!valid(to)))throw new Err('Версия сметы не найдена',404);
  if(!(await q("SELECT id FROM properties WHERE id=$1 AND ($2<>'manager' OR manager_id=$3)",[id,role,uid])).length)throw new Err('Объект не найден',404);
  const versions=await loadVersions(q,id,from,to);
  if(!versions)throw new Err('Версия сметы не найдена',404);
  res.set('Cache-Control','no-store').json(versions);
}));

app.get('/api/state', auth.authenticate, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await loadState(scope(req.user)))));
app.get('/api/push/key',auth.authenticate,wrap(async(req,res)=>res.set('Cache-Control','no-store').json({key:push.publicKey(req.user)})));
app.post('/api/push/subscription',auth.authenticate,express.json({limit:'5kb'}),wrap(async(req,res)=>{
  if(!await push.saveSubscription(q,req.user,req.body))throw new Err('Уведомления недоступны для этой подписки');
  res.json({ok:true});
}));
app.delete('/api/push/subscription',auth.authenticate,express.json({limit:'5kb'}),wrap(async(req,res)=>{
  await push.removeSubscription(q,req.user,req.body?.endpoint);
  res.json({ok:true});
}));
app.get('/api/version', auth.authenticate, wrap(async (_, res) => res.json({ version: ((await q("SELECT value FROM app_meta WHERE key='version'"))[0] || {}).value || '0' })));
app.post('/api/op', auth.authenticate, express.json({ limit: '1mb' }), wrap(async (req, res) => {
  const { op, args, offline } = req.body || {};
  const name = String(op || '');
  let result = await apply(req.user, req.ip2, name, args, offline);
  if (name === 'act.requestCode') {
    const {nonce, phone, code, number, mode} = result;
    let messageId = null;
    if (mode === 'sms') {
      try { messageId = await sendSms(phone, `РемКонтекст. Код для подтверждения акта №${number}: ${code}. Действует 5 минут.`); }
      catch { throw new Err('СМС-шлюз не принял сообщение. Попробуйте позже', 502); }
    }
    const [sent] = await q(`UPDATE act_sms_challenges c SET sent_at=now(),provider_message_id=$2
      FROM handover_packages h WHERE c.nonce=$1 AND c.package_id=h.id AND h.superseded_at IS NULL
      AND c.expires_at>now() RETURNING c.package_id`, [nonce, messageId]);
    if (!sent) throw new Err('Версия акта изменилась. Откройте актуальный документ', 409);
    result = {sentTo:'•••• ' + phone.slice(-4), ...(mode === 'demo' ? {demoCode:code} : {})};
  }
  if (name === 'act.sign' && result?.signError) throw new Err(result.signError);
  res.json({ result, state: await loadState(scope(req.user)) });
}));
app.post('/api/offline-checklist-photo', auth.authenticate, express.raw({ type: () => true, limit: '15mb' }), wrap(async (req, res) => {
  const { property, k, i, id, epoch, owner } = req.query;
  const result = await apply(req.user, req.ip2, 'checklist.photo', { property: +property, k, i: +i },
    { id, epoch, owner: +owner }, req.body);
  res.json({ result, state: await loadState(scope(req.user)) });
}));
app.get('/api/field/:property/:kind/:target',auth.authenticate,wrap(async(req,res)=>{
  if(!fieldRoles.includes(req.user.role))throw new Err('Недостаточно прав',403);
  const before=req.query.before===undefined?null:Number(req.query.before);
  if(before!==null&&!positiveId(before))throw new Err('Неверная страница');
  const result=await loadEntries(q,req.user,{...req.params,property:Number(req.params.property),target:Number(req.params.target),before});
  if(!result)throw new Err('Задача или фото не найдены',404);
  res.set('Cache-Control','no-store').json(result);
}));
const fieldOnly=(req,res,next)=>fieldRoles.includes(req.user.role)?next():res.status(403).json({error:'Недостаточно прав'});
const multipart=express.raw({type:'multipart/form-data',limit:'26mb'});
async function readMediaForm(req) {
  try { return await new Response(req.body,{headers:{'Content-Type':req.get('Content-Type')}}).formData(); }
  catch { throw new Err('Не удалось прочитать вложение'); }
}
function readFormJson(form,key) {
  if(!form.has(key))return undefined;
  try {
    const data=JSON.parse(form.get(key));
    if(!data||typeof data!=='object'||Array.isArray(data))throw new Error();
    return data;
  } catch { throw new Err('Некорректные данные вложения'); }
}
async function attachment(form,key) {
  const file=form.get(key);
  if(!file?.size||typeof file.arrayBuffer!=='function')throw new Err('Прикрепите файл');
  return Buffer.from(await file.arrayBuffer());
}
app.post('/api/field/:property/report/:target',auth.authenticate,fieldOnly,multipart,wrap(async(req,res)=>{
  const form=await readMediaForm(req);
  const offline=readFormJson(form,'offline');
  const bytes=await attachment(form,'video');
  const result=await apply(req.user,req.ip2,'field.add',{...req.params,kind:'report',body:form.get('body')??'',videoOnly:true},offline,bytes);
  res.json(offline?{result,state:await loadState(scope(req.user))}:result);
}));
app.post('/api/field-media',auth.authenticate,fieldOnly,multipart,wrap(async(req,res)=>{
  const form=await readMediaForm(req), name=form.get('op');
  if(!['field.add','fieldJob.media','stock.writeoff','inventory.check'].includes(name))throw new Err('Операция недоступна с вложением');
  const args=readFormJson(form,'args');
  const offline=readFormJson(form,'offline');
  const result=await apply(req.user,req.ip2,name,args,offline,await attachment(form,'media'));
  res.json({result,state:await loadState(scope(req.user))});
}));
app.post('/api/files', auth.authenticate, express.raw({ type: () => true, limit: '15mb' }), wrap(files.upload));
app.get('/api/files/:id', auth.authenticate, wrap(files.download));
app.post('/api/reset', auth.authenticate, wrap(async (req, res) => {
  if (req.user.role !== 'director') return res.status(403).json({ error: 'Только директор может сбросить данные' });
  await seedDatabase(SEED()); files.wipe(); res.json({ ok: true });
}));
app.use('/api', (_, res) => res.status(404).json({ error: 'Не найдено' }));
app.use((err, req, res, next) => { if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Файл слишком большой' }); console.error(err); res.status(400).json({ error: 'Некорректный запрос' }); });

const PUB = fs.existsSync(path.join(__dirname, 'public')) ? path.join(__dirname, 'public') : path.join(__dirname, '..', 'public');
app.get('/timeline.js', (req,res) => res.sendFile(path.join(__dirname,'timeline.js')));
app.use('/vendor/leaflet',express.static(path.join(__dirname,'node_modules','leaflet','dist')));
app.use('/vendor/zxing',express.static(path.join(__dirname,'node_modules','@zxing','browser','umd')));
app.use(express.static(PUB));

init().then(() => {
  app.listen(process.env.PORT || 3000, () => console.log('РемКонтекст: http://localhost:' + (process.env.PORT || 3000)));
  setInterval(()=>push.deliverPush().catch(error=>console.error('Не удалось обработать очередь SOS',error.code)),2000).unref();
})
  .catch(e => { console.error('Не удалось запустить сервер', e); process.exit(1); });
