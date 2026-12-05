'use strict';

const WORK={items:[],folded:new Set()};

function vEstimate(){
  const o=O(),closed=WORK.folded;
  const byKey=new Map(o.tasks.map(t=>[t.k,t]));
  const rows=Timeline.hierarchy(o.tasks).filter(({task})=>{
    for(let p=byKey.get(task.parent);p;p=byKey.get(p.parent))if(closed.has(o.id+'/'+p.k))return false;
    return true;
  });
  const controls=canEst()?`<button class="btn" data-a="addLine">${ic('plus',15)}Строка</button><button class="btn pri" data-a="saveVer">Сохранить версию ${esc(o.verLabel)}</button>`:'';
  return `<div class="card"><div class="hd" style="flex-wrap:wrap"><div><h2>${esc(o.addr)}</h2><div class="muted sm">Смета · версия ${esc(o.verLabel)}</div><div class="big" style="font-size:34px">${rub(tot(o))}</div></div><span class="sp"></span>
    <label class="sm muted">Площадь, м² <input class="inp num" type="number" step="0.5" min="5" data-c="area" value="${o.area}" ${canEst()?'':'disabled'}></label>${controls}</div>
    <p class="sm muted">Строки с пометкой «авто» пересчитываются по площади до ручного изменения объёма.</p>
    <div style="overflow:auto"><table class="tbl"><thead><tr><th>Этап / позиция</th><th>Ед.</th><th class="num">Объём</th><th class="num">Цена, ₽</th><th class="num">Сумма</th><th>Исполнитель</th><th>Действия</th></tr></thead><tbody>
    ${rows.map(({task:s,depth})=>{
      const lines=o.est.filter(l=>l.stage===s.k),expanded=!closed.has(o.id+'/'+s.k);
      const subtotal=expanded?lines:o.est.filter(l=>{
        for(let stage=byKey.get(l.stage);stage;stage=byKey.get(stage.parent))if(stage.k===s.k)return true;
        return false;
      });
      return `<tr class="stage"><td colspan="4"><button class="btn sm" style="margin-left:${depth*14}px" data-a="foldEstimate" data-k="${s.k}" aria-expanded="${expanded}">${expanded?'▾':'▸'} ${esc(s.n)}</button> <span class="sm muted">${subtotal.length} поз.</span></td>
        <td class="num">${rub(subtotal.reduce((sum,l)=>sum+l.qty*l.price,0))}</td><td></td><td>${canEst()?`<button class="btn sm" data-a="addLine" data-k="${s.k}" aria-label="Добавить строку в ${esc(s.n)}">+</button>`:''}</td></tr>
      ${expanded?lines.map(l=>`<tr><td style="padding-left:${24+depth*14}px"><span class="tag">${l.type==='material'?'Материал':'Работа'}</span> ${esc(l.name)}</td><td>${esc(l.unit)}</td>
        <td class="num"><input class="inp num" type="number" step="0.01" min="0" data-c="qty" data-l="${l.id}" value="${l.qty}" aria-label="Объём" ${canEst()?'':'disabled'}> ${l.auto?'<span class="tag">авто</span>':''}</td>
        <td class="num"><input class="inp num" type="number" step="0.01" min="0" data-c="price" data-l="${l.id}" value="${l.price}" aria-label="Цена" ${canEst()?'':'disabled'}></td><td class="num b">${rub(l.qty*l.price)}</td>
        <td>${l.type==='material'?'<span class="muted">—</span>':`<select class="sel" aria-label="Исполнитель" data-c="crew" data-l="${l.id}" ${canEst()?'':'disabled'}>${foremen(l.crew).map(f=>`<option ${l.crew===f?'selected':''}>${esc(f)}</option>`).join('')}</select>`}</td>
        <td>${canEst()?`<button class="btn sm" data-a="delLine" data-id="${l.id}" aria-label="Удалить строку">${ic('x',14)}</button>`:''}</td></tr>`).join(''):''}`;
    }).join('')}</tbody></table></div></div>
    <div class="card" style="margin-top:16px"><h2>История версий</h2><table class="tbl"><tbody>
      <tr><td>Версия ${esc(o.verLabel)} <span class="tag">рабочая</span></td><td></td><td class="num">${estimateMoney(tot(o))}</td><td></td></tr>
      ${o.ver.slice().reverse().map(v=>`<tr><td>Версия ${esc(v.v)}</td><td>${v.d===null?'—':fdl(v.d)}</td><td class="num">${estimateMoney(v.total)}</td><td><button class="btn sm" data-a="estimateArchive" data-id="${v.id}">Открыть архив</button></td></tr>`).join('')}
    </tbody></table></div>`;
}

function estimateMoney(n){
  return Number(n).toLocaleString('ru-RU',{style:'currency',currency:'RUB',minimumFractionDigits:0,maximumFractionDigits:2});
}

const estimateQuantity=n=>Number(n).toLocaleString('ru-RU',{maximumFractionDigits:2});
function showEstimateLine(o,stage){
  modal(`<h2>Новая строка сметы</h2>
    <div class="fld"><label for="a_st">Этап</label><select class="sel" id="a_st">${Timeline.hierarchy(o.tasks).map(({task:s,depth})=>`<option value="${s.k}" ${s.k===stage?'selected':''}>${'  '.repeat(depth)}${esc(s.n)}</option>`).join('')}</select></div>
    <div class="fld"><label for="a_item">Позиция справочника</label><select class="sel" id="a_item"><option value="">Ввести вручную</option>
      ${['work','material'].map(type=>`<optgroup label="${type==='work'?'Виды работ':'Материалы'}">${WORK.items.filter(i=>i.type===type).map(i=>`<option value="${i.id}">${esc(i.name)} · ${esc(i.unit)}</option>`).join('')}</optgroup>`).join('')}</select></div>
    <div class="fld"><label for="a_nm">Название</label><input class="inp" id="a_nm" maxlength="160"></div>
    <div class="fld"><label for="a_un">Единица</label><input class="inp" id="a_un" maxlength="25"></div>
    <div class="fld"><label for="a_q">Объём</label><input class="inp" id="a_q" type="number" min="0" step="0.01" value="1"></div>
    <div class="fld"><label for="a_p">Цена, ₽</label><input class="inp" id="a_p" type="number" min="0" step="0.01" value="0"></div>
    <div class="acts">${closeBtn}<button class="btn pri" data-a="addLineGo">Добавить</button></div>`);
}

function fillEstimateItem(){
  const item=WORK.items.find(x=>x.id===+$('#a_item').value);
  $('#a_nm').value=item?.name||'';
  $('#a_un').value=item?.unit||'';
  $('#a_p').value=item?.price??0;
  $('#a_nm').readOnly=$('#a_un').readOnly=!!item;
}

function estimateChanges(before,after){
  const remaining=new Map(after.map(row=>[row.id,row]));
  const indexed=new Map(after.filter(row=>row.lineage).map(row=>[row.lineage,row]));
  const exact=new Map();
  for(const row of before){
    const paired=indexed.get(row.lineage);
    if(paired&&remaining.delete(paired.id))exact.set(row.id,paired);
  }
  const key=l=>JSON.stringify([l.stage,l.item_id,l.name,l.unit]);
  const unmatched=new Map();
  for(const row of remaining.values()){
    const k=key(row);
    if(!unmatched.has(k))unmatched.set(k,[]);
    unmatched.get(k).push(row);
  }
  const changes=[];
  for(const row of before){
    let paired=exact.get(row.id);
    if(!paired){
      const options=unmatched.get(key(row))||[];
      const i=options.findIndex(other=>!row.lineage||!other.lineage);
      if(i>=0){[paired]=options.splice(i,1);remaining.delete(paired.id)}
    }
    const changed=!paired||['stage','name','item_id','unit','qty','price','total'].some(prop=>row[prop]!==paired[prop]);
    if(changed)changes.push({before:row,after:paired,status:paired?'Изменено':'Удалено'});
  }
  for(const row of remaining.values())changes.push({after:row,status:'Добавлено'});
  return changes;
}

function showEstimateArchive(o,response,target,comparing){
  const {before,after}=response;
  const totalDelta=after.total-before.total;
  const delta=n=>(n>0?'+':'')+estimateMoney(n);
  const archiveRows=before.lines.map(l=>`<tr><td>${esc(l.stage_name)}</td><td>${esc(l.name)}</td><td>${estimateQuantity(l.qty)} ${esc(l.unit)}</td><td class="num">${estimateMoney(l.price)}</td><td class="num">${estimateMoney(l.total)}</td></tr>`).join('');
  const table=(head,body)=>`<div style="overflow:auto"><table class="tbl"><thead><tr>${head.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const detail=l=>l?`${estimateQuantity(l.qty)} ${esc(l.unit)} × ${estimateMoney(l.price)}<br><b>${estimateMoney(l.total)}</b>`:'—';
  let content;
  if(comparing){
    const changes=before.detailed&&after.detailed?estimateChanges(before.lines,after.lines):null;
    content=`<p>Версия ${esc(before.version)} · ${estimateMoney(before.total)}<br>Версия ${esc(after.version)} · ${estimateMoney(after.total)}<br><b>Разница ${delta(totalDelta)}</b></p>`;
    if(!changes)content+='<p class="muted">В одной из ранних версий сохранился только итог. Доступно сравнение итогов.</p>';
    else if(!changes.length)content+='<p class="muted">Строки совпадают.</p>';
    else{
      content+=table(['Изменение','Этап и позиция','Было','Стало','Разница'],changes.map(d=>{
        const l=d.after||d.before;
        return `<tr><td>${d.status}</td><td>${esc(l.stage_name)}<br>${esc(l.name)}</td><td>${detail(d.before)}</td><td>${detail(d.after)}</td><td class="num">${delta(Number(d.after?.total||0)-Number(d.before?.total||0))}</td></tr>`;
      }).join(''));
      if(before.lines.some(l=>!l.lineage)||after.lines.some(l=>!l.lineage))content+='<p class="sm muted">Строки ранних архивов сопоставлены по этапу и номенклатуре.</p>';
    }
  }else{
    content=`<p class="muted">${esc(before.date||'')} · Итого ${estimateMoney(before.total)}</p>`;
    content+=before.detailed?(archiveRows?table(['Этап','Работа / материал','Объём','Цена','Сумма'],archiveRows):'<p>Версия без строк.</p>')
      :'<p class="muted">Для этой ранней версии сохранился итог сметы.</p>';
  }
  modal(`<h2>${comparing?'Сравнение версий':'Архив сметы · версия '+esc(before.version)}</h2>${content}
    <div class="hd" style="gap:8px;flex-wrap:wrap;margin-top:12px"><label for="compare-to">Сравнить с версией</label>
    <select class="sel" id="compare-to"><option value="current">Рабочая ${esc(o.verLabel)}</option>${o.ver.filter(v=>v.id!==before.id).map(v=>`<option value="${v.id}" ${String(v.id)===target?'selected':''}>${esc(v.v)}</option>`).join('')}</select>
    <button class="btn pri" data-a="estimateCompare" data-id="${before.id}">Сравнить</button>${comparing?`<button class="btn" data-a="estimateArchive" data-id="${before.id}">Архивные строки</button>`:''}</div><div class="acts">${closeBtn}</div>`);
}

function showNewTask(o,initialParent){
  const parent=initialParent?TK(o,initialParent):null;
  const rows=Timeline.hierarchy(o.tasks);
  modal(`<h2>${parent?'Новая подзадача':'Новый этап'}</h2><form id="work-task" onsubmit="return false">
    <div class="fld"><label for="t_name">Название</label><input class="inp" id="t_name" name="name" maxlength="120"></div>
    <div class="fld"><label for="t_parent">Родительский этап</label><select class="sel" id="t_parent" name="parent"><option value="">Верхний уровень</option>
      ${rows.filter(({task})=>task.status!=='done').map(({task:t,depth})=>`<option value="${t.k}" ${t.k===parent?.k?'selected':''}>${'  '.repeat(depth)}${esc(t.n)}</option>`).join('')}</select></div>
    <div class="hd" style="flex-wrap:wrap"><div class="fld"><label for="t_dur">Срок, дней</label><input class="inp" id="t_dur" name="duration" type="number" min="1" max="90" value="2"></div>
    <div class="fld"><label for="t_phase">Фаза</label><select class="sel" id="t_phase" name="phase"><option value="rough">Черновая</option><option value="finish" ${parent?.phase==='finish'?'selected':''}>Чистовая</option></select></div>
    <div class="fld"><label for="t_warranty">Гарантия, лет</label><input class="inp" id="t_warranty" name="warranty" type="number" min="1" max="25" value="${parent?.warranty??2}"></div></div>
    <div class="fld"><label for="t_sub">Субподрядчик</label><input class="inp" id="t_sub" name="subcontractor" maxlength="120"></div>
    <fieldset class="fld"><legend>Дополнительные предшественники</legend><div style="max-height:135px;overflow:auto">${rows.map(({task:t})=>`<label class="hd"><input type="checkbox" name="after" value="${t.k}" ${t.k===parent?.k?'disabled':''}> ${esc(t.n)}</label>`).join('')}</div></fieldset>
    <div class="fld"><label for="t_check">Чек-лист, по одному пункту на строку</label><textarea class="inp" id="t_check" name="checklist" rows="3"></textarea></div>
    </form><div class="acts">${closeBtn}<button class="btn pri" data-a="workSaveTask">Добавить в график</button></div>`);
}

function showTaskOptions(o,t){
  if(!t)return;
  const editable=isStaff()&&!o.handed;
  const canAdd=t.status!=='done';
  modal(`<h2>${esc(t.n)}</h2>${taskFieldButtons(o,t)}
    ${editable?`<div class="fld"><label for="task-subcontractor">Субподрядчик</label><input class="inp" id="task-subcontractor" maxlength="120" value="${esc(t.subcontractor||'')}"></div>`:''}
    <div class="acts">${closeBtn}${editable&&canAdd?`<button class="btn" data-a="workAddTask" data-k="${t.k}">Добавить подзадачу</button>`:''}
    ${editable?`<button class="btn pri" data-a="workSaveSub" data-k="${t.k}">Сохранить</button>`:''}</div>`);
}

const GW=30,GL=270,GROW=64;

function vGantt(){
  const o=O(),m=sched(o);
  const rows=Timeline.hierarchy(o.tasks),tasks=rows.map(({task})=>task);
  const editable=isStaff()&&!o.handed;
  const min=Math.min(...tasks.map(t=>m[t.k].s),0)-1,max=Math.max(m._end,0)+2,days=max-min;
  const width=days*GW,x=d=>(d-min)*GW;
  const step=Math.max(1,Math.ceil(days/700));
  const idx=Object.fromEntries(tasks.map((t,i)=>[t.k,i]));
  const arrows=tasks.flatMap(t=>t.after.map(k=>{
    const a=m[k],b=m[t.k],x1=x(a.e),y1=idx[k]*GROW+GROW/2,x2=x(b.s),y2=idx[t.k]*GROW+GROW/2;
    return `<path d="M${x1} ${y1} H${x1+8} V${y2} H${x2-1}" fill="none" stroke="var(--mute)" stroke-width="1.4" marker-end="url(#ar)"/>`;
  })).join('');
  return `<div class="hd sm" style="margin-bottom:12px;flex-wrap:wrap"><div class="legend"><span style="--c:var(--done)"><i></i>Сдан</span><span style="--c:var(--finish)"><i></i>В работе</span><span style="--c:var(--measure)"><i></i>Ожидает</span><span style="--c:var(--alarm)"><i></i>Критический путь</span></div><span class="sp"></span>
    <span class="muted">Плановая сдача: <b style="color:${m._end>o.due?'var(--alarm)':'var(--ink)'}">${fd(m._end)}</b> · по договору ${fd(o.due)}</span>
    ${editable?`<button class="btn pri" data-a="workAddTask">${ic('plus',15)}Добавить этап</button>`:''}</div>
    <div class="gscroll"><div class="ginner" style="width:${GL+width}px">
      <div class="ghead"><div class="glab">Этап · ответственный</div><div class="gdays" style="width:${width}px">
        ${Array.from({length:Math.ceil(days/step)},(_,i)=>{
          const day=min+i*step,dt=ad(day),we=dt.getDay()%6===0;
          return `<div class="${we?'we':''} ${day===0?'td':''}" style="width:${Math.min(step,days-i*step)*GW}px">${step===1?dt.getDate():fd(day)}</div>`;
        }).join('')}</div></div>
      <div style="position:relative">${rows.map(({task:t,depth})=>{
        const r=m[t.k], movable=editable&&t.status!=='done';
        const blocked=t.status==='wait'&&!canStart(o,t);
        const progress=t.status==='work'?Math.round(clFrac(t)*100):0;
        const span=r.e-r.s;
        const flags=t.status==='done'?'Сдан':t.status==='work'?'В работе':blocked?'Заблок.':'Ожидает';
        return `<div class="grow" data-task="${t.k}"><div class="glab"><div style="flex:1;min-width:0;margin-left:${depth*10}px">
          <div class="b" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(t.n)}">${depth?'↳ ':''}${esc(t.n)}</div>
          <select class="sel" style="min-height:22px;padding:0 4px;font-size:12px;max-width:100%" data-c="owner" data-k="${t.k}" aria-label="Ответственный за ${esc(t.n)}" ${editable?'':'disabled'}>${foremen(t.owner).map(f=>`<option ${t.owner===f?'selected':''}>${esc(f)}</option>`).join('')}</select>
          ${t.subcontractor?`<div class="sm muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(t.subcontractor)}">${esc(t.subcontractor)}</div>`:''}</div>
          <div style="display:flex;flex-direction:column;gap:3px">
            <div class="hd" style="gap:3px"><button class="btn sm" data-a="cycle" data-k="${t.k}" ${movable?'':'disabled'} title="Сменить статус">${flags}</button>
              ${editable||canUseField()?`<button class="btn sm" data-a="workTaskOptions" data-k="${t.k}" aria-label="Открыть этап ${esc(t.n)}">⋯</button>`:''}</div>
            ${movable?`<div class="hd" style="gap:3px"><button class="btn sm" data-a="delay" data-k="${t.k}" data-n="-1" aria-label="Раньше на день">−1д</button><button class="btn sm" data-a="delay" data-k="${t.k}" data-n="1" aria-label="Позже на день">+1д</button></div>`:''}
          </div></div>
          <div class="gcell" style="width:${width}px;background:repeating-linear-gradient(90deg,transparent 0 ${GW-1}px,var(--line) ${GW-1}px ${GW}px)">
            <div class="gbar ${t.status} ${r.crit&&t.status!=='done'?'crit':''} ${movable?'gmove':''}" style="left:${x(r.s)}px;width:${span*GW}px"
              ${movable?`data-move="${t.k}"`:''} title="${esc(t.n)} · ${fd(r.s)}–${fd(r.e)}">
              ${progress?`<span style="position:absolute;inset:0;width:${progress}%;background:rgba(255,255,255,.28)"></span>`:''}
              <span style="position:relative">${span} дн.${t.delay?` · +${t.delay}`:''}</span>
              ${movable?`<span class="h" style="left:${t.dur*GW-8}px;right:auto" data-h="${t.k}" title="Изменить длительность"></span>`:''}
            </div></div></div>`;
      }).join('')}
      <svg class="garrows" style="left:${GL}px" width="${width}" height="${tasks.length*GROW}"><defs><marker id="ar" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z" fill="var(--mute)"/></marker></defs>${arrows}</svg>
      <div class="gtoday" style="left:${GL+x(0)+GW/2}px" title="Сегодня"></div></div></div></div>
    <p class="muted sm">${editable?'Перетащите полосу для сдвига, а её ручку — для изменения длительности. ':''}Зависимые этапы пересчитываются автоматически.</p>`;
}

async function projectWorkAction(a,d,o){
  switch(a){
    case'foldEstimate':{
      const k=o.id+'/'+d.k;
      if(WORK.folded.has(k))WORK.folded.delete(k);else WORK.folded.add(k);
      break;
    }
    case'addLine':{
      const {r,j}=await api('/api/estimate/catalog');
      if(!r.ok){toast(j?.error||'Справочник недоступен',1);return}
      WORK.items=j;showEstimateLine(o,d.k);break;
    }
    case'addLineGo':{
      const stage=$('#a_st').value,item=$('#a_item').value,name=$('#a_nm').value,unit=$('#a_un').value,
        qty=$('#a_q').value,price=$('#a_p').value;
      if(await op('estimate.line.add',{property:o.id,stage,item,name,unit,qty,price}))modal('');
      break;
    }
    case'estimateArchive':case'estimateCompare':{
      const comparing=a==='estimateCompare',target=comparing?$('#compare-to').value:'current';
      const params=new URLSearchParams({from:d.id,to:target});
      const {r,j}=await api('/api/properties/'+o.id+'/estimate-versions?'+params);
      if(!r.ok){toast(j?.error||'Версия сметы недоступна',1);return}
      showEstimateArchive(o,j,target,comparing);
      break;
    }
    case'workAddTask':showNewTask(o,d.k);break;
    case'workTaskOptions':showTaskOptions(o,TK(o,d.k));break;
    case'workSaveSub':if(await op('task.setSubcontractor',{property:o.id,k:d.k,name:$('#task-subcontractor').value}))modal('');break;
    case'workSaveTask':{
      const fields=new FormData($('#work-task'));
      const args=Object.fromEntries(fields);
      args.after=fields.getAll('after');
      args.checklist=args.checklist.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      if(await op('task.create',{...args,property:o.id})){modal('');toast('Добавлено в график')}
      break;
    }
  }
}
