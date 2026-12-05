'use strict';

const fieldLabels = { task: 'Чат по задаче', photo: 'Чат по фото', report: 'Ежедневные отчёты' };
const canUseField = () => ['director', 'manager', 'foreman'].includes(ROLE);

function fieldButton(o, kind, id, label, title) {
  if (!id || !canUseField()) return '';
  return `<button class="btn sm" data-a="fieldOpen" data-property="${o.id}" data-kind="${kind}" data-target="${id}" data-title="${esc(title)}">${label}</button>`;
}

function taskFieldButtons(o, t) {
  if (!canUseField()) return '';
  return `<div class="field-actions">${fieldButton(o, 'task', t.id, fieldLabels.task, t.n)}
    ${fieldButton(o, 'report', t.id, fieldLabels.report, t.n)}</div>`;
}

async function loadFieldEntries(panel, before, quiet=false) {
  const list = panel.querySelector('.field-entries');
  const more = panel.querySelector('[data-a="fieldMore"]');
  const url=panel.dataset.url;
  const state=FIELD_OFFLINE_READY?FIELD_STATE:null;
  let page;
  if(navigator.onLine){
    let response;
    try {response=await api(url+(before?'?before='+before:''))}catch(error){if(!state)throw error}
    if(response?.r.ok){
      page=response.j;
      if(state&&!before)await ForemanOffline.cacheThread(state,url,page).catch(()=>{});
    }else if(response&&(!state||response.r.status<500)){
      throw new Error(response.j?.error||'Не удалось загрузить записи');
    }
  }
  if(!page&&state&&!before)page=await ForemanOffline.readThread(state,url).catch(()=>null);
  if(!page&&(!state||before))throw new Error('Для загрузки истории нужна связь');
  const pending=state&&!before?(await ForemanOffline.list(state.me.id)).filter(entry=>
    entry.name==='field.add'&&entry.offline.epoch===state.offline.epoch&&
    url==='/api/field/'+entry.args.property+'/'+entry.args.kind+'/'+entry.args.target
  ).reverse().map(entry=>({body:entry.args.body,author:state.me.name,time:entry.error?'Отклонено':'Ожидает отправки',
    src:ForemanOffline.mediaUrl(entry),mime:entry.photo?.type})):[];
  const entries = [...pending,...(page?.entries||[])].map(e => `<article class="field-entry"><div class="sm muted">${esc(e.author)} · ${esc(e.time)}</div>
    ${e.body ? `<div class="field-text">${esc(e.body)}</div>` : ''}
    ${e.file||e.src ? renderFieldMedia(e.src||'/api/files/'+e.file,e.mime) : ''}
    </article>`).join('');
  if(quiet&&(!panel.isConnected||panel.dataset.busy||panel.dataset.older))return;
  if (before) {
    list.insertAdjacentHTML('beforeend', entries);
    panel.dataset.older='1';
  } else {
    const markup=entries || `<p class="muted">${page?'Записей пока нет.':'История пока недоступна на устройстве.'}</p>`;
    if(list.dataset.markup!==markup||panel.dataset.older)list.innerHTML=markup;
    list.dataset.markup=markup;
    delete panel.dataset.older;
  }
  more.hidden = !page?.next||!navigator.onLine;
  more.dataset.before = page?.next || '';
}

async function refreshOpenField(){
  const panel=document.querySelector('.field-panel');
  if(!panel||panel.dataset.busy||panel.dataset.refreshing||panel.dataset.older||[...panel.querySelectorAll('video')].some(video=>!video.paused))return;
  panel.dataset.refreshing='1';
  try{await loadFieldEntries(panel,null,true)}catch{}
  finally{delete panel.dataset.refreshing}
}

async function fieldAction(action, data) {
  if (action === 'fieldOpen') {
    const report = data.kind === 'report';
    const url = '/api/field/' + Number(data.property) + '/' + data.kind + '/' + Number(data.target);
    modal(`<section class="field-panel" data-url="${url}" data-property="${data.property}" data-kind="${data.kind}" data-target="${data.target}">
      <h2>${fieldLabels[data.kind]}</h2><p class="muted">${esc(data.title)}</p>
      <div class="field-actions"><button class="btn sm" data-a="fieldRefresh">Обновить</button>
      <button class="btn sm" data-a="fieldMore" hidden>Ранее</button></div>
      <div class="field-entries" aria-label="История записей"><p class="muted">Загрузка…</p></div>
      <div class="fld"><label for="field-text">${report ? 'Комментарий к отчёту' : 'Сообщение'}</label>
      <textarea class="inp" id="field-text" rows="3" maxlength="2000"></textarea></div>
      ${report ? `<div class="fld"><label for="field-video">Фото или видео до 25 МБ</label><input id="field-video" type="file" accept="${fieldMediaTypes}"></div>` : ''}
      <p class="sm muted field-status" role="status"></p><div class="acts">${closeBtn}
      <button class="btn pri" data-a="fieldSend">${report ? 'Сохранить отчёт' : 'Отправить'}</button></div>
      </section>`);
  }

  const panel = document.querySelector('.field-panel');
  if (!panel || panel.dataset.busy) return;
  const status = panel.querySelector('.field-status');
  const send = panel.querySelector('[data-a="fieldSend"]');
  panel.dataset.busy = '1';
  send.disabled = true;
  status.textContent = '';
  let result;
  try {
    if (action === 'fieldSend') {
      const input = panel.querySelector('#field-text');
      const videoInput = panel.querySelector('#field-video');
      const video = videoInput?.files[0];
      const body = input.value.trim();
      if (!body && !video) throw new Error(videoInput ? 'Добавьте текст, фото или видео' : 'Добавьте текст');
      input.disabled = true;
      if (videoInput) videoInput.disabled = true;
      const { property, kind, target } = panel.dataset;
      const args={property:Number(property),kind,target:Number(target),body,capturedAt:Date.now()};
      result=video?await saveFieldMedia('field.add',args,await prepareFieldMedia(video)):await op('field.add',args);
      if(!result)return;
      input.value = '';
      if (videoInput) videoInput.value = '';
    }
    await loadFieldEntries(panel, action === 'fieldMore' ? data.before : null);
    if (result) status.textContent = result.queued?'Запись сохранена для отправки':'Запись сохранена';
  } catch (error) {
    status.textContent = result ? 'Запись сохранена. Обновите список, чтобы её увидеть.'
      : error instanceof TypeError ? 'Нет связи с сервером. Проверьте подключение.' : error.message;
    if (action === 'fieldOpen') panel.querySelector('.field-entries').textContent = '';
  } finally {
    delete panel.dataset.busy;
    send.disabled = false;
    panel.querySelectorAll('textarea,input').forEach(input => { input.disabled = false; });
  }
}
