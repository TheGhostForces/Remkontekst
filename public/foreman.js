'use strict';

const foremanQueuedOps = new Set(['checklist.toggle','task.complete','stock.writeoff','fieldJob.create',
  'fieldJob.complete','fieldJob.media','field.add','cart.add','inventory.check','shift.start','shift.end']);
const fieldImageTypes='image/jpeg,image/png,image/webp';
const fieldMediaTypes=fieldImageTypes+',video/mp4,video/webm,.mp4,.webm';
const fieldCalendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'});
const fieldToday=()=>fieldCalendar.format(new Date());
const fieldDate=iso=>iso.split('-').reverse().join('.');

async function prepareFieldMedia(file) {
  if(file.type.startsWith('image/'))return shrink(file);
  if(file.size>25*1024*1024)throw new Error('Размер видео не должен превышать 25 МБ');
  return file;
}

async function sendFieldMedia(name,args,photo,offline) {
  const form=new FormData();
  form.append('op',name);
  form.append('args',JSON.stringify(args));
  form.append('media',photo,'attachment');
  if(offline)form.append('offline',JSON.stringify(offline));
  const r=await fetch('/api/field-media',{method:'POST',headers:{'X-RK':'1'},body:form,
    signal:typeof AbortSignal.timeout==='function'?AbortSignal.timeout(90000):undefined});
  return {r,j:await r.json().catch(()=>null)};
}

async function saveFieldMedia(name,args,media) {
  if(ROLE==='foreman'&&FIELD_OFFLINE_READY)return queueForeman(name,args,media);
  try {
    const {r,j}=await sendFieldMedia(name,args,media);
    if(!r.ok){toast(j?.error||'Не удалось сохранить вложение',1);return null}
    if(ROLE==='foreman')await startState(j.state);else applyState(j.state);
    return j.result||{};
  } catch {toast('Нет связи с сервером',1);return null}
}

function renderFieldMedia(src,mime) {
  return mime?.startsWith('image/')
    ? `<a href="${esc(src)}" target="_blank" rel="noopener"><img class="field-image" src="${esc(src)}" alt="Фото отчёта" loading="lazy"></a>`
    : `<video controls playsinline preload="none" src="${esc(src)}" aria-label="Видео отчёта"></video>`;
}

function fieldJobs(o,mobile=false) {
  const jobs=o.jobs||[];
  const mayAssign=['director','manager'].includes(ROLE)&&!o.handed;
  const kindLabel={assignment:'Задание',defect:'Дефект'};
  const row=job=>`<button class="btn field-job" data-a="fmJob" data-property="${o.id}" data-id="${job.id}">
    <span><b>${esc(job.title)}</b><small class="muted">${kindLabel[job.kind]} · ${fieldDate(job.date)}${job.done?' · выполнено':''}</small></span>${job.done?ic('check',16):''}</button>`;
  const upcoming=mobile?jobs.filter(j=>!j.done&&j.date>fieldToday()):[];
  const today=jobs.filter(j=>!j.done&&(!mobile||j.date<=fieldToday()));
  const completed=jobs.filter(j=>j.done);
  if(!jobs.length&&!mayAssign&&!mobile)return '';
  return `<section class="${mobile?'mcard':'card'} field-jobs"><div class="hd"><h2>Задания и дефекты</h2><span class="sp"></span>
    ${mayAssign?`<button class="btn sm" data-a="fmAssign" data-property="${o.id}">Назначить</button>`:''}
    ${mobile?`<button class="btn sm" data-a="fmDefect" data-property="${o.id}">Дефект</button>`:''}</div>
    ${today.map(row).join('')||'<p class="sm muted">Открытых заданий нет.</p>'}
    ${upcoming.length?`<details><summary>Предстоящие</summary>${upcoming.map(row).join('')}</details>`:''}
    ${completed.length?`<details><summary>Выполненные</summary>${completed.map(row).join('')}</details>`:''}</section>`;
}

function showJob(o,id) {
  const job=o.jobs?.find(j=>j.id===id);
  if(!job)return;
  modal(`<h2>${job.kind==='defect'?'Дефект':'Задание'}</h2><p class="field-text">${esc(job.title)}</p>
    <p class="muted">${fieldDate(job.date)} · ${job.done?'Выполнено':'Открыто'}</p>
    <div class="field-entries">${job.media.map(file=>renderFieldMedia(file.src||'/api/files/'+file.id,file.mime)).join('')}</div>
    <div class="acts">${closeBtn}<button class="btn" data-a="fmJobMedia" data-property="${o.id}" data-id="${id}">Фото / видео</button>
    ${job.done?'':`<button class="btn ok" data-a="fmJobDone" data-property="${o.id}" data-id="${id}">Выполнено</button>`}</div>`);
}

function showJobForm(o,kind) {
  const defect=kind==='defect';
  modal(`<h2>${defect?'Сообщить о дефекте':'Назначить задание'}</h2><p class="sm muted">${esc(short(o))}</p>
    <div class="fld"><label for="fm-title">${defect?'Описание дефекта':'Задание для прораба'}</label><textarea class="inp" id="fm-title" rows="3" maxlength="1000"></textarea></div>
    <div class="fld"><label for="fm-date">Дата</label><input class="inp" id="fm-date" type="date" value="${fieldToday()}"></div>
    <div class="acts">${closeBtn}${defect?'<button class="btn" data-a="fmSpeak" data-input="fm-title">Диктовать</button>':''}
    <button class="btn pri" data-a="fmSaveJob" data-property="${o.id}" data-kind="${kind}">Сохранить</button></div>`);
}

const normalized=text=>String(text??'').toLocaleLowerCase('ru').replace(/ё/g,'е');
const words=text=>normalized(text).match(/[\p{L}\p{N}]+/gu)||[];
const spokenNumbers={один:1,одну:1,одна:1,два:2,две:2,три:3,четыре:4,пять:5,шесть:6,семь:7,восемь:8,девять:9,десять:10};

function parseMaterialCommand(command) {
  const tokens=words(command);
  const numeric=command.match(/\d+(?:[.,]\d+)?/);
  const qty=numeric?Number(numeric[0].replace(',','.')):tokens.map(word=>spokenNumbers[word]).find(Number.isFinite);
  const codeText=normalized(command).split(/\s+/);
  const ranked=ITEMS.map(item=>{
    const exact=[item.sku,item.barcode].some(code=>code&&codeText.includes(normalized(code)));
    const terms=words(item.n).filter(word=>word.length>=3&&!/^\d+$/.test(word));
    const score=terms.reduce((total,term)=>total+(tokens.some(word=>word===term||
      word.length>=3&&term.startsWith(word.slice(0,Math.max(3,word.length-1))))?1:0),0);
    return {item,score:exact?100:score};
  }).sort((a,b)=>b.score-a.score);
  return {qty,item:ranked[0]?.score>0&&ranked[0].score!==ranked[1]?.score?ranked[0].item.id:null};
}

function showMaterialVoice(o) {
  modal(`<h2>Заявка на материал</h2><p class="sm muted">${esc(short(o))}</p>
    <div class="fld"><label for="fm-command">Команда</label><input class="inp" id="fm-command" placeholder="Например, 5 мешков ротбанда"></div>
    <div class="field-actions"><button class="btn" data-a="fmSpeak" data-input="fm-command">Диктовать</button>
    <button class="btn" data-a="fmFindMaterial">Подобрать материал</button></div>
    <div class="fld"><label for="fm-material">Материал</label><select class="sel" id="fm-material"><option value="">Выберите материал</option>
    ${ITEMS.map(i=>`<option value="${i.id}">${esc(i.n)} · ${esc(i.unit)}</option>`).join('')}</select></div>
    <div class="fld"><label for="fm-quantity">Количество в единицах материала</label><input class="inp" id="fm-quantity" type="number" min="0.01" max="10000" step="any"></div>
    <div class="acts">${closeBtn}<button class="btn pri" data-a="fmRequest" data-property="${o.id}">В заявку</button></div>`);
}

let fieldSpeech;
function dictate(input) {
  const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!Speech){toast('Распознавание речи недоступно. Введите текст вручную.',1);return}
  fieldSpeech?.abort();
  const recognition=new Speech();
  fieldSpeech=recognition;
  recognition.lang='ru-RU';
  recognition.onresult=event=>{
    if(!input.isConnected)return;
    const text=event.results[0][0].transcript;
    input.value=(input.tagName==='TEXTAREA'&&input.value?input.value+' '+text:text).slice(0,input.maxLength>0?input.maxLength:1000);
    if(input.id==='fm-command')chooseMaterial(input.value);
  };
  recognition.onerror=event=>{if(input.isConnected&&event.error!=='aborted')toast('Не удалось распознать речь. Можно ввести текст.',1)};
  recognition.onend=()=>{if(fieldSpeech===recognition)fieldSpeech=null};
  try {recognition.start()}catch{toast('Не удалось включить микрофон',1)}
}

function chooseMaterial(command) {
  const {item,qty}=parseMaterialCommand(command);
  $('#fm-material').value=item??'';
  if(qty)$('#fm-quantity').value=qty;
  if(!item)toast('Уточните материал в списке',1);
}

let scanControls;
function stopForemanCapture() {
  fieldSpeech?.abort();
  scanControls?.stop();
  scanControls=null;
  const preview=$('#fm-camera');
  preview?.srcObject?.getTracks().forEach(track=>track.stop());
}

function matchedStock(o,code) {
  const balance=ST.obj[o.id]||{};
  const normalizedCode=normalized(code).trim();
  if(!normalizedCode)return null;
  const matches=value=>normalized(value)===normalizedCode||
    /^0\d{12}$/.test(normalizedCode)&&normalized(value)===normalizedCode.slice(1)||
    /^\d{12}$/.test(normalizedCode)&&normalized(value)==='0'+normalizedCode;
  const candidates=ITEMS.filter(item=>Object.hasOwn(balance,item.id));
  return candidates.find(item=>matches(item.barcode))||candidates.find(item=>matches(item.sku));
}

function selectStockCode(o,code) {
  const item=matchedStock(o,code);
  const status=$('#fm-scan-status');
  if(!item){if(status)status.textContent='Материал с таким кодом не числится на объекте.';return false}
  if(status)status.textContent=item.n;
  const count=$(`[data-count="${item.id}"]`);
  count?.focus();
  count?.select();
  return true;
}

async function startStockCamera(o) {
  const preview=$('#fm-camera'),status=$('#fm-scan-status');
  if(!navigator.mediaDevices?.getUserMedia||!window.ZXingBrowser){status.textContent='Камера недоступна. Введите код вручную.';return}
  if(preview.dataset.running)return;
  preview.dataset.running='1';
  preview.hidden=false;
  status.textContent='Наведите камеру на штрихкод.';
  try {
    const reader=new ZXingBrowser.BrowserMultiFormatReader();
    const controls=await reader.decodeFromConstraints({video:{facingMode:{ideal:'environment'}},audio:false},preview,(result,_,control)=>{
      if(!result)return;
      control.stop();
      scanControls=null;
      preview.hidden=true;
      delete preview.dataset.running;
      if(!preview.isConnected)return;
      $('#fm-code').value=result.getText();
      selectStockCode(o,result.getText());
    });
    if(!preview.isConnected||!preview.dataset.running)controls.stop();
    else scanControls=controls;
  } catch {
    preview.hidden=true;
    delete preview.dataset.running;
    if(status.isConnected)status.textContent='Не удалось включить камеру. Введите код вручную.';
  }
}

function showInventory(o) {
  const balance=ST.obj[o.id]||{};
  modal(`<h2>Инвентаризация</h2><p class="sm muted">Отсканируйте штрихкод или заполните фактическое количество в списке.</p>
    <div class="fld"><label for="fm-code">Штрихкод или артикул</label><input class="inp" id="fm-code" autocomplete="off"></div>
    <div class="field-actions"><button class="btn" data-a="fmCamera" data-property="${o.id}">Сканировать камерой</button>
    <button class="btn" data-a="fmCode" data-property="${o.id}">Найти по коду</button></div>
    <video id="fm-camera" muted playsinline hidden></video><p class="sm muted" id="fm-scan-status" role="status"></p>
    ${ITEMS.filter(i=>Object.hasOwn(balance,i.id)).map(i=>`<div class="hd" style="margin:8px 0"><label style="flex:1" for="fm-count-${i.id}">${esc(i.n)}<span class="muted sm"> · учёт ${num(balance[i.id])}</span></label>
    <input class="inp num" id="fm-count-${i.id}" type="number" min="0" step="0.01" data-count="${i.id}" data-expected="${balance[i.id]}"></div>`).join('')}
    <div class="fld"><label for="fm-stock-photo">Фото остатков</label><input id="fm-stock-photo" type="file" accept="${fieldImageTypes}"></div>
    <div class="acts">${closeBtn}<button class="btn pri" data-a="fmInventorySave" data-property="${o.id}">Сохранить сверку</button></div>`);
}

async function foremanAction(action,data) {
  if(action.startsWith('fmPush'))return officePushAction(action);
  const o=OBJ(+data.property)||MO();
  if(!o)return;
  switch(action){
    case 'fmAssign':return showJobForm(o,'assignment');
    case 'fmDefect':return showJobForm(o,'defect');
    case 'fmJob':return showJob(o,data.id);
    case 'fmJobDone':
      if(await op('fieldJob.complete',{property:o.id,id:data.id})){modal('');render()}
      return;
    case 'fmJobMedia': {
      const file=await pickFile(fieldMediaTypes);
      if(file&&await saveFieldMedia('fieldJob.media',{property:o.id,id:data.id},await prepareFieldMedia(file))){
        modal('');toast('Вложение сохранено');render();
      }
      return;
    }
    case 'fmSaveJob': {
      const title=$('#fm-title').value.trim(),date=$('#fm-date').value;
      if(title.length<3||!date){toast('Заполните описание и дату',1);return}
      const id=typeof crypto.randomUUID==='function'?crypto.randomUUID():undefined;
      const result=await op('fieldJob.create',{property:o.id,id,kind:data.kind,title,date});
      if(result){modal('');toast(result.queued?'Сохранено для отправки':'Сохранено');render()}
      return;
    }
    case 'fmVoice':return showMaterialVoice(o);
    case 'fmSpeak':return dictate(document.getElementById(data.input));
    case 'fmFindMaterial':return chooseMaterial($('#fm-command').value);
    case 'fmRequest': {
      const item=Number($('#fm-material').value),qty=Number($('#fm-quantity').value);
      if(!item||!Number.isFinite(qty)||qty<0.01||qty>10000){toast('Выберите материал и укажите количество от 0,01 до 10 000',1);return}
      const result=await op('cart.add',{property:o.id,item,qty});
      if(result){modal('');toast(result.queued?'Заявка сохранена для отправки':'Материал добавлен в заявку');render()}
      return;
    }
    case 'fmInventory':return showInventory(o);
    case 'fmCamera':return startStockCamera(o);
    case 'fmCode':return selectStockCode(o,$('#fm-code').value);
    case 'fmInventorySave': {
      const counts=[...document.querySelectorAll('[data-count]')].filter(e=>e.value!=='').map(e=>({
        item:+e.dataset.count,qty:e.value,expected:+e.dataset.expected,
      }));
      const file=$('#fm-stock-photo').files[0];
      if(!counts.length&&!file){toast('Укажите фактические остатки или приложите фото',1);return}
      const args={property:o.id,counts};
      const result=file?await saveFieldMedia('inventory.check',args,await prepareFieldMedia(file)):await op('inventory.check',args);
      if(result){modal('');toast(result.queued?'Сверка сохранена для отправки':`Сверка завершена · расхождений ${result.diffs.length}`);render()}
      return;
    }
    case 'fmWriteoff': {
      const item=+data.id,expected=ST.obj[o.id]?.[item];
      if(!expected)return;
      modal(`<h2>Списание материала</h2><p>${esc(ITEMS.find(i=>i.id===item).n)} · ${num(data.all?expected:Math.min(1,expected))}</p>
        <div class="fld"><label for="fm-writeoff-photo">Фото остатка</label><input id="fm-writeoff-photo" type="file" accept="${fieldImageTypes}" capture="environment"></div>
        <div class="acts">${closeBtn}<button class="btn pri" data-a="fmWriteoffSave" data-property="${o.id}" data-id="${item}" data-expected="${expected}" ${data.all?'data-all="1"':''}>Списать</button></div>`);
      return;
    }
    case 'fmWriteoffSave': {
      const file=$('#fm-writeoff-photo').files[0];
      if(!file){toast('Приложите фото остатка',1);return}
      const result=await saveFieldMedia('stock.writeoff',{property:o.id,item:+data.id,expected:+data.expected,all:!!data.all},await prepareFieldMedia(file));
      if(result){modal('');toast(result.queued?'Списание сохранено для отправки':'Материал списан');render()}
    }
  }
}

let gpsWatch,gpsTarget,gpsBand,gpsSample;
function recentForemanPosition(property) {
  if(document.hidden||!gpsSample||gpsSample.property!==property||Date.now()-gpsSample.time>5000)return null;
  return gpsSample.point;
}

function observeForemanLocation() {
  const o=ROLE==='foreman'?(M.shift?OBJ(M.shift.objId):MO()):null;
  const usable=o&&M.reminders&&!document.hidden&&navigator.geolocation&&o.locationSource!=='unverified';
  const lat=M.shift?.lat??o?.lat,lng=M.shift?.lng??o?.lng;
  const target=usable&&Number.isFinite(lat)&&Number.isFinite(lng)?`${o.id}:${lat}:${lng}:${!!M.shift}`:null;
  if(target===gpsTarget)return;
  if(gpsWatch!==undefined)navigator.geolocation.clearWatch(gpsWatch);
  gpsTarget=target;
  gpsWatch=undefined;
  gpsBand=null;
  if(!target){gpsSample=null;return}
  gpsWatch=navigator.geolocation.watchPosition(({coords,timestamp})=>{
    if(gpsTarget!==target)return;
    if(coords.accuracy<=100)gpsSample={property:o.id,time:timestamp,point:{lat:coords.latitude,lng:coords.longitude}};
    const rad=Math.PI/180;
    const arc=Math.sin((coords.latitude-lat)*rad/2)**2+
      Math.cos(lat*rad)*Math.cos(coords.latitude*rad)*Math.sin((coords.longitude-lng)*rad/2)**2;
    const meters=12742000*Math.asin(Math.sqrt(Math.min(1,arc)));
    const band=meters+coords.accuracy<=200?'inside':meters-coords.accuracy>200?'outside':null;
    if(!band||band===gpsBand)return;
    gpsBand=band;
    if(M.shift&&band==='outside')toast('Вы вне геозоны. Если работа завершена, закройте смену.');
    if(!M.shift&&band==='inside')toast('Вы на объекте. Отметьте начало смены.');
  },error=>{
    if(error.code===1&&gpsTarget===target){
      M.reminders=false;
      toast('Для GPS-напоминаний разрешите геолокацию',1);
      render();
    }
  },{enableHighAccuracy:true,maximumAge:15000,timeout:15000});
}
document.addEventListener('visibilitychange',observeForemanLocation);

let officePushKey;
async function forgetOfficePush() {
  if(!window.PushManager||!navigator.serviceWorker)return;
  const registration=await navigator.serviceWorker.getRegistration();
  const sub=await registration?.pushManager.getSubscription();
  if(!sub)return;
  try {await api('/api/push/subscription',{method:'DELETE',body:JSON.stringify({endpoint:sub.endpoint})})}
  finally {await sub.unsubscribe()}
}

async function officePushAction(action) {
  if(!window.PushManager||!navigator.serviceWorker){
    toast('Уведомления браузера недоступны на этом устройстве',1);
    return;
  }
  if(action==='fmPushOpen'){
    const {j}=await api('/api/push/key');
    officePushKey=j?.key;
    if(!officePushKey){toast('Уведомления SOS ещё не настроены на сервере',1);return}
    const registration=await navigator.serviceWorker.getRegistration();
    if(!registration?.active){toast('Обновите страницу, чтобы включить уведомления',1);return}
    const sub=await registration.pushManager.getSubscription();
    modal(`<h2>Уведомления SOS</h2><p>Браузер покажет сигнал, когда прораб нажмёт SOS.</p><div class="acts">${closeBtn}
      ${sub?'<button class="btn" data-a="fmPushDisable">Отключить на устройстве</button>':''}
      <button class="btn pri" data-a="fmPushEnable">${sub?'Обновить подписку':'Включить на устройстве'}</button></div>`);
    return;
  }
  if(action==='fmPushDisable'){
    await forgetOfficePush();
    modal('');
    toast('Уведомления SOS отключены');
    return;
  }
  if(await Notification.requestPermission()!=='granted'){toast('Браузер не разрешил уведомления',1);return}
  const registration=await navigator.serviceWorker.getRegistration();
  const key=Uint8Array.from(atob(officePushKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  const sub=(await registration.pushManager.getSubscription())||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  const {r,j}=await api('/api/push/subscription',{method:'POST',body:JSON.stringify(sub)});
  if(!r.ok)throw new Error(j?.error||'Не удалось сохранить подписку');
  modal('');
  toast('Уведомления SOS включены');
}
