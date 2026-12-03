'use strict';

const { createHash } = require('node:crypto');

const { NORM } = require('./model');



function calculatePlan(tasks, stock, transit, items) {
  const centiUnits = n => Math.round(Number(n) * 100);
  const local = new Map(), shared = new Map(), outstanding = new Map();
  const key = (property, item) => `${property}/${item}`;
  const add = (map, id, n) => map.set(id, (map.get(id) || 0) + n);
  const use = (map, id, n) => {
    const taken = Math.min(n, Math.max(0, map.get(id) || 0));
    add(map, id, -taken);
    return n - taken;
  };
  for (const row of stock) {
    const quantity = Math.max(0, centiUnits(row.quantity) - centiUnits(row.reserved_qty));
    if (row.location_type === 'object') add(local, key(row.location_id, row.item_id), quantity);
    else add(shared, row.item_id, quantity);
  }
  for (const row of transit) {
    const quantity = centiUnits(row.quantity);
    add(local, key(row.property_id, row.item_id), quantity);
    if (row.status === 'Отправлен') add(shared, row.item_id, -quantity);
  }
  const catalog = new Map(items.map(item => [item.id, item]));
  for (const task of tasks) {
    for (const [id, factor] of Object.entries(NORM[task.stage_key] || {})) {
      const item = catalog.get(+id);
      if (!item) continue;
      const taskQuantity = Math.round(factor * Number(task.total_area) * 10) * 10;
      const idByProperty = key(task.property_id, item.id);
      const shortfall = use(shared, item.id, use(local, idByProperty, taskQuantity));
      if (!shortfall) continue;
      if (!outstanding.has(idByProperty)) {
        outstanding.set(idByProperty, {
          property: task.property_id, name: item.name, sku: item.sku, unit: item.unit,
          item: item.id, supplier: item.supplier_id, supplierName: item.supplier_name,
          price: Number(item.avg_purchase_price), due: task.due, quantity: 0,
        });
      }
      outstanding.get(idByProperty).quantity += shortfall;
    }
  }
  return Array.from(outstanding.values(), line => ({ ...line, quantity: line.quantity / 100 }));
}

async function purchasePlan(q) {
  const tasks = await q(`SELECT t.property_id, t.stage_key, p.total_area, t.planned_start::text due
    FROM tasks t JOIN properties p ON p.id=t.property_id
    WHERE NOT p.handed AND p.funnel_stage IN ('Договор','В работе') AND t.status<>'done'
      AND t.planned_start>=current_date AND t.planned_start<current_date+7
    ORDER BY t.planned_start, p.id, t.id`);
  const stock = await q('SELECT item_id, location_type, location_id, quantity, reserved_qty FROM warehouse_inventory');
  const transit = await q(`SELECT o.property_id, o.status, l.item_id, sum(l.quantity) quantity
    FROM purchase_orders o JOIN purchase_order_lines l ON o.id=l.order_id
    WHERE o.property_id IS NOT NULL AND o.status IN ('К отправке','Отправлен')
    GROUP BY o.property_id, o.status, l.item_id`);
  const items = await q(`SELECT i.id, i.name, i.sku, i.unit, i.avg_purchase_price, i.supplier_id, s.name supplier_name
    FROM items i JOIN suppliers s ON s.id=i.supplier_id
    WHERE i.item_type='material' AND i.avg_purchase_price IS NOT NULL`);
  return calculatePlan(tasks, stock, transit, items);
}

function planSignature(lines) {
  return createHash('sha256').update(JSON.stringify(lines)).digest('hex');
}

async function loadPurchaseOrder(q, id, user) {
  const rows = await q(`SELECT o.id, o.status, o.created_on::text, o.delivery_due::text, o.total_amount,
    p.address, s.name supplier, s.email, s.contact_person
    FROM purchase_orders o JOIN suppliers s ON s.id=o.supplier_id
    LEFT JOIN properties p ON p.id=o.property_id
    WHERE o.id=$1 AND ($2<>'manager' OR o.property_id IS NULL OR p.manager_id=$3)`, [id, user.role, user.uid]);
  const order = rows[0];
  if (!order) return null;
  order.lines = await q(`SELECT i.name, i.sku, i.unit, l.quantity, l.unit_price,
    round(l.quantity*l.unit_price,2) total
    FROM purchase_order_lines l JOIN items i ON i.id=l.item_id WHERE order_id=$1 ORDER BY l.id`, [id]);
  return order;
}

module.exports = { purchasePlan, planSignature, loadPurchaseOrder };
