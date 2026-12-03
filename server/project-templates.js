'use strict';

const { ESTT, NORM, STAGES } = require('./model');

function legacyStage(key) {
  return {
    phase:['tile','paint','lam'].includes(key) ? 'finish' : 'rough',
    warranty:['el','pl'].includes(key) ? 5 : 2,
    norms:NORM[key] || {},
  };
}

async function initializeTemplates(pool) {
  const c=await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(42)');
    const {rows:missing}=await c.query('SELECT DISTINCT stage_key FROM tasks WHERE material_norms IS NULL');
    for (const {stage_key:key} of missing) {
      const {phase,warranty,norms}=legacyStage(key);
      await c.query('UPDATE tasks SET phase=$1,warranty_years=$2,material_norms=$3 WHERE stage_key=$4 AND material_norms IS NULL', [phase,warranty,norms,key]);
    }
    const {rowCount}=await c.query('SELECT 1 FROM project_templates WHERE id=1');
    if (!rowCount) {
      const lines=[];
      for (const [k,name,unit,factor,price,material] of ESTT) {
        let item=material;
        if (!item) {
          const {rows:[existing]}=await c.query('SELECT id FROM items WHERE name=$1 AND unit=$2 ORDER BY catalogued DESC,id LIMIT 1',[name,unit]);
          if (existing) item=existing.id;
          else {
            const type=name.startsWith('Плитка керамогранит')?'material':'work';
            const {rows:[created]}=await c.query("INSERT INTO items(id,name,unit,item_type,sale_price,catalogued) VALUES(nextval('catalog_item_seq'),$1,$2,$3,$4,true) RETURNING id", [name,unit,type,price]);
            item=created.id;
          }
        }
        await c.query('UPDATE items SET catalogued=true WHERE id=$1',[item]);
        lines.push({stage:k,item,factor,price});
      }
      const stages=STAGES.map(stage=>({...stage,...legacyStage(stage.k)}));
      await c.query('INSERT INTO project_templates(id,name,stages,lines) VALUES(1,$1,$2,$3)',
        ['Стандартный ремонт',JSON.stringify(stages),JSON.stringify(lines)]);
    }
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK').catch(()=>{});
    throw error;
  } finally { c.release(); }
}

async function saveTemplate(x, input) {
  const {fail}=x;
  const name=String(input.name||'').trim();
  if (!name || name.length>100) fail('Укажите название шаблона до 100 символов');
  if (!Array.isArray(input.stages)||!input.stages.length||input.stages.length>50) fail('В шаблоне должно быть от 1 до 50 этапов');
  if (!Array.isArray(input.lines)||!input.lines.length||input.lines.length>300) fail('В шаблоне сметы должно быть от 1 до 300 строк');
  const catalog=new Map((await x.q('SELECT id,stocked FROM items WHERE catalogued')).map(item=>[item.id,item]));
  const keys=new Set();
  const stages=input.stages.map(stage=>{
    const {k}=stage||{};
    const n=String(stage?.n||'').trim();
    const dur=Number(stage?.dur), warranty=Number(stage?.warranty);
    if (typeof k!=='string'||!/^[a-z][a-z0-9_-]{0,29}$/.test(k)||keys.has(k)) fail('Коды этапов должны быть уникальными');
    if (!n||n.length>100||!Number.isInteger(dur)||dur<1||dur>90) fail('Укажите название и длительность этапа от 1 до 90 дней');
    const {phase,after,cl}=stage;
    if (!['rough','finish'].includes(phase)||!Number.isInteger(warranty)||warranty<1||warranty>25) fail('Проверьте фазу и срок гарантии этапа');
    if (!Array.isArray(after)||new Set(after).size!==after.length||after.some(key=>!keys.has(key))) fail('Предшественники этапа должны стоять выше него');
    if (!Array.isArray(cl)||!cl.length||cl.length>30||cl.some(line=>typeof line!=='string'||!line.trim()||line.trim().length>180)) fail('Добавьте от 1 до 30 пунктов чек-листа этапа');
    const norms={};
    const pairs=Object.entries(stage.norms||{});
    if (pairs.length>50) fail('Максимум 50 норм на этап');
    for (const [rawItem,rawFactor] of pairs) {
      const item=Number(rawItem), factor=Number(rawFactor);
      if (!catalog.get(item)?.stocked||!Number.isFinite(factor)||factor<=0||factor>1000) fail('Для норматива выберите складской материал и положительный расход до 1000');
      norms[item]=factor;
    }
    keys.add(k);
    return {k,n,dur,phase,warranty,after,cl:cl.map(line=>line.trim()),norms};
  });
  const lines=input.lines.map(line=>{
    const {stage}=line||{};
    const item=Number(line?.item), factor=Number(line?.factor);
    if (!keys.has(stage)||!catalog.has(item)||!Number.isFinite(factor)||factor<=0||factor>1000) fail('В строке сметы укажите этап, позицию справочника и объём на м² до 1000');
    const price=line.price===null||line.price===''?null:Number(line.price);
    if (price!==null&&(!Number.isFinite(price)||price<0||price>10000000)) fail('Проверьте цену строки сметы');
    return {stage,item,factor,price};
  });
  const id=input.id==null?null:Number(input.id);
  if (id!==null&&(!Number.isSafeInteger(id)||id<1||id>2147483647)) fail('Шаблон не найден',404);
  if ((await x.q('SELECT 1 FROM project_templates WHERE lower(name)=lower($1) AND id IS DISTINCT FROM $2',[name,id])).length) fail('Шаблон с таким названием уже есть',409);
  const values=[name,JSON.stringify(stages),JSON.stringify(lines)];
  const rows=id===null
    ?await x.q('INSERT INTO project_templates(name,stages,lines) VALUES($1,$2,$3) RETURNING id',values)
    :await x.q('UPDATE project_templates SET name=$1,stages=$2,lines=$3 WHERE id=$4 RETURNING id',[...values,id]);
  if (!rows.length) fail('Шаблон не найден',404);
  return rows[0];
}

module.exports = { legacyStage, initializeTemplates, saveTemplate };
