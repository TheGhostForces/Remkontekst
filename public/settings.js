'use strict';

const CFG={data:null,tab:'materials',draft:null,dirty:false};

async function loadSettingsScreen(){
  const {r,j}=await api('/api/settings');
  if(!r.ok){toast(j?.error||'Не удалось загрузить справочники',1);return false}
  CFG.data=j;
  if(!CFG.draft)CFG.draft=structuredClone(j.templates[0]);
  return true;
}

function vSettings(){
  const labels={materials:'Материалы',work:'Виды работ',suppliers:'Поставщики',employees:'Сотрудники',templates:'Шаблоны'};
  const tabs=Object.entries(labels).map(([key,title])=>`<button class="btn ${CFG.tab===key?'pri':''}" data-a="cfgTab" data-tab="${key}">${title}</button>`).join('');
  let body='<p class="muted">Загружаем справочники…</p>';
  if(CFG.data){
    body=CFG.tab==='templates'?vTemplateSettings():catalogTable(CFG.tab,labels[CFG.tab]);
  }
  return `<div class="hd" aria-label="Справочники" style="gap:8px;flex-wrap:wrap;margin-bottom:16px">${tabs}</div>${body}`;
}

function catalogTable(tab,title){
  const definitions={
    materials:{rows:CFG.data.items.filter(i=>i.type==='material'),head:['Материал','Артикул и поставщик','Цена в смете','Закупочная цена','Минимум'],add:'Добавить материал'},
    work:{rows:CFG.data.items.filter(i=>i.type==='work'),head:['Вид работ','Единица','Цена в смете'],add:'Добавить вид работ'},
    suppliers:{rows:CFG.data.suppliers,head:['Поставщик','Контакт','Телефон','Почта'],add:'Добавить поставщика'},
    employees:{rows:CFG.data.employees,head:['Сотрудник','Логин','Роль','Ставка в час','Доступ'],add:'Добавить сотрудника'},
  };
  const {rows,head,add}=definitions[tab];
  const supplier=id=>CFG.data.suppliers.find(s=>s.id===id)?.name;
  const cells=i=>({
    materials:()=>[`<div class="hd">${i.photo?`<img src="/api/catalog/photos/${i.id}" alt="" loading="lazy" style="width:40px;height:40px;border-radius:6px;object-fit:cover">`:''}<div><b>${esc(i.name)}</b><div class="sm muted">${esc(i.unit)}</div></div></div>`,i.stocked?`${esc(i.sku)}<div class="sm muted">${esc(supplier(i.supplier)||'—')}</div>`:'<span class="muted">Вне складского учёта</span>',rub(i.sale),i.stocked?rub(i.cost):'—',i.stocked?esc(i.minimum):'—'],
    work:()=>[esc(i.name),esc(i.unit),rub(i.sale)],
    suppliers:()=>[esc(i.name),esc(i.contact||'—'),esc(i.phone||'—'),esc(i.email||'—')],
    employees:()=>[esc(i.name),esc(i.login||'—'),esc(ROLE_RU[i.role]),rub(i.rate),i.active?'Активен':'Заблокирован'],
  })[tab]();
  return `<div class="card"><div class="hd" style="flex-wrap:wrap"><h2>${title}</h2><span class="sp"></span><button class="btn pri" data-a="cfgRecord" data-tab="${tab}">${add}</button></div>
    ${rows.length?`<div style="overflow:auto"><table class="tbl"><thead><tr>${head.map(h=>`<th scope="col">${h}</th>`).join('')}<th scope="col">Действия</th></tr></thead>
    <tbody>${rows.map(i=>`<tr>${cells(i).map(cell=>`<td>${cell}</td>`).join('')}<td><button class="btn sm" data-a="cfgRecord" data-tab="${tab}" data-id="${i.id}">Изменить</button></td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Справочник пока пуст</div>'}</div>`;
}

function cfgField(name,label,value='',attrs=''){
  return `<div class="fld"><label for="cfg-${name}">${label}</label><input id="cfg-${name}" class="inp" name="${name}" value="${esc(value??'')}" ${attrs}></div>`;
}

function cfgSelect(name,label,options,selected,empty){
  return `<div class="fld"><label for="cfg-${name}">${label}</label><select class="sel" id="cfg-${name}" name="${name}">
    ${empty?`<option value="">${empty}</option>`:''}${options.map(([id,text])=>`<option value="${esc(id)}" ${String(id)===String(selected)?'selected':''}>${esc(text)}</option>`).join('')}</select></div>`;
}

function cfgModal(title,content,action,data='',button='Сохранить'){
  modal(`<h2>${title}</h2><form id="cfg-form" onsubmit="return false">${content}</form><div class="acts">${closeBtn}<button type="button" class="btn pri" data-a="${action}" ${data}>${button}</button></div>`);
}

function cfgRecord(tab,id){
  const records=['materials','work'].includes(tab)?CFG.data.items:CFG.data[tab];
  const item=records.find(i=>i.id===id)||{};
  const identity=`<input type="hidden" name="id" value="${item.id||''}">`;
  if(tab==='suppliers'){
    cfgModal('Поставщик',identity+cfgField('name','Название',item.name)+cfgField('contact','Контактное лицо',item.contact)+cfgField('phone','Телефон',item.phone,'type="tel"')+cfgField('email','Электронная почта',item.email,'type="email"'),'cfgSaveRecord','data-tab="suppliers"');
    return;
  }
  if(tab==='employees'){
    const roles=Object.entries(ROLE_RU).filter(([role])=>role!=='client');
    cfgModal('Сотрудник',identity+cfgField('name','Имя',item.name)+cfgField('login','Логин',item.login,item.id?'readonly':'autocomplete="off"')
      +(item.id?`<div class="fld"><span>Роль</span><strong>${esc(ROLE_RU[item.role])}</strong></div>`:cfgSelect('role','Роль',roles,'','Выберите роль'))
      +cfgField('phone','Телефон',item.phone,'type="tel"')+cfgField('rate','Почасовая ставка, ₽',item.rate??0,'type="number" step="0.01" min="0"')
      +cfgField('password',item.id?'Новый пароль (если меняется)':'Пароль от 12 символов','','type="password" autocomplete="new-password"')
      +`<label class="hd"><input type="checkbox" name="active" ${item.active===false?'':'checked'} ${item.id===ME.id?'disabled':''}> Доступ активен</label>`,'cfgSaveRecord','data-tab="employees"');
    return;
  }
  const material=tab==='materials';
  const details=material?`${item.id&&!item.stocked?'<label class="hd"><input type="checkbox" name="stocked"> Вести складской учёт</label>':''}
    ${cfgField('sku','Артикул',item.sku)}${cfgField('barcode','Штрихкод',item.barcode)}${cfgSelect('supplier','Поставщик',CFG.data.suppliers.map(i=>[i.id,i.name]),item.supplier,'Выберите поставщика')}
    ${cfgField('cost','Закупочная цена, ₽',item.cost??0,'type="number" step="0.01" min="0"')}
    ${cfgField('minimum','Минимальный остаток',item.minimum??0,'type="number" step="0.01" min="0"')}
    <div class="fld"><label for="cfg-photo">Фото материала</label><input id="cfg-photo" class="inp" type="file" name="photo" accept="image/jpeg,image/png,image/webp"></div>`:'';
  cfgModal(material?'Материал':'Вид работ',identity+cfgField('name','Название',item.name)
    +cfgField('unit','Единица измерения',item.unit,item.id?'readonly':'')
    +cfgField('sale','Цена в смете, ₽',item.sale??0,'type="number" step="0.01" min="0"')+details,'cfgSaveRecord',`data-tab="${tab}"`);
}

function vTemplateSettings(){
  const t=CFG.draft;
  const choices=CFG.data.templates.map(p=>[p.id,p.name]);
  const itemById=id=>CFG.data.items.find(i=>i.id===Number(id));
  const stageByKey=k=>t.stages.find(s=>s.k===k)?.n||k;
  const norms=t.stages.flatMap(s=>Object.entries(s.norms).map(([id,factor])=>({stage:s.k,id,factor})));
  return `<div class="card"><div class="hd" style="flex-wrap:wrap"><label for="cfg-template">Шаблон</label><select class="sel" id="cfg-template" data-c="cfgTemplate">
    ${choices.map(([id,name])=>`<option value="${id}" ${id===t.id?'selected':''}>${esc(name)}</option>`).join('')}
    ${t.id===null?`<option value="" selected>${esc(t.name)}</option>`:''}</select><button class="btn" data-a="cfgCopyTemplate">Создать копию</button>
    <span class="sp"></span><button class="btn pri" data-a="cfgSaveTemplate" ${CFG.dirty?'':'disabled'}>Сохранить шаблон</button></div>
    <div style="margin-top:12px">${cfgField('templateName','Название шаблона',t.name,'data-c="cfgTemplateName" maxlength="100"')}</div>
    <p class="sm muted">Шаблон применяется при создании объекта. Расход материалов для закупок и списаний задаётся отдельно от объёмов сметы.</p></div>
    <div class="card" style="margin-top:16px"><div class="hd"><h2>Этапы и чек-листы</h2><span class="sp"></span><button class="btn" data-a="cfgStage">Добавить этап</button></div>
    <div style="overflow:auto"><table class="tbl"><thead><tr><th>Этап</th><th>Срок</th><th>Предшественники</th><th>Чек-лист</th><th>Действия</th></tr></thead>
    <tbody>${t.stages.map((s,i)=>`<tr><td>${esc(s.n)}</td><td>${s.dur} дн.</td><td>${s.after.map(k=>esc(stageByKey(k))).join(', ')||'—'}</td><td>${s.cl.length} п.</td><td>
      <button class="btn sm" data-a="cfgStage" data-i="${i}">Изменить</button>
      <button class="btn sm" data-a="cfgMoveStage" data-i="${i}" data-step="-1" aria-label="Поднять этап" ${i?'':'disabled'}>↑</button>
      <button class="btn sm" data-a="cfgMoveStage" data-i="${i}" data-step="1" aria-label="Опустить этап" ${i<t.stages.length-1?'':'disabled'}>↓</button>
      <button class="btn sm" data-a="cfgRemoveStage" data-i="${i}">Удалить</button></td></tr>`).join('')}</tbody></table></div></div>
    <div class="card" style="margin-top:16px"><div class="hd"><h2>Нормативы расхода</h2><span class="sp"></span><button class="btn" data-a="cfgNorm">Добавить норматив</button></div>
    ${norms.length?`<div style="overflow:auto"><table class="tbl"><thead><tr><th>Этап</th><th>Материал</th><th>Расход на м²</th><th>Действия</th></tr></thead>
      <tbody>${norms.map(n=>`<tr><td>${esc(stageByKey(n.stage))}</td><td>${esc(itemById(n.id)?.name||'—')}</td><td>${esc(n.factor)} ${esc(itemById(n.id)?.unit||'')}</td><td>
        <button class="btn sm" data-a="cfgNorm" data-stage="${esc(n.stage)}" data-id="${n.id}">Изменить</button>
        <button class="btn sm" data-a="cfgRemoveNorm" data-stage="${esc(n.stage)}" data-id="${n.id}">Удалить</button></td></tr>`).join('')}</tbody></table></div>`:'<div class="empty">Нормативов пока нет</div>'}</div>
    <div class="card" style="margin-top:16px"><div class="hd"><h2>Шаблон сметы</h2><span class="sp"></span><button class="btn" data-a="cfgLine">Добавить строку</button></div>
      <div style="overflow:auto"><table class="tbl"><thead><tr><th>Этап</th><th>Позиция</th><th>Объём на м²</th><th>Цена</th><th>Действия</th></tr></thead>
      <tbody>${t.lines.map((l,i)=>`<tr><td>${esc(stageByKey(l.stage))}</td><td>${esc(itemById(l.item)?.name||'—')}</td><td>${esc(l.factor)} ${esc(itemById(l.item)?.unit||'')}</td>
      <td>${l.price===null?'Из справочника':rub(l.price)}</td><td><button class="btn sm" data-a="cfgLine" data-i="${i}">Изменить</button> <button class="btn sm" data-a="cfgRemoveLine" data-i="${i}">Удалить</button></td></tr>`).join('')}</tbody></table></div></div>`;
}

function cfgStage(index){
  const stages=CFG.draft.stages, stage=stages[index]||{after:[],cl:[]};
  const parents=stages.slice(0,index??stages.length).map(s=>`<label class="hd"><input type="checkbox" name="after" value="${esc(s.k)}" ${stage.after.includes(s.k)?'checked':''}> ${esc(s.n)}</label>`).join('');
  cfgModal('Этап шаблона',cfgField('n','Название',stage.n)+cfgField('dur','Длительность, дней',stage.dur??3,'type="number" min="1" max="90"')
    +cfgSelect('phase','Фаза',[['rough','Черновая'],['finish','Чистовая']],stage.phase??'rough')
    +cfgField('warranty','Срок гарантии, лет',stage.warranty??2,'type="number" min="1" max="25"')
    +(parents?`<fieldset class="fld"><legend>Предшественники</legend>${parents}</fieldset>`:'')
    +`<div class="fld"><label for="cfg-checklist">Чек-лист, по одному пункту на строку</label><textarea class="inp" id="cfg-checklist" name="cl" rows="5">${esc(stage.cl.join('\n'))}</textarea></div>`,
    'cfgKeepStage',index==null?'':`data-i="${index}"`,'Применить к шаблону');
}

function cfgTemplateLine(index,normStage,normItem){
  const t=CFG.draft, norm=index===undefined;
  const line=norm?{stage:normStage,item:normItem,factor:t.stages.find(s=>s.k===normStage)?.norms[normItem]}:(t.lines[index]||{});
  const options=CFG.data.items.filter(item=>!norm||item.stocked).map(i=>[i.id,`${i.name} · ${i.unit}`]);
  cfgModal(norm?'Норматив расхода':'Строка шаблона сметы',
    cfgSelect('stage','Этап',t.stages.map(s=>[s.k,s.n]),line.stage,'Выберите этап')
    +cfgSelect('item',norm?'Материал':'Позиция',options,line.item,'Выберите позицию')
    +cfgField('factor',norm?'Расход на м²':'Объём на м²',line.factor??1,'type="number" step="0.001" min="0.001"')
    +(norm?'':cfgField('price','Цена, ₽ (пусто — из справочника)',line.price,'type="number" step="0.01" min="0"')),
    norm?'cfgKeepNorm':'cfgKeepLine',norm?`data-stage="${esc(normStage||'')}" data-id="${normItem||''}"`:`data-i="${index}"`,'Применить к шаблону');
}

async function settingsAction(action,d){
  if(ROLE!=='director'||!CFG.data)return;
  const form=$('#cfg-form');
  const data=()=>Object.fromEntries(new FormData(form));
  const index=d.i===undefined?null:Number(d.i);
  const t=CFG.draft;
  const update=()=>{CFG.dirty=true;modal('')};
  switch(action){
    case'cfgTab':CFG.tab=d.tab;break;
    case'cfgRecord':cfgRecord(d.tab,Number(d.id));break;
    case'cfgSaveRecord':{
      const payload=data();
      const photo=form.elements.photo?.files[0];
      delete payload.photo;
      const section=d.tab;
      if(section==='employees')payload.active=form.elements.active.checked;
      if(section==='materials'||section==='work'){
        payload.type=section==='materials'?'material':'work';
        payload.stocked=form.elements.stocked?.checked||false;
      }
      const kind=section==='employees'?'employee':section==='suppliers'?'supplier':'item';
      const result=await op(`settings.${kind}.save`,payload);
      if(!result)return;
      if(photo){
        form.elements.id.value=result.id;
        try{
          const body=await shrink(photo);
          const {r,j}=await api('/api/catalog/photos/'+result.id,{
            method:'POST',body,headers:{'Content-Type':body.type||'application/octet-stream'},
          });
          if(!r.ok)throw new Error(j?.error||'Не удалось загрузить фото');
        }catch(error){toast(error.message,1);await loadSettingsScreen();return}
      }
      await loadSettingsScreen();
      modal('');toast('Запись сохранена');break;
    }
    case'cfgCopyTemplate':
      CFG.draft={...structuredClone(t),id:null,name:(t.name.slice(0,93)+' — копия').slice(0,100)};
      CFG.dirty=true;break;
    case'cfgSaveTemplate':{
      const result=await op('settings.template.save',t);
      if(!result)return;
      CFG.dirty=false;
      await loadSettingsScreen();
      CFG.draft=structuredClone(CFG.data.templates.find(x=>x.id===result.id));
      toast('Шаблон сохранён');break;
    }
    case'cfgStage':cfgStage(index===null?undefined:index);break;
    case'cfgKeepStage':{
      const a=data();
      const cl=a.cl.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
      const n=a.n.trim(),dur=Number(a.dur),warranty=Number(a.warranty);
      if(!n||!cl.length||!Number.isInteger(dur)||dur<1||dur>90||!Number.isInteger(warranty)||warranty<1||warranty>25){
        toast('Укажите название, срок этапа, гарантию и пункты чек-листа',1);return;
      }
      let next=t.stages.length+1;
      while(t.stages.some(s=>s.k==='stage_'+next))next++;
      const existing=t.stages[index];
      const saved={k:existing?.k||'stage_'+next,n,dur,phase:a.phase,warranty,
        after:new FormData(form).getAll('after'),cl,norms:existing?.norms||{}};
      if(existing)t.stages[index]=saved;else t.stages.push(saved);
      update();break;
    }
    case'cfgMoveStage':{
      const stages=t.stages.slice();
      const target=index+Number(d.step);
      if(!stages[target]||!stages[index])return;
      [stages[target],stages[index]]=[stages[index],stages[target]];
      if(stages.some((s,i)=>s.after.some(k=>!stages.slice(0,i).some(p=>p.k===k)))){
        toast('Предшественники должны оставаться выше зависимого этапа',1);return;
      }
      t.stages=stages;update();break;
    }
    case'cfgRemoveStage':{
      if(t.stages.length===1){toast('Оставьте хотя бы один этап',1);return}
      if(!confirm('Убрать этап, его строки сметы и связи из шаблона?'))return;
      const [removed]=t.stages.splice(index,1);
      t.lines=t.lines.filter(line=>line.stage!==removed.k);
      t.stages.forEach(s=>s.after=s.after.filter(k=>k!==removed.k));
      update();break;
    }
    case'cfgLine':cfgTemplateLine(index??-1);break;
    case'cfgNorm':cfgTemplateLine(undefined,d.stage,d.id);break;
    case'cfgKeepLine':case'cfgKeepNorm':{
      const a=data();
      const item=Number(a.item),factor=Number(a.factor),stage=t.stages.find(s=>s.k===a.stage);
      if(!item||!stage||!Number.isFinite(factor)||factor<=0||factor>1000){toast('Выберите этап, позицию и положительный расход или объём до 1000',1);return}
      if(action==='cfgKeepNorm'){
        const previous=t.stages.find(s=>s.k===d.stage);
        if(previous&&d.id)delete previous.norms[d.id];
        stage.norms[item]=factor;
      }else{
        const line={stage:stage.k,item,factor,price:a.price===''?null:Number(a.price)};
        if(index<0)t.lines.push(line);else t.lines[index]=line;
      }
      update();break;
    }
    case'cfgRemoveNorm':delete t.stages.find(s=>s.k===d.stage).norms[d.id];update();break;
    case'cfgRemoveLine':t.lines.splice(index,1);update();break;
  }
}

function settingsChange(input){
  if(input.dataset.c==='cfgTemplateName'){
    CFG.draft.name=input.value;
    CFG.dirty=true;
  }else if(input.dataset.c==='cfgTemplate'){
    if(CFG.dirty&&!confirm('Переключить шаблон и отменить несохранённые изменения?'))return;
    const template=CFG.data.templates.find(t=>t.id===Number(input.value));
    if(template){CFG.draft=structuredClone(template);CFG.dirty=false}
  }
}
