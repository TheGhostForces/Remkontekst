'use strict';
/* Операции над данными. Каждая — отдельная транзакция с проверкой роли, прав на объект и бизнес-правил. */
const crypto = require('crypto');
const { pool } = require('./db');
const { storeChecklistPhoto, storeFieldMedia } = require('./files');
const { fieldRoles, addEntry } = require('./field-notes');
const { createJob, finishJob, attachJobMedia } = require('./field-jobs');
const { currentPackage, issueDocuments, signDocument } = require('./handover');
const { demoMode, phoneForSms, codeDigest, matchesCode } = require('./sms');
const { settingOperations } = require('./settings');
const M = require('./model');
const { pendingPredecessors } = require('./timeline');
const { readPoint, propertyLocation } = require('./location');
const { purchasePlan, planSignature } = require('./purchasing');
const { queueSos } = require('./push');

class Err extends Error { constructor(m, code) { super(m); this.code = code || 400; } }
const fail = (m, c) => { throw new Err(m, c); };
const U = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const addDay = (today, n) => new Date(U(today) + n * 864e5).toISOString().slice(0, 10);
const shortAddr = a => a.split(', ').slice(0, 2).join(' ').replace('ул. ', '').replace('пр. ', '');
const num = v => { const n = Number(v); if (!Number.isFinite(n)) fail('Некорректное число'); return n; };

const STAFF = ['director', 'manager'], FIELD = ['director', 'manager', 'foreman'], EST = ['director', 'manager', 'estimator'];

function capturedTime(x, value) {
  if (!x.offline || value === undefined) return null;
  const now = Date.now();
  if (!Number.isSafeInteger(value) || value < now-7*864e5 || value > now+30000) fail('Проверьте время на устройстве');
  return new Date(Math.min(value,now));
}

async function stockEvidence(x, property) {
  if (!x.photo) return null;
  const file=await storeFieldMedia(x,property,x.photo,'image');
  if (!file) fail('Прикрепите JPEG, PNG или WebP до 15 МБ',415);
  return file.id;
}

/* ---------- общие помощники ---------- */
async function getProp(x, pid) {
  const p = (await x.q('SELECT p.*, c.full_name client_name, c.phone client_phone FROM properties p JOIN clients c ON c.id=p.client_id WHERE p.id=$1', [+pid]))[0];
  if (!p) fail('Объект не найден', 404);
  const u = x.user;
  if (u.role === 'manager' && p.manager_id !== u.uid) fail('Это не ваш объект', 403);
  if (u.role === 'foreman' && p.foreman_id !== u.uid) fail('Этот объект закреплён за другим прорабом', 403);
  if (u.role === 'client' && u.pid !== p.id) fail('Нет доступа к этому объекту', 403);
  return p;
}
async function tasksOf(x, pid) {
  const ts = await x.q(`SELECT t.id,t.stage_key k,t.name n,t.duration_days dur,t.delay_days delay,t.status,t.assignee_id,
    t.phase,t.warranty_years,t.material_norms,p.stage_key parent FROM tasks t LEFT JOIN tasks p ON p.id=t.parent_task_id
    WHERE t.property_id=$1 ORDER BY t.id`, [pid]);
  const dp = await x.q('SELECT d.task_id, t.stage_key FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on_id WHERE t.property_id=$1', [pid]);
  const rp = await x.q('SELECT task_id, checklist_data cl FROM daily_reports WHERE task_id=ANY($1)', [ts.map(t => t.id)]);
  ts.forEach(t => { t.after = dp.filter(d => d.task_id === t.id).map(d => d.stage_key); const r = rp.find(r => r.task_id === t.id); t.cl = r ? r.cl : []; });
  return ts;
}
async function getTask(x, pid, k) {
  const ts = await tasksOf(x, pid);
  const t = ts.find(t => t.k === k);
  if (!t) fail('Этап не найден', 404);
  return { ts, t };
}
const blockers = (ts, t) => pendingPredecessors(ts,t).map(d=>d.n);
async function recalc(x, pid) {
  const p = (await x.q('SELECT work_start, handed, alarm FROM properties WHERE id=$1', [pid]))[0];
  const ts = await tasksOf(x, pid);
  const m = M.sched(ts, x.off(p.work_start));
  for (const t of ts) await x.q('UPDATE tasks SET planned_start=$1, planned_end=$2 WHERE id=$3', [x.D(m[t.k].s), x.D(m[t.k].e), t.id]);
  await x.q('UPDATE properties SET status=$1 WHERE id=$2', [M.stat(p, ts), pid]);
}
async function handOver(x, property, legacyDate) {
  const active = await currentPackage(x.q, property.id);
  if (active) return {number:active.id};
  const tasks = await tasksOf(x, property.id);
  if (!tasks.length || tasks.some(t => t.status !== 'done')) fail('Сдать объект можно, когда закрыты все этапы');
  const date = property.handed ? String(legacyDate || '') : x.today;
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || date > x.today) fail('Укажите фактическую дату сдачи объекта');
  const parsed = new Date(date);
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) fail('Проверьте дату сдачи объекта');
  const result = await issueDocuments(x, property, date);
  if (!result) fail('Для выпуска документов нужна действующая смета с позициями');
  await x.q("UPDATE properties SET handed=true, funnel_stage='Сдан', act_signed=$2 WHERE id=$1", [property.id, property.handed && property.act_signed]);
  await recalc(x, property.id);
  await x.event(property.id, `Сформированы документы по сдаче объекта №${result.number}`);
  if (!property.handed) await x.notify(property.id, 'info', 'Объект сдан: ' + shortAddr(property.address));
  return result;
}

async function syncTotals(x, pid) {
  const est = (await x.q("SELECT id FROM estimates WHERE property_id=$1 AND status='active'", [pid]))[0];
  const total = +(await x.q('SELECT COALESCE(sum(line_total),0) s FROM estimate_lines WHERE estimate_id=$1', [est.id]))[0].s;
  await x.q('UPDATE estimates SET total_amount=$1 WHERE id=$2', [total, est.id]);
  await x.q("UPDATE payments SET amount=round(pct/100*$1,2) WHERE property_id=$2 AND status='pending'", [total, pid]);
  return total;
}
const saveCl = (x, t) => x.q('UPDATE daily_reports SET checklist_data=$1, status=$2 WHERE task_id=$3', [JSON.stringify(t.cl), t.status === 'done' ? 'closed' : 'draft', t.id]);
async function startIfPossible(x, ts, t) {
  if (t.status === 'done') fail('Этап уже сдан');
  if (t.status === 'wait') {
    const bl = blockers(ts, t);
    if (bl.length) fail(`Нельзя начать «${t.n}»: сначала закройте ${bl.join(', ')}`);
    await x.q("UPDATE tasks SET status='work', actual_start=current_date WHERE id=$1", [t.id]);
    t.status = 'work';
  }
}
async function upsertInv(x, item, type, loc, delta) {
  await x.q(`INSERT INTO warehouse_inventory(item_id,location_type,location_id,quantity) VALUES($1,$2,$3,GREATEST($4::numeric,0))
    ON CONFLICT (item_id,location_type,location_id) DO UPDATE SET quantity=GREATEST(warehouse_inventory.quantity+$4::numeric,0)`, [item, type, loc, delta]);
}
async function completeTask(x, p, ts, t) {
  const bl = blockers(ts, t);
  if (bl.length) fail(`Нельзя сдать «${t.n}»: сначала закройте ${bl.join(', ')}`);
  if (ts.some(child=>child.parent===t.k&&child.status!=='done')) fail('Сначала завершите подзадачи этого этапа');
  if (!t.cl.length || !t.cl.every(i => i.done)) fail('Чек-лист не заполнен: у каждого пункта нужны фото и отметка');
  await x.q("UPDATE tasks SET status='done', actual_start=COALESCE(actual_start,current_date), actual_end=current_date WHERE id=$1", [t.id]);
  t.status = 'done'; await saveCl(x, t);
  for (const [item, q] of Object.entries(t.material_norms || {})) {   // автосписание по нормативу
    const need = Math.round(q * +p.total_area * 10) / 10;
    const row = (await x.q("SELECT id, quantity FROM warehouse_inventory WHERE item_id=$1 AND location_type='object' AND location_id=$2 FOR UPDATE", [item, p.id]))[0];
    const take = Math.min(row ? +row.quantity : 0, need);
    if (row) await x.q('UPDATE warehouse_inventory SET quantity=quantity-$1 WHERE id=$2', [take, row.id]);
    await x.q("INSERT INTO transactions(item_id,warehouse_id,property_id,quantity,op_type,task_id,task_name,author_id,op_time,unit_cost_at_writeoff) VALUES($1,$2,$3,$4,'writeoff_auto',$5,$6,$7,to_char(now(),'HH24:MI'),(SELECT avg_purchase_price FROM items WHERE id=$1))",
      [item, row ? row.id : null, p.id, -take, t.id, t.n, x.user.uid]);
    if (take < need) {
      const it = (await x.q('SELECT name FROM items WHERE id=$1', [item]))[0].name;
      await x.notify(p.id, 'warn', `Не хватило материала «${it}» на объекте ${shortAddr(p.address)}: списано ${take} из ${need}`);
    }
  }
  await x.event(p.id, `Закрыт этап «${t.n}»`);
  await x.notify(p.id, 'info', `${x.actor} закрыл этап «${t.n}» · ${shortAddr(p.address)}`);
  await recalc(x, p.id);
}

function validateLocation(validate, ...args) {
  try { return validate(...args); }
  catch (error) {
    if(error instanceof RangeError)fail(error.message);
    throw error;
  }
}

/* ---------- операции ---------- */
const OPS = {
  'field.add': {roles:fieldRoles,fn:(x,a)=>addEntry(x,a,capturedTime(x,a.capturedAt))},
  'fieldJob.create': {roles:FIELD,fn:async(x,a)=>createJob(x,await getProp(x,a.property),a)},
  'fieldJob.complete': {roles:FIELD,fn:async(x,a)=>finishJob(x,await getProp(x,a.property),a)},
  'fieldJob.media': {roles:FIELD,fn:async(x,a)=>attachJobMedia(x,await getProp(x,a.property),a)},
  ...settingOperations,
  'property.create': { roles: STAFF, fn: async (x, a) => {
    const addr = String(a.addr || '').trim(), client = String(a.client || '').trim(), phone = String(a.phone || '').trim();
    if (!addr || !client) fail('Укажите адрес и клиента');
    if (phone.replace(/\D/g, '').length < 10) fail('Укажите телефон клиента: последние 4 цифры станут кодом для входа в портал');
    const area = Math.max(5, num(a.area || 45)); if (area > 2000) fail('Слишком большая площадь');
    const location=validateLocation(propertyLocation,a);
    const pid = (await x.q('SELECT COALESCE(max(id),0)+1 id FROM properties'))[0].id;
    const cid = (await x.q('SELECT COALESCE(max(id),0)+1 id FROM clients'))[0].id;
    const templateId=Number(a.templateId??1);
    if (!Number.isInteger(templateId)||templateId<1||templateId>2147483647) fail('Шаблон не найден',404);
    const [template]=await x.q('SELECT stages,lines FROM project_templates WHERE id=$1',[templateId]);
    if (!template) fail('Шаблон не найден',404);
    const templateItems=await x.q('SELECT id,name,sale_price FROM items WHERE id=ANY($1)',[template.lines.map(l=>l.item)]);
    const catalog=new Map(templateItems.map(item=>[item.id,item]));
    const lines=template.lines.map(line=>{
      const item=catalog.get(line.item);
      if (!item) fail('В шаблоне есть позиция вне справочника',409);
      const qty=Math.round(line.factor*area*10)/10;
      const price=Number(line.price??item.sale_price);
      return {...line,name:item.name,qty,price};
    });
    if(lines.reduce((sum,line)=>sum+line.qty*line.price,0)>=1e12)fail('Сумма сметы превышает допустимый предел');
    const [manager]=x.user.role==='manager'?[{id:x.user.uid}]:await x.q(
      "SELECT id FROM users WHERE role='manager' AND active AND ($1::int IS NULL OR id=$1) ORDER BY id LIMIT 1",[a.mgrId??null]);
    const [foreman]=await x.q(`SELECT u.id FROM users u LEFT JOIN properties p ON p.foreman_id=u.id AND NOT p.handed
      WHERE u.role='foreman' AND u.active GROUP BY u.id ORDER BY count(p.id), u.id LIMIT 1`);
    if(!manager||!foreman)fail('Для создания объекта нужен активный менеджер и прораб');
    const mgr=manager.id, fore=foreman.id;
    await x.q('INSERT INTO clients(id,full_name,phone,email) VALUES($1,$2,$3,$4)', [cid, client, phone, String(a.email || '').trim() || null]);
    await x.q(`INSERT INTO properties(id,address,client_id,manager_id,foreman_id,status,funnel_stage,property_type,total_area,
      contract_date,work_start,planned_due,cadastre_no,keys_info,contract_no,lat,lng,district,location_source)
      VALUES($1,$2,$3,$4,$5,'measure','Лид',$6,$7,$8,$9,$10,$11,'Ключи у менеджера',$12,$13,$14,$15,$16)`,
      [pid,addr,cid,mgr,fore,location.type,area,x.D(0),x.D(7),x.D(42),
       `50:29:0010${203+pid}:${100+pid*7}`,'Д-'+(2026000+pid*13),location.lat,location.lng,location.district,location.source]);
    const estId = (await x.q("SELECT nextval('estimate_seq') n"))[0].n;
    await x.q("INSERT INTO estimates(id,property_id,version_no,total_amount,status,created_on) VALUES($1,$2,'1.0',0,'active',current_date)", [estId, pid]);
    for (const l of lines) {
      await x.q(`INSERT INTO estimate_lines(id,estimate_id,item_id,quantity,unit_price,line_total,stage_key,title,factor,auto_qty,crew_id)
        VALUES(nextval('estimate_line_seq'),$1,$2,$3,$4,$5,$6,$7,$8,true,$9)`,
        [estId,l.item,l.qty,l.price,l.qty*l.price,l.stage,l.name,l.factor,fore]);
    }
    const taskIds=new Map();
    const allocated=await x.q("SELECT nextval('project_task_seq')::int id FROM generate_series(1,$1::int)",[template.stages.length]);
    template.stages.forEach((s,i)=>taskIds.set(s.k,allocated[i].id));
    for (const s of template.stages) {
      const id=taskIds.get(s.k);
      await x.q(`INSERT INTO tasks(id,property_id,name,assignee_id,status,stage_key,duration_days,phase,warranty_years,material_norms,predecessor_task_id)
        VALUES($1,$2,$3,$4,'wait',$5,$6,$7,$8,$9,$10)`,[id,pid,s.n,fore,s.k,s.dur,s.phase,s.warranty,s.norms,taskIds.get(s.after[0])??null]);
      for (const k of s.after) await x.q('INSERT INTO task_dependencies(task_id,depends_on_id) VALUES($1,$2)',[id,taskIds.get(k)]);
      await x.q("INSERT INTO daily_reports(task_id,author_id,status,checklist_data) VALUES($1,$2,'draft',$3)",
        [id,fore,JSON.stringify(s.cl.map(t=>({t,done:false,photo:false})))]);
    }
    for (let i = 0; i < M.PAYT.length; i++)
      await x.q("INSERT INTO payments(id,property_id,payment_no,label,pct,amount,planned_date,status) VALUES($1,$2,$3,$4,$5,0,$6,'pending')", [pid * 10 + i + 1, pid, i + 1, M.PAYT[i][0], M.PAYT[i][1], x.D(7 + M.PAYT[i][2])]);
    await syncTotals(x, pid); await recalc(x, pid);
    await x.event(pid, 'Карточка объекта создана');
    return { id: pid, contract: 'Д-' + (2026000 + pid * 13), code: phone.replace(/\D/g, '').slice(-4) };
  } },
  'property.setLocation': { roles: STAFF, fn:async(x,a)=>{
    const p=await getProp(x,a.property);
    const location=validateLocation(propertyLocation,a,p);
    await x.q('UPDATE properties SET district=$1,property_type=$2,lat=$3,lng=$4,location_source=$5 WHERE id=$6',
      [location.district,location.type,location.lat,location.lng,location.source,p.id]);
    await x.event(p.id,'Обновлены район, тип или точка объекта');
  } },
  'property.setArea': { roles: EST, fn: async (x, a) => {
    const p = await getProp(x, a.property); const area = num(a.area);
    if (area < 5 || area > 2000) fail('Площадь должна быть от 5 до 2000 м²');
    await x.q('UPDATE properties SET total_area=$1 WHERE id=$2', [area, p.id]);
    await x.q(`UPDATE estimate_lines l SET quantity=round(l.factor*$1::numeric,1), line_total=round(l.factor*$1::numeric,1)*l.unit_price
      FROM estimates e WHERE l.estimate_id=e.id AND e.property_id=$2 AND e.status='active' AND l.auto_qty AND l.factor IS NOT NULL`, [area, p.id]);
    await syncTotals(x, p.id); await x.event(p.id, `Площадь изменена на ${area} м², смета пересчитана`);
  } },
  'property.setFunnel': { roles: STAFF, fn: async (x, a) => {
    const p = await getProp(x, a.property);
    if (!['Лид', 'Договор', 'В работе', 'Пауза', 'Сдан'].includes(a.stage)) fail('Неизвестная стадия');
    if (a.stage === 'Сдан') return handOver(x, p, a.date);
    if (p.handed) {
      await x.q('UPDATE handover_packages SET superseded_at=now() WHERE property_id=$1 AND superseded_at IS NULL', [p.id]);
      await x.q('UPDATE properties SET handed=false, act_signed=false WHERE id=$1', [p.id]);
    }
    await x.q('UPDATE properties SET funnel_stage=$1 WHERE id=$2', [a.stage, p.id]);
    await recalc(x, p.id); await x.event(p.id, 'Статус воронки: ' + a.stage);
  } },
  'property.handover': { roles: STAFF, fn: async (x, a) => {
    return handOver(x, await getProp(x, a.property), a.date);
  } },

  'estimate.line.update': { roles: EST, fn: async (x, a) => {
    const l = (await x.q("SELECT l.*, e.property_id FROM estimate_lines l JOIN estimates e ON e.id=l.estimate_id AND e.status='active' WHERE l.id=$1", [+a.id]))[0];
    if (!l) fail('Строка сметы не найдена', 404);
    const p = await getProp(x, l.property_id);
    let qty = +l.quantity, price = +l.unit_price, auto = l.auto_qty, crew = l.crew_id;
    if (a.qty !== undefined) { qty = num(a.qty); if (qty < 0) fail('Объём не может быть отрицательным'); auto = false; }
    if (a.price !== undefined) { price = num(a.price); if (price < 0) fail('Цена не может быть отрицательной'); }
    if (a.crew !== undefined) crew = ((await x.q("SELECT id FROM users WHERE full_name=$1 AND role='foreman' AND active", [a.crew]))[0] || {}).id || crew;
    await x.q('UPDATE estimate_lines SET quantity=$1, unit_price=$2, line_total=$3, auto_qty=$4, crew_id=$5 WHERE id=$6', [qty, price, qty * price, auto, crew, l.id]);
    await syncTotals(x, p.id);
  } },
  'estimate.line.add': { roles: EST, fn: async (x, a) => {
    const p=await getProp(x,a.property);
    const fromCatalog=a.item!==undefined&&a.item!==null&&a.item!=='';
    const itemId=fromCatalog?Number(a.item):null;
    if(fromCatalog&&(!Number.isInteger(itemId)||itemId<1||itemId>2147483647))fail('Позиция справочника не найдена',404);
    let [item]=fromCatalog?await x.q('SELECT id,name,unit,sale_price FROM items WHERE id=$1 AND catalogued',[itemId]):[];
    if(fromCatalog&&!item)fail('Позиция справочника не найдена',404);
    const name=item?.name||String(a.name||'').trim(), unit=item?.unit||String(a.unit||'').trim();
    if(!name||!unit||name.length>160||unit.length>25)fail('Укажите название и единицу измерения');
    if(!(await x.q('SELECT 1 FROM tasks WHERE property_id=$1 AND stage_key=$2',[p.id,a.stage])).length)fail('Выберите этап объекта');
    const qty=num(a.qty),price=num(fromCatalog&&(a.price===''||a.price===undefined)?item.sale_price??0:a.price);
    if(qty<0||price<0||qty>9999999999.99||price>9999999999.99||qty*price>=1e12)fail('Проверьте объём и цену');
    if(!item)[item]=await x.q('SELECT id FROM items WHERE name=$1 AND unit=$2 ORDER BY catalogued DESC,id LIMIT 1',[name,unit]);
    if (!item) {
      [item]=await x.q("INSERT INTO items(id,name,unit,item_type,sale_price) VALUES(nextval('catalog_item_seq'),$1,$2,'work',$3) RETURNING id",[name,unit,price]);
    }
    const est = (await x.q("SELECT id FROM estimates WHERE property_id=$1 AND status='active'", [p.id]))[0];
    await x.q('INSERT INTO estimate_lines(id,estimate_id,item_id,quantity,unit_price,line_total,stage_key,title,factor,auto_qty,crew_id) VALUES(nextval(\'estimate_line_seq\'),$1,$2,$3,$4,$5,$6,$7,NULL,false,$8)',
      [est.id, item.id, qty, price, qty * price, a.stage, name, p.foreman_id]);
    await syncTotals(x, p.id); await x.event(p.id, `В смету добавлено: ${name}`);
  } },
  'estimate.line.delete': { roles: EST, fn: async (x, a) => {
    const l = (await x.q("SELECT l.*, e.property_id FROM estimate_lines l JOIN estimates e ON e.id=l.estimate_id AND e.status='active' WHERE l.id=$1", [+a.id]))[0];
    if (!l) fail('Строка сметы не найдена', 404);
    const p = await getProp(x, l.property_id);
    await x.q('DELETE FROM estimate_lines WHERE id=$1', [l.id]);
    await syncTotals(x, p.id); await x.event(p.id, `Из сметы удалено: ${l.title}`);
  } },
  'estimate.saveVersion': { roles: EST, fn: async (x, a) => {
    const p = await getProp(x, a.property);
    const act = (await x.q("SELECT * FROM estimates WHERE property_id=$1 AND status='active'", [p.id]))[0];
    const total = await syncTotals(x, p.id);
    const arc = (await x.q("SELECT nextval('estimate_seq') n"))[0].n;
    await x.q("INSERT INTO estimates(id,property_id,version_no,total_amount,status,created_on,has_lines_snapshot) VALUES($1,$2,$3,$4,'archived',current_date,true)",[arc,p.id,act.version_no,total]);
    await x.q(`INSERT INTO estimate_lines(id,estimate_id,item_id,quantity,unit_price,line_total,stage_key,title,factor,auto_qty,crew_id,lineage,stage_label)
      SELECT nextval('estimate_line_seq'),$1,l.item_id,l.quantity,l.unit_price,l.line_total,l.stage_key,l.title,l.factor,l.auto_qty,l.crew_id,l.lineage,t.name
      FROM estimate_lines l LEFT JOIN tasks t ON t.property_id=$3 AND t.stage_key=l.stage_key WHERE l.estimate_id=$2 ORDER BY l.id`,[arc,act.id,p.id]);
    const [a1, b1] = act.version_no.split('.').map(Number); const next = `${a1}.${b1 + 1}`;
    await x.q('UPDATE estimates SET version_no=$1 WHERE id=$2', [next, act.id]);
    await x.event(p.id, `Сохранена версия сметы ${act.version_no}`);
    return { saved: act.version_no, next };
  } },

  'task.create': { roles: STAFF, fn: async (x,a) => {
    const p=await getProp(x,a.property);
    if(p.handed)fail('Сначала верните объект в работу',409);
    const ts=await tasksOf(x,p.id);
    if(ts.length>=200)fail('На объекте может быть не более 200 этапов и подзадач');
    const parent=a.parent?ts.find(t=>t.k===a.parent):null;
    if(a.parent&&!parent)fail('Родительский этап не найден',404);
    for(let ancestor=parent,depth=0;ancestor;ancestor=ts.find(t=>t.k===ancestor.parent)){
      if(ancestor.status==='done')fail('Нельзя добавить подзадачу в сданный этап');
      if(++depth>6)fail('Допускается не больше шести уровней вложенности');
    }
    const n=String(a.name||'').trim(), dur=Number(a.duration), warranty=Number(a.warranty??parent?.warranty_years??2);
    const phase=a.phase||parent?.phase||'rough';
    const subcontractor=String(a.subcontractor||'').trim()||null;
    if(!n||n.length>120||!Number.isInteger(dur)||dur<1||dur>90)fail('Укажите название и длительность этапа от 1 до 90 дней');
    if(!['rough','finish'].includes(phase)||!Number.isInteger(warranty)||warranty<1||warranty>25)fail('Проверьте фазу и срок гарантии');
    if(subcontractor?.length>120)fail('Название субподрядчика должно быть до 120 символов');
    if(!Array.isArray(a.checklist)||!a.checklist.length||a.checklist.length>30||a.checklist.some(line=>typeof line!=='string'||!line.trim()||line.trim().length>180))fail('Укажите от 1 до 30 пунктов чек-листа');
    if(!Array.isArray(a.after)||new Set(a.after).size!==a.after.length||a.after.some(k=>!ts.some(t=>t.k===k)))fail('Предшественники должны быть этапами этого объекта');
    const [{id}]=await x.q("SELECT nextval('project_task_seq')::int id");
    const k='task_'+id;
    const task={id,k,n,dur,delay:0,after:a.after,parent:parent?.k};
    try{M.sched([...ts,task],x.off(p.work_start));}catch(e){fail(e.message);}
    const owner=parent?.assignee_id||p.foreman_id;
    await x.q(`INSERT INTO tasks(id,property_id,name,stage_key,duration_days,phase,warranty_years,material_norms,parent_task_id,assignee_id,subcontractor,predecessor_task_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,'{}',$8,$9,$10,$11)`,
      [id,p.id,n,k,dur,phase,warranty,parent?.id??null,owner,subcontractor,ts.find(t=>t.k===a.after[0])?.id??null]);
    for(const before of a.after)await x.q('INSERT INTO task_dependencies(task_id,depends_on_id) VALUES($1,$2)',[id,ts.find(t=>t.k===before).id]);
    await x.q("INSERT INTO daily_reports(task_id,author_id,status,checklist_data) VALUES($1,$2,'draft',$3)",
      [id,owner,JSON.stringify(a.checklist.map(t=>({t:t.trim(),done:false,photo:false})))]);
    await recalc(x,p.id);
    await x.event(p.id,`Добавлен ${parent?'подэтап':'этап'} «${n}»`);
    return {id,k};
  } },
  'task.setSubcontractor': { roles: STAFF, fn:async(x,a)=>{
    const p=await getProp(x,a.property);
    if(p.handed)fail('Сначала верните объект в работу',409);
    const {t}=await getTask(x,p.id,a.k);
    const name=String(a.name||'').trim();
    if(name.length>120)fail('Название субподрядчика должно быть до 120 символов');
    await x.q('UPDATE tasks SET subcontractor=$1 WHERE id=$2',[name||null,t.id]);
    await x.event(p.id,name?`Субподрядчик этапа «${t.n}»: ${name}`:`Субподрядчик этапа «${t.n}» снят`);
  } },
  'task.delay': { roles: STAFF, fn: async (x, a) => {
    const p = await getProp(x, a.property); const { t } = await getTask(x, p.id, a.k);
    const d = Math.min(3650,Math.max(0, t.delay + Math.trunc(num(a.n))));
    await x.q('UPDATE tasks SET delay_days=$1 WHERE id=$2', [d, t.id]);
    await recalc(x, p.id); await x.event(p.id, `Этап «${t.n}»: сдвиг ${a.n > 0 ? '+' : ''}${a.n} дн.`);
  } },
  'task.setDuration': { roles: STAFF, fn: async (x, a) => {
    const p = await getProp(x, a.property); const { t } = await getTask(x, p.id, a.k);
    const d = Math.trunc(num(a.dur)); if (d < 1 || d > 90) fail('Срок этапа — от 1 до 90 дней');
    await x.q('UPDATE tasks SET duration_days=$1 WHERE id=$2', [d, t.id]);
    await recalc(x, p.id); await x.event(p.id, `Срок этапа «${t.n}» изменён: ${d} дн.`);
  } },
  'task.setOwner': { roles: STAFF, fn: async (x, a) => {
    const p = await getProp(x, a.property); const { t } = await getTask(x, p.id, a.k);
    const u = (await x.q("SELECT id FROM users WHERE full_name=$1 AND role='foreman' AND active", [a.owner]))[0]; if (!u) fail('Прораб не найден');
    await x.q('UPDATE tasks SET assignee_id=$1 WHERE id=$2', [u.id, t.id]);
    await x.event(p.id, `Ответственный за «${t.n}»: ${a.owner}`);
  } },
  'task.start': { roles: FIELD, fn: async (x, a) => {
    const p = await getProp(x, a.property); const { ts, t } = await getTask(x, p.id, a.k);
    await startIfPossible(x, ts, t); await recalc(x, p.id); await x.event(p.id, `Этап «${t.n}» начат`);
  } },
  'task.complete': { roles: FIELD, fn: async (x, a) => {
    const p = await getProp(x, a.property); const { ts, t } = await getTask(x, p.id, a.k);
    if (t.status === 'done') fail('Этап уже сдан');
    await completeTask(x, p, ts, t);
  } },
  'checklist.photo': { roles: FIELD, fn: async (x, a) => {
    const p = await getProp(x, a.property); const { ts, t } = await getTask(x, p.id, a.k);
    const i = Math.trunc(num(a.i)); if (!t.cl[i]) fail('Пункт чек-листа не найден', 404);
    const f = x.photo ? await storeChecklistPhoto(x, p.id, x.photo)
      : (await x.q("SELECT id FROM files WHERE id=$1 AND property_id=$2 AND kind='photo'", [+a.fileId, p.id]))[0];
    if (!f) fail(x.photo ? 'Допустимы JPEG, PNG, WebP' : 'Фото не загружено', x.photo ? 415 : 400);
    await startIfPossible(x, ts, t);
    t.cl[i].photo = true; t.cl[i].photoId = f.id;
    await saveCl(x, t);
    await x.q("INSERT INTO property_photos(property_id,room,phase,photo_date,hue,file_id) VALUES($1,$2,'В процессе',current_date,0,$3)", [p.id, t.n, f.id]);
    await x.q('UPDATE daily_reports SET photos=array_append(photos,$1) WHERE task_id=$2', [String(f.id), t.id]);
    await recalc(x, p.id);
  } },
  'checklist.toggle': { roles: FIELD, fn: async (x, a) => {
    const p = await getProp(x, a.property); const { ts, t } = await getTask(x, p.id, a.k);
    const i = Math.trunc(num(a.i)); if (!t.cl[i]) fail('Пункт чек-листа не найден', 404);
    if (!t.cl[i].photo) fail('Сначала сделайте фото этого пункта');
    await startIfPossible(x, ts, t);
    t.cl[i].done = typeof a.done === 'boolean' ? a.done : !t.cl[i].done; await saveCl(x, t); await recalc(x, p.id);
  } },

  'payment.pay': { roles: ['director', 'manager', 'accountant'], fn: async (x, a) => {
    const p = await getProp(x, a.property);
    const pay = (await x.q('SELECT * FROM payments WHERE property_id=$1 AND payment_no=$2', [p.id, +a.no]))[0];
    if (!pay) fail('Платёж не найден', 404); if (pay.status === 'paid') fail('Платёж уже отмечен как оплаченный');
    await x.q("UPDATE payments SET status='paid', actual_date=current_date WHERE id=$1", [pay.id]);
    await x.event(p.id, `Получена оплата: ${pay.label}, ${Math.round(+pay.amount).toLocaleString('ru-RU')} ₽`);
  } },

  'cart.add': { roles: ['director', 'manager', 'buyer', 'foreman'], fn: async (x, a) => {
    if (a.property !== undefined) await getProp(x, a.property);
    const it = (await x.q('SELECT id FROM items WHERE id=$1 AND stocked', [+a.item]))[0]; if (!it) fail('Материал не найден в справочнике');
    const q = num(a.qty); if (q <= 0 || q > 10000) fail('Количество от 1 до 10000');
    await x.q('INSERT INTO cart_items(item_id,quantity,author) VALUES($1,$2,$3)', [it.id, q, x.user.name]);
  } },
  'po.send': { roles: ['director', 'manager', 'buyer'], fn: async (x) => {
    const items = await x.q('SELECT * FROM items WHERE stocked ORDER BY id');
    const inv = await x.q("SELECT item_id, location_type t, sum(quantity) q FROM warehouse_inventory GROUP BY 1,2");
    const cart = await x.q('SELECT item_id, sum(quantity) q FROM cart_items GROUP BY 1');
    const lines = [];
    for (const i of items) {
      const have = inv.filter(r => r.item_id === i.id && r.t !== 'transit').reduce((s, r) => s + +r.q, 0);
      const transit = inv.filter(r => r.item_id === i.id && r.t === 'transit').reduce((s, r) => s + +r.q, 0);
      let q = have < +i.min_stock ? Math.ceil(+i.min_stock * 2 - have - transit) : 0;
      const c = cart.find(r => r.item_id === i.id); if (c) q = Math.max(q, 0) + +c.q;
      if (q > 0) lines.push({ i, q });
    }
    if (!lines.length) fail('Все материалы в норме — заказывать нечего');
    const bySup = {}; lines.forEach(l => (bySup[l.i.supplier_id] = bySup[l.i.supplier_id] || []).push(l));
    const ids = [];
    for (const [sid, L] of Object.entries(bySup)) {
      const id = (await x.q("SELECT nextval('po_seq') n"))[0].n;
      await x.q("INSERT INTO purchase_orders(id,supplier_id,author_id,status,total_amount) VALUES($1,$2,$3,'Отправлен',$4)", [id, +sid, x.user.uid, L.reduce((s, l) => s + l.q * +l.i.sale_price, 0)]);
      for (const l of L) {
        await x.q('INSERT INTO purchase_order_lines(order_id,item_id,quantity,unit_price) VALUES($1,$2,$3,$4)', [id, l.i.id, l.q, l.i.sale_price]);
        await upsertInv(x, l.i.id, 'transit', 0, l.q);
      }
      ids.push(id);
    }
    await x.q('DELETE FROM cart_items');
    return { orders: ids };
  } },
  'po.sendPlanned': { roles: ['director', 'manager', 'buyer'], fn: async (x, a) => {
    const p = await getProp(x, a.property);
    const lines = (await purchasePlan(x.q)).filter(line => line.property === p.id);
    if (!lines.length) fail('Потребность уже покрыта или в ближайшие семь дней нет подходящих этапов', 409);
    if (planSignature(lines) !== a.signature) fail('Потребность изменилась. Откройте расчёт заказа заново', 409);
    const bySupplier = new Map();
    for (const line of lines) {
      if (!bySupplier.has(line.supplier)) bySupplier.set(line.supplier, []);
      bySupplier.get(line.supplier).push(line);
    }
    const orders = [];
    for (const [supplier, supplierLines] of bySupplier) {
      const id = (await x.q("SELECT nextval('po_seq') n"))[0].n;
      const total = supplierLines.reduce((sum, line) => sum + Math.round(line.quantity * line.price * 100), 0) / 100;
      const due = supplierLines[0].due;
      await x.q("INSERT INTO purchase_orders(id,supplier_id,author_id,status,total_amount,property_id,delivery_due) VALUES($1,$2,$3,'К отправке',$4,$5,$6)",
        [id, supplier, x.user.uid, total, p.id, due]);
      for (const line of supplierLines) {
        await x.q('INSERT INTO purchase_order_lines(order_id,item_id,quantity,unit_price) VALUES($1,$2,$3,$4)',
          [id, line.item, line.quantity, line.price]);
      }
      orders.push(+id);
    }
    await x.event(p.id, 'Сформированы заказы по потребности: ' + orders.join(', '));
    return { orders };
  } },
  'po.cancelDraft': { roles: ['director', 'manager', 'buyer'], fn: async (x, a) => {
    const po = (await x.q('SELECT id, property_id, status FROM purchase_orders WHERE id=$1', [+a.id]))[0];
    if (!po) fail('Заявка не найдена', 404);
    if (po.property_id !== null) await getProp(x, po.property_id);
    if (po.status !== 'К отправке') fail('Отменить можно только черновой заказ', 409);
    await x.q("UPDATE purchase_orders SET status='Отменён' WHERE id=$1", [po.id]);
  } },
  'po.markSent': { roles: ['director', 'manager', 'buyer'], fn: async (x, a) => {
    const po = (await x.q('SELECT id, property_id, status FROM purchase_orders WHERE id=$1', [+a.id]))[0];
    if (!po) fail('Заявка не найдена', 404);
    if (po.property_id !== null) await getProp(x, po.property_id);
    if (po.status !== 'К отправке') fail('Заказ уже отправлен или доставлен', 409);
    for (const line of await x.q('SELECT item_id, quantity FROM purchase_order_lines WHERE order_id=$1', [po.id])) {
      await upsertInv(x, line.item_id, 'transit', 0, +line.quantity);
    }
    await x.q("UPDATE purchase_orders SET status='Отправлен' WHERE id=$1", [po.id]);
  } },
  'po.receive': { roles: ['director', 'manager', 'buyer'], fn: async (x, a) => {
    const po = (await x.q('SELECT * FROM purchase_orders WHERE id=$1', [+a.id]))[0];
    if (!po) fail('Заявка не найдена', 404);
    if (po.property_id !== null) await getProp(x, po.property_id);
    if (po.status === 'Доставлен') fail('Заявка уже принята на склад');
    if (po.status !== 'Отправлен') fail('Сначала отметьте заказ как отправленный', 409);
    for (const l of await x.q('SELECT item_id, quantity FROM purchase_order_lines WHERE order_id=$1', [po.id])) {
      await upsertInv(x, l.item_id, po.property_id === null ? 'central' : 'object', po.property_id ?? 0, +l.quantity);
      await upsertInv(x, l.item_id, 'transit', 0, -l.quantity);
    }
    await x.q("UPDATE purchase_orders SET status='Доставлен' WHERE id=$1", [po.id]);
  } },
  'stock.writeoff': { roles: FIELD, fn: async (x, a) => {
    const p = await getProp(x, a.property);
    const row = (await x.q("SELECT id, quantity FROM warehouse_inventory WHERE item_id=$1 AND location_type='object' AND location_id=$2 FOR UPDATE", [+a.item, p.id]))[0];
    if (!row || +row.quantity <= 0) fail('На объекте нет остатка');
    if (a.expected!==undefined&&num(a.expected)!==+row.quantity) fail('Остаток изменился. Проверьте материал и повторите списание',409);
    const take = a.all ? +row.quantity : Math.min(1, +row.quantity);
    const evidence = await stockEvidence(x,p.id);
    await x.q('UPDATE warehouse_inventory SET quantity=quantity-$1 WHERE id=$2', [take, row.id]);
    await x.q("INSERT INTO transactions(item_id,warehouse_id,property_id,quantity,op_type,task_name,author_id,op_time,unit_cost_at_writeoff,evidence_file_id) VALUES($1,$2,$3,$4,'writeoff_manual','Ручное списание',$5,to_char(now(),'HH24:MI'),(SELECT avg_purchase_price FROM items WHERE id=$1),$6)", [+a.item, row.id, p.id, -take, x.user.uid,evidence]);
    return { zero: +row.quantity - take <= 0 };
  } },
  'inventory.check': { roles: FIELD, fn: async (x, a) => {
    const p = await getProp(x, a.property); const diffs = [];
    if (!Array.isArray(a.counts)||(!a.counts.length&&!x.photo)||a.counts.length>1000) fail('Нет данных пересчёта');
    const evidence = await stockEvidence(x,p.id);
    const seen=new Set();
    for (const c of a.counts) {
      const item=Number(c?.item);
      if(!Number.isInteger(item)||item<1||item>2147483647||seen.has(item))fail('Проверьте список материалов');
      seen.add(item);
      const counted = num(c.qty); if (c.qty===''||c.qty===null||counted<0||counted>10000000) fail('Некорректное количество материала');
      const row = (await x.q("SELECT w.id,w.quantity FROM warehouse_inventory w JOIN items i ON i.id=w.item_id WHERE i.stocked AND w.item_id=$1 AND w.location_type='object' AND w.location_id=$2 FOR UPDATE", [item, p.id]))[0];
      if(!row&&!(await x.q('SELECT 1 FROM items WHERE id=$1 AND stocked',[item])).length)fail('Материал не найден',404);
      const sys = row ? +row.quantity : 0, diff = Math.round((counted - sys) * 100) / 100;
      if(c.expected!==undefined&&num(c.expected)!==sys)fail('Остатки изменились. Пересчитайте материалы ещё раз',409);
      if (diff !== 0) {
        await upsertInv(x, +c.item, 'object', p.id, diff);
        await x.q("INSERT INTO transactions(item_id,warehouse_id,property_id,quantity,op_type,task_name,author_id,op_time,evidence_file_id) VALUES($1,$2,$3,$4,'inventory','Инвентаризация',$5,to_char(now(),'HH24:MI'),$6)", [item,row?.id??null,p.id,diff,x.user.uid,evidence]);
        diffs.push({ item: +c.item, system: sys, counted });
      }
    }
    if(evidence)await x.q('INSERT INTO inventory_evidence(file_id,property_id) VALUES($1,$2)',[evidence,p.id]);
    await x.event(p.id, diffs.length ? `Инвентаризация: расхождений ${diffs.length}` : 'Инвентаризация: расхождений нет');
    if (diffs.length) await x.notify(p.id, 'warn', `Инвентаризация ${shortAddr(p.address)}: расхождений ${diffs.length}`);
    return { diffs };
  } },

  'shift.start': { roles: ['foreman'], fn: async (x, a) => {
    const p = await getProp(x, a.property);
    if ((await x.q('SELECT 1 FROM shifts WHERE user_id=$1 AND ended_at IS NULL', [x.user.uid])).length) fail('Смена уже начата');
    if(p.location_source==='unverified'||p.lat===null||p.lng===null)fail('Попросите менеджера указать точку объекта в паспорте');
    const point=validateLocation(readPoint,a.lat,a.lng);
    if(!point)fail('Не удалось получить координаты устройства');
    const captured=capturedTime(x,a.capturedAt);
    if(captured&&(await x.q('SELECT 1 FROM shifts WHERE user_id=$1 AND ended_at>$2 LIMIT 1',[x.user.uid,captured])).length)fail('Это время пересекается с учтённой сменой',409);
    const dist=M.haversine(point.lat,point.lng,+p.lat,+p.lng), ok=dist<=M.GEOZONE_M;
    await x.q(`INSERT INTO shifts(user_id,property_id,start_lat,start_lng,start_dist_m,hourly_rate_at_start,target_lat,target_lng,started_at)
      VALUES($1,$2,$3,$4,$5,(SELECT hourly_rate FROM employee_rate_history WHERE user_id=$1 AND effective_at<=coalesce($8,clock_timestamp())
        ORDER BY effective_at DESC LIMIT 1),$6,$7,coalesce($8,now()))`,
      [x.user.uid,p.id,point.lat,point.lng,dist,p.lat,p.lng,captured]);
    await x.event(p.id, 'Начало смены');
    if (!ok) await x.notify(p.id, 'warn', `${x.user.name} начал смену вне геозоны объекта ${shortAddr(p.address)}: ${dist} м (допустимо ${M.GEOZONE_M} м)`);
    return { inZone: ok, dist };
  } },
  'shift.end': { roles: ['foreman'], fn: async (x, a) => {
    const s = (await x.q('SELECT s.*, p.lat plat, p.lng plng, p.address, p.location_source FROM shifts s JOIN properties p ON p.id=s.property_id WHERE s.user_id=$1 AND s.ended_at IS NULL', [x.user.uid]))[0];
    if (!s) fail('Смена не начата');
    if (a.property!==undefined&&Number(a.property)!==s.property_id)fail('На этом объекте нет открытой смены',409);
    await getProp(x,s.property_id);
    const point=validateLocation(readPoint,a.lat,a.lng);
    if(!point)fail('Не удалось получить координаты устройства');
    const anchorLat=s.target_lat??(s.location_source==='unverified'?null:s.plat);
    const anchorLng=s.target_lng??(s.location_source==='unverified'?null:s.plng);
    const dist=anchorLat===null||anchorLng===null?null:M.haversine(point.lat,point.lng,+anchorLat,+anchorLng);
    const captured=capturedTime(x,a.capturedAt);
    if(captured&&captured<new Date(s.started_at))fail('Окончание смены раньше её начала',409);
    await x.q('UPDATE shifts SET ended_at=coalesce($5,now()), end_lat=$1, end_lng=$2, end_dist_m=$3 WHERE id=$4',[point.lat,point.lng,dist,s.id,captured]);
    await x.event(s.property_id, 'Конец смены');
    if (dist > M.GEOZONE_M) await x.notify(s.property_id, 'warn', `${x.user.name} закрыл смену вне объекта ${shortAddr(s.address)}: ${dist} м`);
    return { inZone: dist===null?null:dist<=M.GEOZONE_M, dist };
  } },
  'sos': { roles: FIELD, fn: async (x, a) => {
    const p = await getProp(x, a.property);
    const point=validateLocation(readPoint,a.lat,a.lng);
    await x.notify(p.id,'sos',`SOS · ${p.address} · ${x.user.name}${point?` · геопозиция ${point.lat}, ${point.lng}`:' · координаты устройства не получены'}`);
    await x.event(p.id, 'Сигнал SOS из мобильного приложения');
    await queueSos(x);
  } },

  'cr.propose': { roles: STAFF, fn: async (x, a) => {
    const p = await getProp(x, a.property);
    const ex = (await x.q('SELECT status FROM change_requests WHERE property_id=$1', [p.id]))[0];
    if (ex && ex.status === 'pending') fail('Вопрос уже отправлен клиенту');
    const l = (await x.q("SELECT l.id, l.title, l.quantity FROM estimate_lines l JOIN estimates e ON e.id=l.estimate_id AND e.status='active' WHERE e.property_id=$1 AND l.title LIKE 'Плитка%' ORDER BY l.id LIMIT 1", [p.id]))[0];
    if (!l) fail('В смете нет строки с плиткой');
    const base = l.title.replace(/, (серая|бежевая)$/, '');
    await x.q(`INSERT INTO change_requests(property_id,status,line_id,qty,request_text,options) VALUES($1,'pending',$2,$3,$4,$5)
      ON CONFLICT (property_id) DO UPDATE SET status='pending', line_id=$2, qty=$3, request_text=$4, options=$5`,
      [p.id, l.id, l.quantity, 'Выберите цвет плитки для ванной (образцы загружены менеджером).', JSON.stringify([{ n: base + ', серая', diff: 0, color: '#8A939B' }, { n: base + ', бежевая', diff: 60, color: '#CDB89A' }])]);
    await x.event(p.id, 'Клиенту отправлено согласование плитки');
  } },
  'cr.approve': { roles: ['client'], fn: async (x, a) => {
    const p = await getProp(x, x.user.pid);
    const cr = (await x.q('SELECT * FROM change_requests WHERE property_id=$1', [p.id]))[0];
    if (!cr || cr.status !== 'pending') fail('Нет вопросов, ожидающих решения');
    const opt = cr.options[Math.trunc(num(a.opt))]; if (!opt) fail('Вариант не найден');
    await x.q('UPDATE estimate_lines SET title=$1, unit_price=unit_price+$2, line_total=quantity*(unit_price+$2) WHERE id=$3', [opt.n, opt.diff, cr.line_id]);
    await x.q("UPDATE change_requests SET status='approved' WHERE property_id=$1", [p.id]);
    await syncTotals(x, p.id);
    await x.event(p.id, 'Утверждена замена: ' + opt.n);
    await x.notify(p.id, 'info', `Клиент утвердил «${opt.n}» · ${shortAddr(p.address)}`);
  } },
  'act.requestCode': { roles: ['client'], fn: async (x, a) => {
    const p = await getProp(x, x.user.pid);
    const pack = await currentPackage(x.q, p.id);
    if (!p.handed || !pack?.draft_file_id || p.act_signed) fail('Нет выпущенного акта, ожидающего подписи', 409);
    if (+a.draftFileId !== pack.draft_file_id) fail('Версия акта изменилась. Откройте актуальный документ', 409);
    if (!demoMode && !process.env.SMS_RU_API_ID) fail('СМС-подпись пока не настроена', 503);
    const phone = phoneForSms(p.client_phone);
    if (!phone) fail('Уточните номер телефона у менеджера');
    const [existing] = await x.q("SELECT requested_at > now()-interval '1 minute' cooling FROM act_sms_challenges WHERE package_id=$1", [pack.id]);
    if (existing?.cooling) fail('Повторный код можно запросить через минуту после предыдущего запроса', 429);
    const code = String(crypto.randomInt(1000, 10000));
    const nonce = crypto.randomUUID();
    const mode = demoMode ? 'demo' : 'sms';
    await x.q(`INSERT INTO act_sms_challenges(package_id,nonce,code_digest,expires_at,mode)
      VALUES($1,$2,$3,now()+interval '5 minutes',$4)
      ON CONFLICT (package_id) DO UPDATE SET nonce=excluded.nonce,code_digest=excluded.code_digest,
      requested_at=now(),expires_at=excluded.expires_at,attempts=0,sent_at=NULL,provider_message_id=NULL,mode=excluded.mode`,
      [pack.id, nonce, codeDigest(nonce, pack.draft_hash, phone, code), mode]);
    return {nonce, phone, code, number:pack.id, mode};
  } },
  'act.sign': { roles: ['client'], fn: async (x, a) => {
    const p = await getProp(x, x.user.pid);
    const pack = await currentPackage(x.q, p.id);
    if (!p.handed || !pack?.draft_file_id || p.act_signed) fail('Нет выпущенного акта, ожидающего подписи', 409);
    if (+a.draftFileId !== pack.draft_file_id) fail('Версия акта изменилась. Откройте актуальный документ', 409);
    const [challenge] = await x.q('SELECT *, expires_at <= now() expired FROM act_sms_challenges WHERE package_id=$1', [pack.id]);
    if (!challenge?.sent_at || challenge.expired || (challenge.mode === 'demo' && !demoMode)) fail('Запросите новый код');
    if (challenge.attempts >= 5) fail('Слишком много попыток. Запросите новый код', 429);
    const phone = phoneForSms(p.client_phone);
    if (!matchesCode(challenge, pack.draft_hash, phone, a.code)) {
      // Ошибочная попытка должна сохраниться, даже если API вернёт ошибку.
      await x.q('UPDATE act_sms_challenges SET attempts=attempts+1 WHERE package_id=$1', [pack.id]);
      return {signError:'Неверный код'};
    }
    const result = await signDocument(x, pack, {mode:challenge.mode, phoneTail:phone.slice(-4), messageId:challenge.provider_message_id});
    await x.event(p.id, challenge.mode === 'demo' ? 'Акт подтверждён в демо-режиме' : 'Акт подтверждён заказчиком по СМС-коду');
    return result;
  } },

  'claim.create': { roles: ['client', 'director', 'manager'], fn: async (x, a) => {
    const p = await getProp(x, x.user.role === 'client' ? x.user.pid : a.property);
    const text = String(a.text || '').trim(); if (text.length < 3 || text.length > 1000) fail('Опишите проблему (до 1000 символов)');
    await x.q('INSERT INTO claims(property_id,claim_text,status,created_ms,assignee_id) VALUES($1,$2,$3,$4,$5)', [p.id, text, 'new', Date.now(), p.foreman_id]);
    await x.q('UPDATE properties SET alarm=true WHERE id=$1', [p.id]);
    await recalc(x, p.id);
    await x.event(p.id, 'Рекламация: ' + text);
    await x.notify(p.id, 'sos', `Рекламация · ${shortAddr(p.address)}: ${text}`);
  } },
  'claim.take': { roles: FIELD, fn: async (x, a) => {
    const c = (await x.q('SELECT * FROM claims WHERE id=$1', [+a.id]))[0]; if (!c) fail('Заявка не найдена', 404);
    const p = await getProp(x, c.property_id);
    if (c.status !== 'new') fail('Заявка уже принята в работу');
    await x.q("UPDATE claims SET status='work', reaction_ms=$1, reaction_time=to_char(now(),'HH24:MI') WHERE id=$2", [Date.now() - +c.created_ms, c.id]);
    await x.event(p.id, 'Рекламация принята в работу');
  } },
  'claim.close': { roles: FIELD, fn: async (x, a) => {
    const c = (await x.q('SELECT * FROM claims WHERE id=$1', [+a.id]))[0]; if (!c) fail('Заявка не найдена', 404);
    const p = await getProp(x, c.property_id);
    await x.q("UPDATE claims SET status='closed' WHERE id=$1", [c.id]);
    const open = (await x.q("SELECT 1 FROM claims WHERE property_id=$1 AND status<>'closed'", [p.id])).length;
    if (!open) await x.q('UPDATE properties SET alarm=false WHERE id=$1', [p.id]);
    await recalc(x, p.id); await x.event(p.id, 'Рекламация закрыта');
  } },
  'notifications.clear': { roles: STAFF, fn: async (x) => {
    if (x.user.role === 'manager') await x.q('DELETE FROM notifications WHERE property_id IS NULL OR property_id IN (SELECT id FROM properties WHERE manager_id=$1)', [x.user.uid]);
    else await x.q('DELETE FROM notifications');
  } },
};

const offlineOps = new Set(['checklist.photo','checklist.toggle','task.complete','stock.writeoff','fieldJob.create',
  'fieldJob.complete','fieldJob.media','field.add','cart.add','inventory.check','shift.start','shift.end']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function apply(user, ip, name, args, offline, photo) {
  const def = Object.hasOwn(OPS,name) ? OPS[name] : null;
  if (!def) fail('Неизвестная операция', 404);
  if (!def.roles.includes(user.role)) fail('Недостаточно прав для этого действия', 403);
  if (offline !== undefined) {
    if (user.role !== 'foreman' || !offlineOps.has(name)) fail('Операция недоступна офлайн', 403);
    if (offline?.owner !== user.uid) fail('Войдите под тем же сотрудником, чтобы отправить изменения', 401);
    if (typeof offline.id !== 'string' || !uuid.test(offline.id)) fail('Некорректный номер операции');
    if (name === 'checklist.photo' && !Buffer.isBuffer(photo)) fail('Фото не приложено');
  }
  const rollbackFiles = [];
  let committing = false;
  const c = await pool.connect();
  try {
    await c.query('BEGIN'); await c.query('SELECT pg_advisory_xact_lock(42)');
    const today = (await c.query("SELECT to_char(current_date,'YYYY-MM-DD') d")).rows[0].d;
    const x = { c, user, ip, today, photo, offline, rollbackFiles, fail };
    if (user.role!=='client') {
      const {rows:[current]}=await c.query('SELECT active,auth_version FROM users WHERE id=$1',[user.uid]);
      if (!current?.active||current.auth_version!==(user.rev??0)) fail('Сессия истекла. Войдите снова',401);
    }
    x.q = (s, p) => c.query(s, p).then(r => r.rows);
    x.D = n => addDay(today, n);
    x.off = d => (d == null ? null : Math.round((U(d) - U(today)) / 864e5));
    x.actor = user.role === 'client' ? 'Заказчик' : user.name;
    x.event = (pid, txt) => x.q("INSERT INTO timeline_events(property_id,event_date,event_time,actor,event_text,ip) VALUES($1,current_date,to_char(now(),'HH24:MI'),$2,$3,$4)", [pid, x.actor, txt, ip]);
    x.notify = (pid, kind, msg) => x.q("INSERT INTO notifications(property_id,kind,message,op_time) VALUES($1,$2,$3,to_char(now(),'HH24:MI'))", [pid, kind, msg]);
    let fingerprint;
    if (offline !== undefined) {
      const [epoch] = await x.q("SELECT value FROM app_meta WHERE key='offline_epoch'");
      if (offline.epoch !== epoch.value) fail('Данные на сервере были сброшены. Операцию из прежней очереди нельзя отправить', 409);
      const hash = crypto.createHash('sha256').update(JSON.stringify([name, Object.entries(args || {}).sort()]));
      if (photo) hash.update(photo);
      fingerprint = hash.digest('hex');
      const [receipt] = await x.q('SELECT fingerprint, result FROM offline_receipts WHERE user_id=$1 AND operation_id=$2', [user.uid, offline.id]);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) fail('Номер операции уже использован для других данных', 409);
        await c.query('COMMIT');
        return receipt.result;
      }
    }
    const result = (await def.fn(x, args || {})) || null;
    if (fingerprint) {
      await x.q('INSERT INTO offline_receipts(user_id,operation_id,fingerprint,result) VALUES($1,$2,$3,$4)',
        [user.uid, offline.id, fingerprint, JSON.stringify(result)]);
    }
    await c.query("INSERT INTO app_meta(key,value) VALUES('version','1') ON CONFLICT (key) DO UPDATE SET value=(app_meta.value::int+1)::text");
    committing = true;
    await c.query('COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    if (!committing) await Promise.allSettled(rollbackFiles.map(remove => remove()));
    throw e;
  } finally { c.release(); }
}
module.exports = { apply, Err, getProp: null };
