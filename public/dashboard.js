'use strict';

const dashboardFilterDefaults={q:'',fmgr:'',fst:'',fdistrict:'',ftype:'',bmin:'',bmax:''};

function dashboardBudget(o){return o.budget??Math.round(tot(o)*100)/100}
function dashboardObjects(){
  const q=S.q.trim().toLocaleLowerCase('ru-RU');
  const min=S.bmin===''?-Infinity:Number(S.bmin),max=S.bmax===''?Infinity:Number(S.bmax);
  return DB.objs.filter(o=>{
    const budget=dashboardBudget(o);
    return (!q||[o.addr,o.client,o.contract].some(value=>String(value??'').toLocaleLowerCase('ru-RU').includes(q)))
      &&(!S.fmgr||S.fmgr===o.mgr)&&(!S.fst||S.fst===stat(o))
      &&(!S.fdistrict||S.fdistrict===filterKey(o.district))&&(!S.ftype||S.ftype===filterKey(o.type))
      &&budget>=min&&budget<=max;
  });
}

function filterKey(value){return value?'v:'+value.toLocaleLowerCase('ru-RU'):'missing'}

function hasMapPoint(o){return o.locationSource==='manual'&&Number.isFinite(o.lat)&&Number.isFinite(o.lng)}

function facetOptions(key,empty){
  const values=new Map();
  for(const o of DB.objs)values.set(filterKey(o[key]),o[key]||empty);
  return [...values].sort((a,b)=>a[1].localeCompare(b[1],'ru'));
}

function vDash(){
  const visible=dashboardObjects(),ids=new Set(visible.map(o=>o.id));
  const points=visible.filter(hasMapPoint);
  const filtered=visible.length!==DB.objs.length;
  const openable=NAVROLE[ROLE].includes('passport');
  const od=visible.reduce((sum,o)=>sum+overdue(o).length,0);
  const rev=visible.reduce((sum,o)=>sum+paidSum(o),0);
  const debt=visible.reduce((sum,o)=>sum+debtOf(o),0);
  const bought=DB.po.reduce((sum,p)=>sum+((p.property===null?!filtered:ids.has(p.property))
    &&['Отправлен','Доставлен'].includes(p.status)?p.sum:0),0);
  const opts=(name,label,choices)=>`<div class="dash-field"><label for="dash-${name}">${label}</label><select class="sel" id="dash-${name}" name="${name}">
    <option value="">Все</option>${choices.map(([value,caption])=>`<option value="${esc(value)}" ${S[name]===value?'selected':''}>${esc(caption)}</option>`).join('')}</select></div>`;
  const mgr=[...new Set(DB.objs.map(o=>o.mgr).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ru'));
  const funnel=`<div class="funnel">${FUN.map(f=>{
    const group=visible.filter(o=>o.funnel===f);
    return `<section class="col" data-drop="${f}"><h3>${f}<span class="muted">${group.length}</span></h3>${group.map(o=>
      `<div class="kc" ${isStaff()?`draggable="true" data-drag="${o.id}"`:''}><b>${esc(short(o))}</b><span class="muted sm">${esc(o.client)}</span>${ribbon(o)}
      <div class="hd">${chip(o)}${openable?`<span class="sp"></span><button class="btn sm" data-a="openObj" data-id="${o.id}">Открыть</button>`:''}</div></div>`).join('')||'<div class="empty sm">Нет объектов</div>'}</section>`;
  }).join('')}</div>`;
  const addressList=visible.map(o=>{
    const mapped=hasMapPoint(o);
    return `<article class="li dash-address"><div class="hd"><b>${esc(short(o))}</b>${chip(o)}</div>
      <span class="muted sm">${esc([o.type,o.district,o.mgr].filter(Boolean).join(' · '))}</span>
      <div class="hd sm"><span>${rub(dashboardBudget(o))}</span><span class="sp"></span>${openable?`<button class="btn sm" data-a="openObj" data-id="${o.id}">Паспорт</button>`:''}
        ${mapped?`<button class="btn sm" data-a="dashFocus" data-id="${o.id}" aria-label="На карте: ${esc(short(o))}">На карте</button>`:''}</div></article>`;
  }).join('');
  return `<div class="grid g4">
    <div class="card kpi"><span class="muted">Оплачено клиентами</span><div class="v">${rub(rev)}</div></div>
    <div class="card kpi ${od?'bad':''}"><span class="muted">Просроченных задач</span><div class="v">${od}</div></div>
    <div class="card kpi"><span class="muted">Заказы поставщикам</span><div class="v">${rub(bought)}</div></div>
    <div class="card kpi ${debt?'bad':''}"><span class="muted">Дебиторская задолженность</span><div class="v">${rub(debt)}</div></div>
  </div>
  <form class="card dash-filter" id="dashboard-filters">
    <div class="dash-filter-fields">
      <label class="dash-field dash-search"><span>Поиск</span><input class="inp" name="q" placeholder="Адрес, клиент, договор" value="${esc(S.q)}"></label>
      ${opts('fmgr','Менеджер',mgr.map(m=>[m,m]))}${opts('fst','Статус',Object.entries(STN))}
      ${opts('fdistrict','Район',facetOptions('district','Район не указан'))}${opts('ftype','Тип объекта',facetOptions('type','Тип не указан'))}
      <div class="dash-budget"><label class="dash-field"><span>Бюджет от, ₽</span><input class="inp" name="bmin" type="number" step="0.01" min="0" max="999999999999.99" value="${esc(S.bmin)}"></label>
      <label class="dash-field"><span>Бюджет до, ₽</span><input class="inp" name="bmax" type="number" step="0.01" min="0" max="999999999999.99" value="${esc(S.bmax)}"></label></div>
      <div class="hd dash-filter-actions"><button type="submit" class="btn pri">Применить фильтры</button><button type="button" class="btn" data-a="dashReset">Сбросить</button></div>
    </div>
  </form>
  <div class="dash">
    <section class="card" aria-label="Список объектов"><div class="hd"><h2>Объекты</h2><span class="sp"></span><span class="muted sm" role="status">${visible.length} из ${DB.objs.length}</span></div>
      <div class="list dash-address-list">${addressList||'<p class="empty">По этим фильтрам объектов нет.</p>'}</div></section>
    <section class="card dash-map-card" aria-label="Карта и воронка"><div class="hd dash-map-toolbar">
      <div class="seg2" style="background:var(--bg)"><button class="${S.dash==='map'?'on':''}" data-a="dm" data-v="map" aria-pressed="${S.dash==='map'}" style="color:${S.dash==='map'?'#14202A':'var(--ink)'}">Карта</button><button class="${S.dash==='funnel'?'on':''}" data-a="dm" data-v="funnel" aria-pressed="${S.dash==='funnel'}" style="color:${S.dash==='funnel'?'#14202A':'var(--ink)'}">Воронка</button></div>
      <span class="sp"></span>${S.dash==='map'?`<span class="muted sm">На карте ${points.length} из ${visible.length}</span><button class="btn sm" data-a="dashFit" ${points.length?'':'disabled'}>Показать все точки</button>`:''}</div>
      ${S.dash==='map'?`<div class="dash-map-frame"><div id="dash-map-host"></div><p id="dash-map-failure" class="dash-map-failure" role="status" hidden></p></div>
      <div class="dash-map-legend">${Object.entries(STN).map(([k,v])=>`<span class="s-${k}"><i></i>${v}</span>`).join('')}</div>
      ${points.length<visible.length?'<p class="muted sm dash-map-note">Без подтверждённой точки объект доступен в списке. Точку можно указать в паспорте объекта.</p>':''}`:funnel}
    </section>
  </div>`;
}

function applyDashboardFilters(form) {
  const values=Object.fromEntries(new FormData(form));
  if(values.bmin!==''&&values.bmax!==''&&Number(values.bmin)>Number(values.bmax)){
    form.elements.bmax.setCustomValidity('Верхняя граница бюджета должна быть не меньше нижней');
    form.elements.bmax.reportValidity();
    return;
  }
  Object.assign(S,values);
  render();
}

function locationFields(o){
  const data=o||{};
  return `<div class="dash-location-grid">
    <label class="dash-field"><span>Тип объекта</span><input class="inp" id="location-type" list="location-types" maxlength="60" value="${esc(data.type||'Квартира')}"></label>
    <datalist id="location-types">${[...new Set(['Квартира','Дом','Офис',...DB.objs.map(p=>p.type).filter(Boolean)])].map(type=>`<option value="${esc(type)}"></option>`).join('')}</datalist>
    <label class="dash-field"><span>Район</span><input class="inp" id="location-district" maxlength="100" value="${esc(data.district||'')}"></label>
    <label class="dash-field"><span>Широта</span><input class="inp" id="location-lat" inputmode="decimal" value="${data.locationSource==='manual'?data.lat:''}" placeholder="55.751244" autocomplete="off"></label>
    <label class="dash-field"><span>Долгота</span><input class="inp" id="location-lng" inputmode="decimal" value="${data.locationSource==='manual'?data.lng:''}" placeholder="37.618423" autocomplete="off"></label>
  </div><button class="btn sm" type="button" data-a="locationPicker" aria-expanded="false">Поставить точку на карте</button>
  <div id="location-picker" hidden><div id="location-map-host"></div><p id="location-map-failure" class="muted sm" role="status" hidden></p></div>`;
}

function locationPayload(){
  const lat=$('#location-lat'),lng=$('#location-lng');
  const values={type:$('#location-type').value,district:$('#location-district').value};
  if(lat.value!==lat.defaultValue||lng.value!==lng.defaultValue){
    values.lat=lat.value;values.lng=lng.value;
  }
  return values;
}

function makeLocationMap(){
  const leaflet=window.L;
  const center=[55.75124,37.61842];
  let dashboard,picker;
  const coordinates=o=>[o.lat,o.lng];
  const text=(tag,label,className)=>{
    const node=document.createElement(tag);
    if(className)node.className=className;
    node.textContent=label;
    return node;
  };
  const errorMessage=(target, message)=>{
    if(!target)return;
    target.textContent=message||'';
    target.hidden=!message;
  };
  function create(host,config,onError){
    if(!leaflet||!config){onError('Карта недоступна. Координаты можно ввести вручную.');return null}
    const node=text('div','','dash-map-canvas');
    node.setAttribute('role','region');
    node.setAttribute('aria-label',host.id==='dash-map-host'?'Географическая карта объектов':'Выбор точки объекта');
    host.replaceChildren(node);
    const map=leaflet.map(node,{scrollWheelZoom:false,zoomAnimation:false,fadeAnimation:false,maxZoom:19})
      .setView(center,11,{animate:false});
    map.attributionControl.setPrefix(false);
    const credit=`<a href="${esc(config.attributionUrl)}" target="_blank" rel="noopener">${esc(config.attribution)}</a>`;
    const tiles=leaflet.tileLayer(config.tiles,{maxZoom:19,attribution:credit,referrerPolicy:'strict-origin-when-cross-origin',
      updateWhenIdle:true,updateWhenZooming:false});
    let ok=0,bad=0;
    const frame={node,map,markers:leaflet.layerGroup().addTo(map),byId:new Map(),failed:false,signature:null};
    tiles.on('loading',()=>{ok=0;bad=0});
    tiles.on('tileload',()=>ok++);
    tiles.on('tileerror',()=>bad++);
    tiles.on('load',()=>{
      frame.failed=bad>0&&ok===0;
      onError(frame.failed?'Не удалось загрузить подложку. Проверьте подключение к интернету.':'');
    });
    tiles.addTo(map);
    return frame;
  }
  function fit(){
    if(!dashboard||!dashboard.node.isConnected)return;
    const markers=[...new Set(dashboard.byId.values())];
    dashboard.map.closePopup();
    if(markers.length===1)dashboard.map.setView(markers[0].getLatLng(),15,{animate:false});
    else if(markers.length)dashboard.map.fitBounds(leaflet.latLngBounds(markers.map(m=>m.getLatLng())),{padding:[35,35],maxZoom:15,animate:false});
    else dashboard.map.setView(center,11,{animate:false});
  }
  function mount(host,list,config,canOpen){
    const showError=message=>errorMessage($('#dash-map-failure'),message);
    if(!dashboard)dashboard=create(host,config,showError);
    else if(dashboard.node.parentNode!==host)host.append(dashboard.node);
    if(!dashboard)return;
    dashboard.map.invalidateSize({pan:false,animate:false});
    if(dashboard.failed)showError('Не удалось загрузить подложку. Адреса доступны в списке.');
    const points=list.filter(hasMapPoint);
    const signature=JSON.stringify([canOpen,points.map(o=>[o.id,o.lat,o.lng,o.addr,stat(o),o.district])]);
    if(signature===dashboard.signature)return;
    dashboard.signature=signature;
    dashboard.markers.clearLayers();
    dashboard.byId.clear();
    const groups=new Map();
    for(const o of points){
      const key=coordinates(o).join('/');
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(o);
    }
    for(const group of groups.values()){
      const first=group[0],status=group.some(o=>stat(o)==='alarm')?'alarm':stat(first);
      const label=group.length===1?first.addr:`${group.length} объекта в этой точке`;
      const icon=leaflet.divIcon({className:`dash-marker s-${status}${group.length>1?' is-group':''}`,html:group.length>1?String(group.length):'',iconSize:[24,24],iconAnchor:[12,12]});
      const popup=text('div','','dash-popup');
      for(const o of group){
        const row=text('div','','dash-popup-row');
        row.append(text('b',o.addr),text('span',[o.district,STN[stat(o)]].filter(Boolean).join(' · '),'muted sm'));
        if(canOpen){
          const button=text('button','Открыть паспорт','btn sm');
          button.type='button';
          button.addEventListener('click',()=>act('openObj',{id:o.id}));
          row.append(button);
        }
        popup.append(row);
      }
      const marker=leaflet.marker(coordinates(first),{icon,title:label,alt:label}).bindPopup(popup,{maxHeight:260}).addTo(dashboard.markers);
      marker.getElement()?.setAttribute('aria-label',label);
      for(const o of group)dashboard.byId.set(o.id,marker);
    }
    fit();
  }
  function focus(id){
    const marker=dashboard?.byId.get(id);
    if(!marker)return;
    dashboard.map.setView(marker.getLatLng(),Math.max(14,dashboard.map.getZoom()),{animate:false});
    marker.openPopup();
  }
  function openPicker(host,config,latInput,lngInput){
    if(picker)return;
    picker=create(host,config,message=>errorMessage($('#location-map-failure'),message));
    if(!picker)return;
    let marker;
    function put(lat,lng){
      if(!marker)marker=leaflet.circleMarker([lat,lng],{radius:8,color:'#3432a4',fillColor:'#6d69ed',fillOpacity:1,weight:2}).addTo(picker.map);
      else marker.setLatLng([lat,lng]);
    }
    const lat=Number(latInput.value.replace(',','.')),lng=Number(lngInput.value.replace(',','.'));
    if(latInput.value&&lngInput.value&&Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180){
      put(lat,lng);
      picker.map.setView([lat,lng],15,{animate:false});
    }
    picker.map.on('click',e=>{
      const {lat,lng}=e.latlng.wrap();
      latInput.value=lat.toFixed(6);
      lngInput.value=lng.toFixed(6);
      put(lat,lng);
    });
  }
  function closePicker(){if(picker){picker.map.remove();picker=null}}
  function clear(){if(dashboard){dashboard.map.remove();dashboard=null}closePicker()}
  return {mount,focus,fit,openPicker,closePicker,clear};
}

const LocationMap=makeLocationMap();
