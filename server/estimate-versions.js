'use strict';

async function loadEstimateCatalog(q){
  return q('SELECT id,name,unit,item_type type,coalesce(sale_price,0) price FROM items WHERE catalogued ORDER BY item_type,name,id');
}

async function loadVersions(q,property,from,to){
  const wanted=[from,to].filter(id=>id!==null);
  const versions=await q(`SELECT e.id,e.version_no version,e.status,e.created_on::text date,e.total_amount total,e.has_lines_snapshot,
    coalesce(jsonb_agg(jsonb_build_object(
      'id',l.id,'lineage',l.lineage,'stage',l.stage_key,'stage_name',coalesce(l.stage_label,t.name,l.stage_key),
      'name',l.title,'item_id',l.item_id,'unit',i.unit,'type',i.item_type,
      'qty',l.quantity,'price',l.unit_price,'total',l.line_total
    ) ORDER BY l.id) FILTER (WHERE l.id IS NOT NULL),'[]'::jsonb) lines
    FROM estimates e LEFT JOIN estimate_lines l ON l.estimate_id=e.id LEFT JOIN items i ON i.id=l.item_id
    LEFT JOIN tasks t ON t.property_id=e.property_id AND t.stage_key=l.stage_key
    WHERE e.property_id=$1 AND (e.id=ANY($2) OR ($3 AND e.status='active'))
    GROUP BY e.id ORDER BY e.id`,[property,wanted,to===null]);
  const before=versions.find(v=>v.id===from);
  const after=to===null?versions.find(v=>v.status==='active'):versions.find(v=>v.id===to);
  if(!before||!after)return null;
  const withLines=v=>({
    id:v.id,version:v.version,status:v.status,date:v.date,total:+v.total,
    detailed:v.status==='active'||v.has_lines_snapshot||v.lines.length>0,lines:v.lines,
  });
  return {before:withLines(before),after:withLines(after)};
}

module.exports = {loadEstimateCatalog,loadVersions};
