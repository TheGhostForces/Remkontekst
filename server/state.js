'use strict';
/* Чтение: таблицы -> модель интерфейса, с учётом роли пользователя. */
const { pool } = require('./db');
const mapConfig = require('./map-config');
const q = (s, p) => pool.query(s, p).then(r => r.rows);
const U = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d); };
const by = (rows, key) => rows.reduce((m, r) => ((m[r[key]] = m[r[key]] || []).push(r), m), {});
const { canReadHandover } = require('./files');
const { GEOZONE_M } = require('./model');
const OFFICE = ['director', 'manager', 'estimator', 'accountant', 'buyer'];

async function loadShifts(ids) {
  const rows = await q(`SELECT s.id, s.property_id, s.user_id, u.full_name,
    to_char(s.started_at, 'YYYY-MM-DD HH24:MI') started, to_char(s.ended_at, 'YYYY-MM-DD HH24:MI') ended,
    extract(epoch FROM s.ended_at-s.started_at) seconds,
    coalesce(s.hourly_rate_at_start, u.hourly_rate) rate,
    round(extract(epoch FROM s.ended_at-s.started_at) * coalesce(s.hourly_rate_at_start, u.hourly_rate) / 3600, 2) labor,
    s.hourly_rate_at_start IS NULL estimated, s.start_dist_m, s.end_dist_m
    FROM shifts s JOIN users u ON u.id=s.user_id
    WHERE s.property_id=ANY($1) ORDER BY s.started_at DESC, s.id DESC`, [ids]);
  return rows.map(s => ({
    id: s.id, property: s.property_id, user: s.user_id, name: s.full_name, started: s.started, ended: s.ended,
    seconds: s.seconds === null ? null : +s.seconds, rate: +s.rate, labor: s.labor === null ? null : +s.labor,
    estimated: s.estimated, startDistance: s.start_dist_m, endDistance: s.end_dist_m,
    outStart: s.start_dist_m > GEOZONE_M, outEnd: s.end_dist_m > GEOZONE_M,
  }));
}

function summarizeFinance(o, estimate, payments, material, shifts) {
  const cents = (rows, key) => rows.reduce((sum, row) => sum + Math.round((+row[key] || 0) * 100), 0);
  const closed = shifts.filter(s => s.ended !== null);
  const paidCents = cents(payments.filter(p => p.status === 'paid'), 'amount');
  const laborCents = cents(closed, 'labor');
  const materialCents = Math.round((+material?.cost || 0) * 100);
  const costCents = laborCents + materialCents;
  const incomplete = Boolean(material?.incomplete);
  const resultCents = incomplete ? null : paidCents - costCents;
  const duration = o.tasks.reduce((sum, t) => sum + t.dur, 0);
  const completed = o.tasks.reduce((sum, t) => {
    if (t.status === 'done') return sum + t.dur;
    if (t.status !== 'work' || !t.cl.length) return sum;
    return sum + t.dur * t.cl.filter(c => c.done).length / t.cl.length;
  }, 0);
  const readiness = o.handed ? 1 : duration ? completed / duration : 0;
  const projectedCents = incomplete || readiness === 0 || (readiness < 1 && costCents === 0)
    ? null : Math.round(costCents / readiness);
  const budgetCents = Math.round((+estimate?.total_amount || 0) * 100);
  return {
    paid: paidCents / 100, materials: materialCents / 100, labor: laborCents / 100, cost: costCents / 100,
    result: resultCents === null ? null : resultCents / 100,
    margin: resultCents === null || !paidCents ? null : 100 * resultCents / paidCents,
    readiness: readiness * 100,
    projectedCost: projectedCents === null ? null : projectedCents / 100,
    projectedResult: projectedCents === null || !estimate ? null : (budgetCents - projectedCents) / 100,
    estimated: Boolean(material?.estimated || closed.some(s => s.estimated)), incomplete,
  };
}

async function loadState(scope) {
  const today = (await q("SELECT to_char(current_date,'YYYY-MM-DD') d"))[0].d;
  const off = d => (d == null ? null : Math.round((U(d) - U(today)) / 864e5));
  const office = OFFICE.includes(scope.role), isClient = scope.role === 'client';
  let where = 'TRUE', par = [];
  if (scope.role === 'manager') { where = 'p.manager_id=$1'; par = [scope.uid]; }
  else if (scope.role === 'foreman') { where = 'p.foreman_id=$1'; par = [scope.uid]; }
  else if (isClient) { where = 'p.id=$1'; par = [scope.pid]; }
  const props = await q(`SELECT p.*, c.full_name client, c.phone, c.email, um.full_name mgr, uf.full_name foreman
    FROM properties p JOIN clients c ON c.id=p.client_id LEFT JOIN users um ON um.id=p.manager_id LEFT JOIN users uf ON uf.id=p.foreman_id
    WHERE ${where} ORDER BY p.id`, par);
  const ids = props.map(p => p.id);
  const poRoles = ['director', 'manager', 'accountant', 'buyer'].includes(scope.role);
  const canReadFinance = ['director', 'manager', 'accountant'].includes(scope.role);
  const field = ['director','manager','foreman'].includes(scope.role);
  const [tasks, deps, reps, ests, lines, pays, photos, tl, claims, crs, docs, handovers, tx, notes, cart, pos, inv, items, sups, ver, open, todaySec, shifts, materialCosts, templates, roster, jobs, inventoryPhotos] = await Promise.all([
    q('SELECT t.*, u.full_name owner, parent.stage_key parent FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id LEFT JOIN tasks parent ON parent.id=t.parent_task_id WHERE t.property_id=ANY($1) ORDER BY t.id', [ids]),
    q('SELECT d.task_id, t.stage_key FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on_id WHERE t.property_id=ANY($1) ORDER BY d.depends_on_id', [ids]),
    q('SELECT r.task_id, r.checklist_data FROM daily_reports r JOIN tasks t ON t.id=r.task_id WHERE t.property_id=ANY($1)', [ids]),
    q('SELECT * FROM estimates WHERE property_id=ANY($1) ORDER BY id', [ids]),
    q(`SELECT l.*, e.property_id, i.unit, i.stocked, i.item_type, u.full_name crew FROM estimate_lines l JOIN estimates e ON e.id=l.estimate_id AND e.status='active'
       JOIN items i ON i.id=l.item_id LEFT JOIN users u ON u.id=l.crew_id WHERE e.property_id=ANY($1) ORDER BY l.id`, [ids]),
    q('SELECT * FROM payments WHERE property_id=ANY($1) ORDER BY property_id, payment_no', [ids]),
    q('SELECT * FROM property_photos WHERE property_id=ANY($1) ORDER BY id', [ids]),
    q('SELECT * FROM timeline_events WHERE property_id=ANY($1) ORDER BY id DESC', [ids]),
    q('SELECT * FROM claims WHERE property_id=ANY($1) ORDER BY id', [ids]),
    q('SELECT * FROM change_requests WHERE property_id=ANY($1)', [ids]),
    q(`SELECT f.id, f.property_id, f.title, f.mime, f.size, f.created_at::date::text d FROM files f
      WHERE f.kind='document' AND NOT f.internal_report AND f.property_id=ANY($1) AND ($2 OR NOT f.generated_document)
      AND NOT EXISTS (SELECT 1 FROM handover_packages h WHERE h.property_id=f.property_id AND h.superseded_at IS NULL
        AND f.id IN (h.draft_file_id,h.signed_file_id,h.warranty_file_id)) ORDER BY f.id`, [ids, canReadHandover(scope.role)]),
    canReadHandover(scope.role) ? q(`SELECT property_id, handover_date::text date, draft_file_id, signed_file_id, warranty_file_id, signature_mode
      FROM handover_packages WHERE property_id=ANY($1) AND superseded_at IS NULL`, [ids]) : [],
    isClient ? [] : q(`SELECT t.*, u.full_name who FROM transactions t LEFT JOIN users u ON u.id=t.author_id WHERE t.property_id=ANY($1) ORDER BY t.id DESC LIMIT 300`, [ids]),
    isClient ? [] : q('SELECT * FROM notifications WHERE property_id=ANY($1) OR ($2 AND property_id IS NULL) ORDER BY id DESC LIMIT 100', [ids, office]),
    isClient ? [] : q(`SELECT c.* FROM cart_items c WHERE ${office ? 'TRUE' : 'c.author=$1'} ORDER BY c.id`, office ? [] : [scope.name]),
    poRoles ? q(`SELECT o.*, o.created_on::text created, o.delivery_due::text due, s.name sup, u.full_name author, p.address
      FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id LEFT JOIN users u ON u.id=o.author_id
      LEFT JOIN properties p ON p.id=o.property_id
      WHERE $1<>'manager' OR o.property_id IS NULL OR p.manager_id=$2 ORDER BY o.id DESC`, [scope.role, scope.uid]) : [],
    isClient ? [] : q("SELECT * FROM warehouse_inventory WHERE (location_type='object' AND location_id=ANY($1)) OR ($2 AND location_type IN ('central','transit')) ORDER BY id", [ids, office]),
    q('SELECT i.*, s.name sup, ph.item_id IS NOT NULL photo FROM items i LEFT JOIN suppliers s ON s.id=i.supplier_id LEFT JOIN catalog_photos ph ON ph.item_id=i.id WHERE i.stocked ORDER BY i.id'),
    q('SELECT name, phone FROM suppliers ORDER BY id'),
    q("SELECT key,value FROM app_meta WHERE key IN ('version','offline_epoch')"),
    scope.uid ? q("SELECT property_id, started_at, target_lat, target_lng, start_dist_m, extract(epoch from now()-started_at)::int sec FROM shifts WHERE user_id=$1 AND ended_at IS NULL", [scope.uid]) : [],
    scope.uid ? q("SELECT COALESCE(sum(extract(epoch from ended_at-started_at)),0)::int s FROM shifts WHERE user_id=$1 AND ended_at IS NOT NULL AND started_at::date=current_date", [scope.uid]) : [{ s: 0 }],
    canReadFinance ? loadShifts(ids) : [],
    canReadFinance ? q(`SELECT t.property_id, round(sum(-t.quantity * coalesce(t.unit_cost_at_writeoff, i.avg_purchase_price)), 2) cost,
      bool_or(t.unit_cost_at_writeoff IS NULL) estimated,
      bool_or(coalesce(t.unit_cost_at_writeoff, i.avg_purchase_price) IS NULL) incomplete
      FROM transactions t JOIN items i ON i.id=t.item_id
      WHERE t.property_id=ANY($1) AND t.op_type IN ('writeoff_auto','writeoff_manual') AND t.quantity < 0
      GROUP BY t.property_id`, [ids]) : [],
    ['director','manager'].includes(scope.role) ? q('SELECT id,name FROM project_templates ORDER BY id') : [],
    ['director','manager','estimator'].includes(scope.role) ? q("SELECT id,full_name name,role FROM users WHERE active AND role IN ('manager','foreman') ORDER BY full_name,id") : [],
    field ? q(`SELECT j.id,j.property_id,j.kind,j.title,j.work_date::text date,j.completed_at IS NOT NULL done,
      (SELECT coalesce(json_agg(json_build_object('id',f.id,'mime',f.mime) ORDER BY f.id),'[]')
       FROM field_job_media m JOIN files f ON f.id=m.file_id WHERE m.job_id=j.id) media
      FROM field_jobs j WHERE j.property_id=ANY($1) ORDER BY j.work_date,j.id`,[ids]) : [],
    field ? q(`SELECT property_id,file_id id,to_char(created_at,'DD.MM.YYYY HH24:MI') time
      FROM inventory_evidence WHERE property_id=ANY($1) ORDER BY file_id DESC LIMIT 100`,[ids]) : [],
  ]);
  const depBy = by(deps, 'task_id'), repBy = by(reps, 'task_id');
  const T = by(tasks, 'property_id'), E = by(ests, 'property_id'), L = by(lines, 'property_id');
  const P = by(pays, 'property_id'), PH = by(photos, 'property_id'), TL = by(tl, 'property_id');
  const CL = by(claims, 'property_id'), CR = Object.fromEntries(crs.map(r => [r.property_id, r])), DC = by(docs, 'property_id');
  const shiftsByProperty = by(shifts, 'property');
  const materialsByProperty = Object.fromEntries(materialCosts.map(row => [row.property_id, row]));
  const handoverByProperty = Object.fromEntries(handovers.map(h => [h.property_id, h]));
  const jobsByProperty=by(jobs,'property_id'), inventoryByProperty=by(inventoryPhotos,'property_id');
  const objs = props.map(p => {
    const active = (E[p.id] || []).find(e => e.status === 'active');
    const o = {
      id:p.id, addr:p.address, type:p.property_type, district:p.district, budget:active?+active.total_amount:0, area: +p.total_area, client: p.client, phone: p.phone, email: p.email,
      mgr: p.mgr, foreman: p.foreman, start: off(p.work_start), due: off(p.planned_due), funnel: p.funnel_stage, status: p.status,
      lat:p.lat===null?null:+p.lat, lng:p.lng===null?null:+p.lng, locationSource:p.location_source, handed: p.handed, alarm: p.alarm, cadastre: p.cadastre_no, keys: p.keys_info,
      notes: p.notes || '', contract: p.contract_no, actSigned: p.act_signed,
      tasks: (T[p.id] || []).map(t => ({
        id: t.id, k: t.stage_key, n: t.name, dur: t.duration_days, after: (depBy[t.id] || []).map(d => d.stage_key), status: t.status,
        phase:t.phase, parent:t.parent, warranty:t.warranty_years, subcontractor:t.subcontractor,
        delay:t.delay_days, owner:t.owner, ps:off(t.planned_start), pe:off(t.planned_end), as:off(t.actual_start), ae:off(t.actual_end), cl: repBy[t.id] ? repBy[t.id][0].checklist_data : [],
      })),
      est: (L[p.id] || []).map(l => ({ id: l.id, stage: l.stage_key, name: l.title, unit: l.unit, f: +l.factor, price: +l.unit_price,
        item: l.stocked ? l.item_id : 0, type:l.item_type, qty: +l.quantity, auto: l.auto_qty, crew: l.crew })),
      pay: (P[p.id] || []).map(x => ({ no: x.payment_no, label: x.label, pct: +x.pct, paid: x.status === 'paid', due: off(x.planned_date) })),
      verLabel: active ? active.version_no : '1.0',
      verId: active?.id??null,
      ver: (E[p.id] || []).filter(e => e.status === 'archived').map(e => ({ id:e.id, v:e.version_no, total:+e.total_amount, d:off(e.created_on) })),
      photos: (PH[p.id] || []).map(x => ({ id:x.id, room: x.room, phase: x.phase, d: off(x.photo_date), h: x.hue || 0, file: x.file_id })),
      docs: (DC[p.id] || []).map(d => ({ id: d.id, title: d.title, mime: d.mime, size: d.size, d: d.d })),
      tl: (TL[p.id] || []).map(e => ({ d: off(e.event_date), h: e.event_time, who: e.actor, txt: e.event_text, ip: e.ip })),
      claims: (CL[p.id] || []).map(c => ({ id: c.id, text: c.claim_text, status: c.status, t0: +c.created_ms, react: c.reaction_time, reactMs: c.reaction_ms == null ? null : +c.reaction_ms })),
      cr: CR[p.id] ? { status: CR[p.id].status, line: CR[p.id].line_id, qty: +CR[p.id].qty, text: CR[p.id].request_text, opts: CR[p.id].options } : null,
    };
    const handover = handoverByProperty[p.id];
    if (handover) o.handover = {date:handover.date, draft:handover.draft_file_id, signed:handover.signed_file_id,
      warranty:handover.warranty_file_id, mode:handover.signature_mode};
    if (canReadFinance) {
      o.finance = summarizeFinance(o, active, P[p.id] || [], materialsByProperty[p.id], shiftsByProperty[p.id] || []);
    }
    if(field) {
      o.jobs=(jobsByProperty[p.id]||[]).map(({property_id,...job})=>job);
      o.inventoryPhotos=inventoryByProperty[p.id]||[];
    }
    if (isClient) { delete o.lat;delete o.lng;delete o.locationSource;delete o.notes; delete o.keys; o.tl = o.tl.map(e => ({ d: e.d, h: e.h, who: e.who, txt: e.txt })); o.est.forEach(l => delete l.crew); o.tasks.forEach(t => {delete t.owner;delete t.subcontractor;}); delete o.foreman; }
    return o;
  });
  const ST = { central: {}, obj: {}, transit: {} };
  inv.forEach(r => {
    if (r.location_type === 'central') ST.central[r.item_id] = +r.quantity;
    else if (r.location_type === 'transit') ST.transit[r.item_id] = +r.quantity;
    else (ST.obj[r.location_id] = ST.obj[r.location_id] || {})[r.item_id] = +r.quantity;
  });
  const sh = open[0];
  return {
    today, version: ver.find(row => row.key === 'version')?.value || '0', objs, ST,
    ...(scope.role === 'foreman' ? { offline: { epoch: ver.find(row => row.key === 'offline_epoch').value, expiresAt: scope.exp * 1000 } } : {}),
    ...(canReadFinance ? { shifts } : {}),
    me: { id: scope.uid || null, name: scope.name, role: scope.role, pid: scope.pid || null,
      shift: sh ? { property: sh.property_id, sec: sh.sec, startedAt:+sh.started_at,
        lat:sh.target_lat===null?null:+sh.target_lat,lng:sh.target_lng===null?null:+sh.target_lng,
        out:sh.start_dist_m>200 } : null, todaySec: todaySec[0].s },
    templates, roster,
    ...(office?{mapConfig}:{}),
    items: items.map(i => ({ id: i.id, n: i.name, sku: i.sku, barcode:i.barcode, unit: i.unit, sup: i.sup, min: +i.min_stock, price: +i.sale_price, photo:i.photo })),
    suppliers: Object.fromEntries(sups.map(s => [s.name, s.phone])),
    tx: tx.map(t => ({ h: t.op_time, item: t.item_id, qty: +t.quantity, obj: t.property_id, task: t.task_name, who: t.who,...(field?{evidence:t.evidence_file_id}:{}) })),
    notes: notes.map(n => ({ txt: n.message, kind: n.kind, h: n.op_time, objId: n.property_id })),
    cart: cart.map(c => ({ id: c.item_id, qty: +c.quantity, who: c.author })),
    po: pos.map(o => ({ id: o.id, sup: o.sup, author: o.author, status: o.status, sum: +o.total_amount,
      property:o.property_id, address: o.address, created: o.created, due: o.due })),
  };
}
module.exports = { loadState };
