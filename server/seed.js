'use strict';
/* Первичное наполнение БД демо-данными (при первом запуске и по кнопке «Сбросить данные»). */
const { pool } = require('./db');
const { legacyStage } = require('./project-templates');
const U = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const addDay = (today, n) => new Date(U(today) + n * 864e5).toISOString().slice(0, 10);

async function seedDatabase(st) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(42)');
    const today = (await c.query("SELECT to_char(current_date,'YYYY-MM-DD') d")).rows[0].d;
    const D = n => (n == null ? null : addDay(today, n));
    const users = {'Орлов Д.':1,'Лебедева Н.':2,'Громов П.':3,'Фомин К.':4,'Ершов А.':5,'Ковалёв С.':6,'Мельникова Т.':7};
    const sups = {'СтройМаркет':1,'Тиккурила Центр':2,'ПаркетСити':3};
    await c.query('TRUNCATE clients, warehouse_inventory, purchase_orders, cart_items, notifications, files RESTART IDENTITY CASCADE');
    await c.query('DELETE FROM items WHERE NOT catalogued AND NOT stocked');
    await c.query('TRUNCATE offline_receipts');
    await c.query("UPDATE app_meta SET value=gen_random_uuid()::text WHERE key='offline_epoch'");
    const ins = (sql, p) => c.query(sql, p);

    const wk = new Map();
    st.objs.forEach(o => o.est.forEach(l => {
      if (l.item) return;
      const k = l.name + '|' + l.unit;
      if (!wk.has(k)) wk.set(k, { name: l.name, unit: l.unit, price: l.price, type: /^(Плитка|Ламинат)/.test(l.name) ? 'material' : 'work' });
    }));
    for (const w of wk.values()) {
      const {rows:[existing]}=await ins('SELECT id FROM items WHERE name=$1 AND unit=$2 AND item_type=$3 ORDER BY catalogued DESC,id LIMIT 1',[w.name,w.unit,w.type]);
      if (existing) w.id=existing.id;
      else {
        const {rows:[created]}=await ins("INSERT INTO items(id,name,unit,item_type,sale_price) VALUES(nextval('catalog_item_seq'),$1,$2,$3,$4) RETURNING id",[w.name,w.unit,w.type,w.price]);
        w.id=created.id;
      }
    }

    const taskId = (o, k) => o.id * 100 + o.tasks.findIndex(t => t.k === k) + 1;
    for (const o of st.objs) {
      await ins('INSERT INTO clients(id,full_name,phone,email) VALUES($1,$2,$3,$4)', [o.id, o.client, o.phone, o.email]);
      await ins(`INSERT INTO properties(id,address,client_id,manager_id,foreman_id,status,funnel_stage,property_type,total_area,contract_date,
        work_start,planned_due,map_x,map_y,cadastre_no,keys_info,notes,contract_no,handed,alarm,act_signed,lat,lng,location_source)
        VALUES($1,$2,$1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,'demo')`,
        [o.id, o.addr, users[o.mgr] || null, users[o.foreman] || null, o.status || 'measure', o.funnel, o.type, o.area,
         D(o.ver[0] ? o.ver[0].d : o.start - 3), D(o.start), D(o.due), o.x, o.y, o.cadastre, o.keys, o.notes, o.contract, !!o.handed, !!o.alarm, !!o.actSigned,
         (55.32 + o.id * 0.0013).toFixed(6), (38.65 + o.id * 0.0021).toFixed(6)]);
      const estId = o.id * 100 + 1;
      await ins('INSERT INTO estimates(id,property_id,version_no,total_amount,status,created_on,approved_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [estId, o.id, '1.0', o.est.reduce((a, l) => a + l.qty * l.price, 0), 'active', D(o.ver[0].d), D(o.ver[0].d)]);
      for (const l of o.est) {
        const itemId = l.item || wk.get(l.name + '|' + l.unit).id;
        await ins(`INSERT INTO estimate_lines(id,estimate_id,item_id,quantity,unit_price,line_total,stage_key,title,factor,auto_qty,crew_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [o.id * 1000 + l.id, estId, itemId, l.qty, l.price, l.qty * l.price, l.stage, l.name, l.f, !!l.auto, users[l.crew] || null]);
      }
      for (const t of o.tasks) {
        const {phase,warranty,norms}=legacyStage(t.k);
        await ins(`INSERT INTO tasks(id,property_id,name,assignee_id,planned_start,planned_end,actual_start,actual_end,status,stage_key,duration_days,delay_days,phase,warranty_years,material_norms)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [taskId(o, t.k), o.id, t.n, users[t.owner] || null, D(t.ps), D(t.pe), t.status !== 'wait' ? D(t.ps) : null, t.status === 'done' ? D(t.pe) : null, t.status, t.k, t.dur, t.delay,phase,warranty,norms]);
      }
      for (const t of o.tasks) {
        const id = taskId(o, t.k);
        for (const a of t.after) await ins('INSERT INTO task_dependencies(task_id,depends_on_id) VALUES($1,$2)', [id, taskId(o, a)]);
        if (t.after.length) await ins('UPDATE tasks SET predecessor_task_id=$1 WHERE id=$2', [taskId(o, t.after[0]), id]);
        await ins('INSERT INTO daily_reports(task_id,author_id,status,checklist_data) VALUES($1,$2,$3,$4)',
          [id, users[t.owner] || null, t.status === 'done' ? 'closed' : 'draft', JSON.stringify(t.cl)]);
      }
      const total = o.est.reduce((a, l) => a + l.qty * l.price, 0);
      for (let i = 0; i < o.pay.length; i++) {
        const p = o.pay[i];
        await ins('INSERT INTO payments(id,property_id,payment_no,label,pct,amount,planned_date,actual_date,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [o.id * 10 + i + 1, o.id, i + 1, p.label, p.pct, p.pct / 100 * total, D(p.due), p.paid ? D(p.due) : null, p.paid ? 'paid' : 'pending']);
      }
      for (const f of o.photos)
        await ins('INSERT INTO property_photos(property_id,room,phase,photo_date,hue) VALUES($1,$2,$3,$4,$5)', [o.id, f.room, f.phase, D(f.d), Math.round(f.h)]);
      for (const e of [...o.tl].reverse())
        await ins('INSERT INTO timeline_events(property_id,event_date,event_time,actor,event_text,ip) VALUES($1,$2,$3,$4,$5,$6)', [o.id, D(e.d), e.h, e.who, e.txt, e.ip]);
      if (o.cr)
        await ins('INSERT INTO change_requests(property_id,status,line_id,qty,request_text,options) VALUES($1,$2,$3,$4,$5,$6)',
          [o.id, o.cr.status, o.id * 1000 + o.cr.line, o.cr.qty, o.cr.text, JSON.stringify(o.cr.opts)]);
    }
    const wh = {};
    const putInv = async (item, type, loc, qty) => {
      wh[`${item}:${type}:${loc}`] = (await ins('INSERT INTO warehouse_inventory(item_id,location_type,location_id,quantity) VALUES($1,$2,$3,$4) RETURNING id', [item, type, loc, qty])).rows[0].id;
    };
    for (const [i, v] of Object.entries(st.ST.central)) await putInv(+i, 'central', 0, v);
    for (const [pid, bag] of Object.entries(st.ST.obj)) for (const [i, v] of Object.entries(bag)) await putInv(+i, 'object', +pid, v);
    for (const [i, v] of Object.entries(st.ST.transit)) await putInv(+i, 'transit', 0, v);
    for (const p of st.po)
      await ins('INSERT INTO purchase_orders(id,supplier_id,author_id,status,total_amount) VALUES($1,$2,$3,$4,$5)', [p.id, sups[p.sup], users[p.author] || null, p.status, p.sum]);
    await ins(`INSERT INTO app_meta(key,value) VALUES('version','1') ON CONFLICT (key) DO UPDATE SET value=(app_meta.value::int+1)::text`);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
module.exports = { seedDatabase };
