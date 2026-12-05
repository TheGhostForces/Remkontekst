'use strict';

const { hash } = require('./auth');

const { sniff } = require('./files');

const { saveTemplate } = require('./project-templates');

function requiredText(x,value,label,limit) {
  const text=String(value??'').trim();
  if (!text||text.length>limit) x.fail(`${label}: укажите от 1 до ${limit} символов`);
  return text;
}

function optionalText(x,value,label,limit) {
  return String(value??'').trim()?requiredText(x,value,label,limit):null;
}

function amount(x,value,label,max) {
  const n=Number(value);
  if (value===null||value===undefined||value===''||!Number.isFinite(n)||n<0||n>max) x.fail(`${label}: укажите число от 0 до ${max}`);
  return Math.round(n*100)/100;
}

function recordId(x,value) {
  if (value===null||value===undefined||value==='') return null;
  const id=Number(value);
  if (!Number.isInteger(id)||id<1||id>2147483647) x.fail('Запись не найдена',404);
  return id;
}

async function saveSupplier(x,a) {
  const id=recordId(x,a.id);
  const name=requiredText(x,a.name,'Поставщик',120);
  const email=optionalText(x,a.email,'Электронная почта',120);
  if (email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) x.fail('Проверьте электронную почту поставщика');
  if ((await x.q('SELECT 1 FROM suppliers WHERE lower(name)=lower($1) AND id IS DISTINCT FROM $2',[name,id])).length) x.fail('Такой поставщик уже есть',409);
  const values=[name,optionalText(x,a.contact,'Контактное лицо',100),optionalText(x,a.phone,'Телефон',40),email];
  const rows=id===null
    ?await x.q('INSERT INTO suppliers(id,name,contact_person,phone,email) VALUES((SELECT coalesce(max(id),0)+1 FROM suppliers),$1,$2,$3,$4) RETURNING id',values)
    :await x.q('UPDATE suppliers SET name=$1,contact_person=$2,phone=$3,email=$4 WHERE id=$5 RETURNING id',[...values,id]);
  if (!rows.length) x.fail('Поставщик не найден',404);
  return rows[0];
}

async function saveItem(x,a) {
  const id=recordId(x,a.id);
  const [old]=id===null?[]:await x.q('SELECT id,item_type,unit,stocked,barcode FROM items WHERE id=$1 AND catalogued',[id]);
  if (id!==null&&!old) x.fail('Позиция не найдена',404);
  const name=requiredText(x,a.name,'Название',160);
  const itemType=old?.item_type||a.type;
  if (!['material','work'].includes(itemType)) x.fail('Выберите вид позиции');
  const unit=old?.unit||requiredText(x,a.unit,'Единица измерения',25);
  const sale=amount(x,a.sale,'Цена в смете',10000000);
  const stocked=old?.stocked||(!old&&itemType==='material')||(itemType==='material'&&a.stocked===true);
  let cost=null, sku=null, supplier=null, minimum=null, barcode=null;
  if (stocked) {
    sku=requiredText(x,a.sku,'Артикул',60);
    barcode=a.barcode===undefined?old?.barcode??null:optionalText(x,a.barcode,'Штрихкод',80);
    if(barcode&&!/^[\x21-\x7e]+$/.test(barcode))x.fail('Штрихкод должен содержать латинские символы или цифры без пробелов');
    if(barcode&&(await x.q('SELECT 1 FROM items WHERE lower(barcode)=lower($1) AND id IS DISTINCT FROM $2',[barcode,id])).length) x.fail('Штрихкод уже используется',409);
    supplier=recordId(x,a.supplier);
    if (!supplier||!(await x.q('SELECT 1 FROM suppliers WHERE id=$1',[supplier])).length) x.fail('Выберите поставщика');
    cost=amount(x,a.cost,'Закупочная цена',10000000);
    minimum=amount(x,a.minimum,'Минимальный остаток',10000000);
    if ((await x.q('SELECT 1 FROM items WHERE stocked AND lower(sku)=lower($1) AND id IS DISTINCT FROM $2',[sku,id])).length) x.fail('Артикул уже используется',409);
  }
  const values=[name,unit,itemType,sale,stocked,cost,sku,supplier,minimum,barcode];
  const rows=id===null
    ?await x.q(`INSERT INTO items(id,name,unit,item_type,sale_price,stocked,avg_purchase_price,sku,supplier_id,min_stock,barcode,catalogued)
      VALUES(nextval('catalog_item_seq'),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true) RETURNING id`,values)
    :await x.q(`UPDATE items SET name=$1,unit=$2,item_type=$3,sale_price=$4,stocked=$5,avg_purchase_price=$6,sku=$7,
      supplier_id=$8,min_stock=$9,barcode=$10 WHERE id=$11 RETURNING id`,[...values,id]);
  return rows[0];
}

async function saveEmployee(x,a) {
  const id=recordId(x,a.id);
  const [old]=id===null?[]:await x.q('SELECT id,login,role,active,hourly_rate,phone FROM users WHERE id=$1',[id]);
  if (id!==null&&!old) x.fail('Сотрудник не найден',404);
  const name=requiredText(x,a.name,'Имя сотрудника',120);
  const login=old?.login||String(a.login||'').trim().toLowerCase();
  const role=old?.role||a.role;
  const active=a.active===undefined?(old?.active??true):a.active===true;
  const phone=a.phone===undefined?old?.phone??null:optionalText(x,a.phone,'Телефон',40);
  const rate=amount(x,a.rate??old?.hourly_rate??0,'Почасовая ставка',1000000);
  if (!/^[a-z0-9][a-z0-9_.-]{2,63}$/.test(login)) x.fail('Логин должен содержать от 3 до 64 латинских букв, цифр или знаков . _ -');
  if (!['director','manager','estimator','foreman','accountant','buyer'].includes(role)) x.fail('Выберите роль сотрудника');
  if (id===x.user.uid&&!active) x.fail('Нельзя заблокировать свой аккаунт');
  if ((await x.q('SELECT 1 FROM users WHERE (lower(full_name)=lower($1) OR login=$2) AND id IS DISTINCT FROM $3',[name,login,id])).length) x.fail('Такое имя или логин уже используется',409);
  const password=String(a.password??'');
  if ((id===null||password)&&(password.length<12||password.length>128)) x.fail('Пароль должен содержать от 12 до 128 символов');
  const digest=password?hash(password):null;
  const rows=id===null
    ?await x.q(`INSERT INTO users(id,full_name,login,role,phone,active,hourly_rate,password_hash)
      VALUES((SELECT coalesce(max(id),0)+1 FROM users),$1,$2,$3,$4,$5,$6,$7) RETURNING id`,[name,login,role,phone,active,rate,digest])
    :await x.q(`UPDATE users SET full_name=$1,phone=$2,active=$3,hourly_rate=$4,password_hash=coalesce($5,password_hash),
      auth_version=auth_version+CASE WHEN $5 IS NOT NULL OR active<>$3 THEN 1 ELSE 0 END WHERE id=$6 RETURNING id`,[name,phone,active,rate,digest,id]);
  return rows[0];
}

async function savePhoto(x,a) {
  const id=recordId(x,a.id);
  if (!id||!(await x.q('SELECT 1 FROM items WHERE id=$1 AND catalogued AND item_type=\'material\'',[id])).length) x.fail('Материал не найден',404);
  const mime=Buffer.isBuffer(x.photo)?sniff(x.photo)?.[0]:null;
  if (!mime?.startsWith('image/')) x.fail('Допустимы JPEG, PNG и WebP',415);
  await x.q(`INSERT INTO catalog_photos(item_id,mime,data) VALUES($1,$2,$3)
    ON CONFLICT(item_id) DO UPDATE SET mime=excluded.mime,data=excluded.data`,[id,mime,x.photo]);
  return {id};
}

async function loadSettings(q) {
  const [items,suppliers,employees,templates]=await Promise.all([
    q(`SELECT i.id,i.name,i.unit,i.item_type type,i.sale_price sale,i.avg_purchase_price cost,i.stocked,
      i.sku,i.barcode,i.supplier_id supplier,i.min_stock minimum,p.item_id IS NOT NULL photo
      FROM items i LEFT JOIN catalog_photos p ON p.item_id=i.id WHERE i.catalogued ORDER BY i.name,i.id`),
    q('SELECT id,name,contact_person contact,phone,email FROM suppliers ORDER BY name,id'),
    q('SELECT id,full_name name,login,role,phone,active,hourly_rate rate FROM users ORDER BY full_name,id'),
    q('SELECT id,name,stages,lines FROM project_templates ORDER BY id'),
  ]);
  return {items,suppliers,employees,templates};
}

const settingOperations = {
  'settings.supplier.save': {roles:['director'], fn:saveSupplier},
  'settings.item.save': {roles:['director'], fn:saveItem},
  'settings.employee.save': {roles:['director'], fn:saveEmployee},
  'settings.item.photo': {roles:['director'], fn:savePhoto},
  'settings.template.save': {roles:['director'], fn:saveTemplate},
};

module.exports = { settingOperations, loadSettings };
