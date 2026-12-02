'use strict';
const express = require('express');
const { Pool, types } = require('pg');
const fs = require('fs');
const path = require('path');

types.setTypeParser(1082, v => v);   // DATE -> 'YYYY-MM-DD' (без сдвига часовых поясов)
types.setTypeParser(1700, v => v);   // NUMERIC -> строка, приводим сами

const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgres://remkontekst:remkontekst@localhost:5432/remkontekst' });
const q = (s, p) => pool.query(s, p).then(r => r.rows);
const U = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const addDay = (today, n) => new Date(U(today) + n * 864e5).toISOString().slice(0, 10);
const by = (rows, key) => rows.reduce((m, r) => ((m[r[key]] = m[r[key]] || []).push(r), m), {});
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- чтение: таблицы -> модель интерфейса ---------- */
async function loadState() {
  const today = (await q("SELECT to_char(current_date,'YYYY-MM-DD') d"))[0].d;
  const off = d => (d == null ? null : Math.round((U(d) - U(today)) / 864e5));
  const [props, tasks, deps, reps, ests, lines, pays, photos, tl, claims, crs, tx, notes, cart, pos, inv, ver] = await Promise.all([
    q(`SELECT p.*, c.full_name client, c.phone, c.email, um.full_name mgr, uf.full_name foreman
       FROM properties p JOIN clients c ON c.id=p.client_id
       LEFT JOIN users um ON um.id=p.manager_id LEFT JOIN users uf ON uf.id=p.foreman_id ORDER BY p.id`),
    q('SELECT t.*, u.full_name owner FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id ORDER BY t.id'),
    q('SELECT d.task_id, t.stage_key FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on_id ORDER BY d.depends_on_id'),
    q('SELECT task_id, checklist_data FROM daily_reports'),
    q('SELECT * FROM estimates ORDER BY id'),
    q(`SELECT l.*, e.property_id, i.unit, u.full_name crew FROM estimate_lines l JOIN estimates e ON e.id=l.estimate_id
       JOIN items i ON i.id=l.item_id LEFT JOIN users u ON u.id=l.crew_id ORDER BY l.id`),
    q('SELECT * FROM payments ORDER BY property_id, payment_no'),
    q('SELECT * FROM property_photos ORDER BY id'),
    q('SELECT * FROM timeline_events ORDER BY id DESC'),
    q('SELECT * FROM claims ORDER BY id'),
    q('SELECT * FROM change_requests'),
    q('SELECT t.*, u.full_name who FROM transactions t LEFT JOIN users u ON u.id=t.author_id ORDER BY t.id DESC'),
    q('SELECT * FROM notifications ORDER BY id DESC'),
    q('SELECT c.*, i.id iid FROM cart_items c JOIN items i ON i.id=c.item_id ORDER BY c.id'),
    q(`SELECT o.*, s.name sup, u.full_name author FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id
       LEFT JOIN users u ON u.id=o.author_id ORDER BY o.id DESC`),
    q('SELECT * FROM warehouse_inventory ORDER BY id'),
    q("SELECT value FROM app_meta WHERE key='version'"),
  ]);
  const depBy = by(deps, 'task_id'), repBy = by(reps, 'task_id');
  const T = by(tasks, 'property_id'), E = by(ests, 'property_id'), L = by(lines, 'property_id');
  const P = by(pays, 'property_id'), PH = by(photos, 'property_id'), TL = by(tl, 'property_id');
  const CL = by(claims, 'property_id'), CR = Object.fromEntries(crs.map(r => [r.property_id, r]));
  const objs = props.map(p => ({
    id: p.id, addr: p.address, type: p.property_type, area: +p.total_area, client: p.client, phone: p.phone, email: p.email,
    mgr: p.mgr, foreman: p.foreman, start: off(p.work_start), due: off(p.planned_due), funnel: p.funnel_stage,
    x: +p.map_x, y: +p.map_y, handed: p.handed, alarm: p.alarm, cadastre: p.cadastre_no, keys: p.keys_info,
    notes: p.notes || '', contract: p.contract_no, actSigned: p.act_signed,
    tasks: (T[p.id] || []).map(t => ({
      k: t.stage_key, n: t.name, dur: t.duration_days, after: (depBy[t.id] || []).map(d => d.stage_key), status: t.status,
      delay: t.delay_days, owner: t.owner, as: off(t.actual_start), ae: off(t.actual_end),
      cl: repBy[t.id] ? repBy[t.id][0].checklist_data : [],
    })),
    est: (L[p.id] || []).map(l => ({
      id: l.id % 1000, stage: l.stage_key, name: l.title, unit: l.unit, f: +l.factor, price: +l.unit_price,
      item: l.item_id < 100 ? l.item_id : 0, qty: +l.quantity, auto: l.auto_qty, crew: l.crew,
    })),
    pay: (P[p.id] || []).map(x => ({ label: x.label, pct: +x.pct, paid: x.status === 'paid', due: off(x.planned_date) })),
    ver: (E[p.id] || []).map(e => ({ v: e.version_no, total: +e.total_amount, d: off(e.created_on) })),
    photos: (PH[p.id] || []).map(x => ({ room: x.room, phase: x.phase, d: off(x.photo_date), h: x.hue })),
    tl: (TL[p.id] || []).map(e => ({ d: off(e.event_date), h: e.event_time, who: e.actor, txt: e.event_text, ip: e.ip })),
    claims: (CL[p.id] || []).map(c => ({ text: c.claim_text, status: c.status, t0: +c.created_ms, react: c.reaction_time })),
    cr: CR[p.id] ? { status: CR[p.id].status, line: CR[p.id].line_id, qty: +CR[p.id].qty, text: CR[p.id].request_text, opts: CR[p.id].options } : null,
  }));
  const ST = { central: {}, obj: {}, transit: {} };
  inv.forEach(r => {
    if (r.location_type === 'central') ST.central[r.item_id] = +r.quantity;
    else if (r.location_type === 'transit') ST.transit[r.item_id] = +r.quantity;
    else (ST.obj[r.location_id] = ST.obj[r.location_id] || {})[r.item_id] = +r.quantity;
  });
  return {
    today, version: ver[0] ? ver[0].value : '0', objs, ST,
    tx: tx.map(t => ({ h: t.op_time, item: t.item_id, qty: +t.quantity, obj: t.property_id, task: t.task_name, who: t.who })),
    notes: notes.map(n => ({ txt: n.message, kind: n.kind, h: n.op_time, objId: n.property_id })),
    cart: cart.map(c => ({ id: c.iid, qty: +c.quantity, who: c.author })),
    po: pos.map(o => ({ id: o.id, sup: o.sup, author: o.author, status: o.status, sum: +o.total_amount })),
  };
}

/* ---------- запись: модель интерфейса -> таблицы (одна транзакция) ---------- */
async function saveState(st) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(42)');
    const today = (await c.query("SELECT to_char(current_date,'YYYY-MM-DD') d")).rows[0].d;
    const D = n => (n == null ? null : addDay(today, n));
    const users = Object.fromEntries((await c.query('SELECT id, full_name FROM users')).rows.map(r => [r.full_name, r.id]));
    const sups = Object.fromEntries((await c.query('SELECT id, name FROM suppliers')).rows.map(r => [r.name, r.id]));
    await c.query('TRUNCATE clients, warehouse_inventory, purchase_orders, cart_items, notifications RESTART IDENTITY CASCADE');
    await c.query('DELETE FROM items WHERE id >= 100');
    const ins = (sql, p) => c.query(sql, p);

    // работы и нестандартные материалы получают свои строки в номенклатуре
    const wk = new Map(); let wi = 100;
    st.objs.forEach(o => o.est.forEach(l => {
      if (l.item) return;
      const k = l.name + '|' + l.unit;
      if (!wk.has(k)) wk.set(k, { id: wi++, name: l.name, unit: l.unit, price: l.price,
        type: /^(Плитка|Ламинат)/.test(l.name) ? 'material' : 'work' });
    }));
    for (const w of wk.values())
      await ins('INSERT INTO items(id,name,unit,item_type,sale_price) VALUES($1,$2,$3,$4,$5)', [w.id, w.name, w.unit, w.type, w.price]);

    const taskId = (o, k) => o.id * 100 + o.tasks.findIndex(t => t.k === k) + 1;
    for (const o of st.objs) {
      const total = o.est.reduce((a, l) => a + l.qty * l.price, 0);
      await ins('INSERT INTO clients(id,full_name,phone,email) VALUES($1,$2,$3,$4)', [o.id, o.client, o.phone, o.email]);
      await ins(`INSERT INTO properties(id,address,client_id,manager_id,foreman_id,status,funnel_stage,property_type,total_area,contract_date,
        work_start,planned_due,map_x,map_y,cadastre_no,keys_info,notes,contract_no,handed,alarm,act_signed)
        VALUES($1,$2,$1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [o.id, o.addr, users[o.mgr] || null, users[o.foreman] || null, o.status || 'measure', o.funnel, o.type, o.area,
         D(o.ver[0] ? o.ver[0].d : o.start - 3), D(o.start), D(o.due), o.x, o.y, o.cadastre, o.keys, o.notes, o.contract, !!o.handed, !!o.alarm, !!o.actSigned]);

      for (let i = 0; i < o.ver.length; i++) {
        const v = o.ver[i], last = i === o.ver.length - 1;
        await ins('INSERT INTO estimates(id,property_id,version_no,total_amount,status,created_on,approved_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [o.id * 100 + i + 1, o.id, v.v, v.total, last ? 'active' : 'archived', D(v.d), i === 0 ? D(v.d) : null]);
      }
      const activeEst = o.id * 100 + o.ver.length;
      for (const l of o.est) {
        const itemId = l.item || wk.get(l.name + '|' + l.unit).id;
        await ins(`INSERT INTO estimate_lines(id,estimate_id,item_id,quantity,unit_price,line_total,stage_key,title,factor,auto_qty,crew_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [o.id * 1000 + l.id, activeEst, itemId, l.qty, l.price, l.qty * l.price, l.stage, l.name, l.f, !!l.auto, users[l.crew] || null]);
      }
      for (const t of o.tasks) {
        const id = taskId(o, t.k);
        await ins(`INSERT INTO tasks(id,property_id,name,assignee_id,planned_start,planned_end,actual_start,actual_end,status,stage_key,duration_days,delay_days)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [id, o.id, t.n, users[t.owner] || null, D(t.ps), D(t.pe),
           t.as != null ? D(t.as) : t.status !== 'wait' ? D(t.ps) : null,
           t.ae != null ? D(t.ae) : t.status === 'done' ? D(t.pe) : null, t.status, t.k, t.dur, t.delay]);
      }
      for (const t of o.tasks) {
        const id = taskId(o, t.k);
        for (const a of t.after) await ins('INSERT INTO task_dependencies(task_id,depends_on_id) VALUES($1,$2)', [id, taskId(o, a)]);
        if (t.after.length) await ins('UPDATE tasks SET predecessor_task_id=$1 WHERE id=$2', [taskId(o, t.after[0]), id]);
        await ins('INSERT INTO daily_reports(task_id,author_id,status,checklist_data) VALUES($1,$2,$3,$4)',
          [id, users[t.owner] || null, t.status === 'done' ? 'closed' : 'draft', JSON.stringify(t.cl)]);
      }
      for (let i = 0; i < o.pay.length; i++) {
        const p = o.pay[i];
        await ins('INSERT INTO payments(id,property_id,payment_no,label,pct,amount,planned_date,actual_date,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [o.id * 10 + i + 1, o.id, i + 1, p.label, p.pct, p.pct / 100 * total, D(p.due), p.paid ? D(p.due) : null, p.paid ? 'paid' : 'pending']);
      }
      for (const f of o.photos)
        await ins('INSERT INTO property_photos(property_id,room,phase,photo_date,hue) VALUES($1,$2,$3,$4,$5)', [o.id, f.room, f.phase, D(f.d), Math.round(f.h)]);
      for (const e of [...o.tl].reverse())   // старые события получают меньший id
        await ins('INSERT INTO timeline_events(property_id,event_date,event_time,actor,event_text,ip) VALUES($1,$2,$3,$4,$5,$6)', [o.id, D(e.d), e.h, e.who, e.txt, e.ip]);
      for (const cl of o.claims)
        await ins('INSERT INTO claims(property_id,claim_text,status,created_ms,reaction_time) VALUES($1,$2,$3,$4,$5)', [o.id, cl.text, cl.status, cl.t0, cl.react || null]);
      if (o.cr)
        await ins('INSERT INTO change_requests(property_id,status,line_id,qty,request_text,options) VALUES($1,$2,$3,$4,$5,$6)',
          [o.id, o.cr.status, o.cr.line, o.cr.qty, o.cr.text, JSON.stringify(o.cr.opts)]);
    }

    // склад
    const wh = {};
    const putInv = async (item, type, loc, qty) => {
      wh[`${item}:${type}:${loc}`] = (await ins('INSERT INTO warehouse_inventory(item_id,location_type,location_id,quantity) VALUES($1,$2,$3,$4) RETURNING id',
        [item, type, loc, qty])).rows[0].id;
    };
    for (const [i, v] of Object.entries(st.ST.central)) await putInv(+i, 'central', 0, v);
    for (const [pid, bag] of Object.entries(st.ST.obj)) for (const [i, v] of Object.entries(bag)) await putInv(+i, 'object', +pid, v);
    for (const [i, v] of Object.entries(st.ST.transit)) await putInv(+i, 'transit', 0, v);
    for (const t of [...st.tx].reverse()) {
      const o = st.objs.find(x => x.id === t.obj);
      const task = o && o.tasks.find(x => x.n === t.task);
      await ins('INSERT INTO transactions(item_id,warehouse_id,property_id,quantity,op_type,task_id,task_name,author_id,op_time) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [t.item, wh[`${t.item}:object:${t.obj}`] || null, t.obj, t.qty, t.task === 'Ручное списание' ? 'writeoff_manual' : 'writeoff_auto',
         task ? taskId(o, task.k) : null, t.task, users[t.who] || null, t.h]);
    }
    for (const p of st.po)
      await ins('INSERT INTO purchase_orders(id,supplier_id,author_id,status,total_amount) VALUES($1,$2,$3,$4,$5)', [p.id, sups[p.sup], users[p.author] || null, p.status, p.sum]);
    for (const x of st.cart) await ins('INSERT INTO cart_items(item_id,quantity,author) VALUES($1,$2,$3)', [x.id, x.qty, x.who]);
    for (const n of [...st.notes].reverse())
      await ins('INSERT INTO notifications(property_id,kind,message,op_time) VALUES($1,$2,$3,$4)', [n.objId || null, n.kind, n.txt, n.h]);

    const v = (await ins(`INSERT INTO app_meta(key,value) VALUES('version','1')
      ON CONFLICT (key) DO UPDATE SET value=(app_meta.value::int+1)::text RETURNING value`)).rows[0].value;
    await c.query('COMMIT');
    return v;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}

/* ---------- запуск ---------- */
async function init() {
  for (let i = 1; ; i++) {
    try { await pool.query('SELECT 1'); break; }
    catch (e) { if (i > 40) throw e; console.log(`Ждём базу данных (${i})…`); await sleep(1500); }
  }
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  if (!(await q("SELECT 1 FROM app_meta WHERE key='seeded'")).length) {
    await saveState(JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8')));
    await pool.query("INSERT INTO app_meta(key,value) VALUES('seeded','1')");
    console.log('Демо-данные загружены в БД');
  }
}

const app = express();
app.use(express.json({ limit: '10mb' }));
const wrap = f => (req, res) => f(req, res).catch(e => { console.error(e); res.status(500).json({ error: e.message }); });
app.get('/api/health', wrap(async (_, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); }));
app.get('/api/version', wrap(async (_, res) => res.json({ version: ((await q("SELECT value FROM app_meta WHERE key='version'"))[0] || {}).value || '0' })));
app.get('/api/state', wrap(async (_, res) => res.json(await loadState())));
app.put('/api/state', wrap(async (req, res) => {
  const s = req.body;
  if (!s || !Array.isArray(s.objs) || !s.ST) return res.status(400).json({ error: 'bad state' });
  res.json({ version: await saveState(s) });
}));
app.post('/api/reset', wrap(async (_, res) => res.json({ version: await saveState(JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8'))) })));
const PUB = fs.existsSync(path.join(__dirname, 'public')) ? path.join(__dirname, 'public') : path.join(__dirname, '..', 'public');
app.use(express.static(PUB));

init().then(() => app.listen(process.env.PORT || 3000, () => console.log('РемКонтекст: http://localhost:' + (process.env.PORT || 3000))))
  .catch(e => { console.error('Не удалось запустить сервер', e); process.exit(1); });
