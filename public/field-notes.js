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

async function loadFieldEntries(panel, before) {
  const list = panel.querySelector('.field-entries');
  const more = panel.querySelector('[data-a="fieldMore"]');
  const { r, j } = await api(panel.dataset.url + (before ? '?before=' + before : ''));
  if (!r.ok) throw new Error(j?.error || 'Не удалось загрузить записи');
  const entries = j.entries.map(e => `<article class="field-entry"><div class="sm muted">${esc(e.author)} · ${esc(e.time)}</div>
    ${e.body ? `<div class="field-text">${esc(e.body)}</div>` : ''}
    ${e.file ? `<video controls playsinline preload="none" src="/api/files/${e.file}" aria-label="Видео отчёта"></video>` : ''}
    </article>`).join('');
  if (before) list.insertAdjacentHTML('beforeend', entries);
  else list.innerHTML = entries || '<p class="muted">Записей пока нет.</p>';
  more.hidden = !j.next;
  more.dataset.before = j.next || '';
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
      ${report ? '<div class="fld"><label for="field-video">Видео (MP4 или WebM, до 25 МБ)</label><input id="field-video" type="file" accept="video/mp4,video/webm,.mp4,.webm"></div>' : ''}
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
  let saved = false;
  try {
    if (action === 'fieldSend') {
      const input = panel.querySelector('#field-text');
      const videoInput = panel.querySelector('#field-video');
      const video = videoInput?.files[0];
      const body = input.value.trim();
      if (!body && !video) throw new Error(videoInput ? 'Добавьте текст или выберите видео' : 'Добавьте текст');
      if (video?.size > 25 * 1024 * 1024) throw new Error('Видео должно быть не больше 25 МБ');
      input.disabled = true;
      if (videoInput) videoInput.disabled = true;
      const { property, kind, target, url } = panel.dataset;
      let response;
      if (video) {
        const form = new FormData();
        form.append('body', body);
        form.append('video', video);
        const r = await fetch(url, { method: 'POST', headers: { 'X-RK': '1' }, body: form });
        response = { r, j: await r.json().catch(() => null) };
      } else {
        response = await api('/api/op', { method: 'POST', body: JSON.stringify({ op: 'field.add', args: { property, kind, target, body } }) });
      }
      if (!response.r.ok) throw new Error(response.j?.error || 'Не удалось отправить запись');
      saved = true;
      input.value = '';
      if (videoInput) videoInput.value = '';
    }
    await loadFieldEntries(panel, action === 'fieldMore' ? data.before : null);
    if (saved) status.textContent = 'Запись сохранена';
  } catch (error) {
    status.textContent = saved ? 'Запись сохранена. Обновите список, чтобы её увидеть.'
      : error instanceof TypeError ? 'Нет связи с сервером. Проверьте подключение.' : error.message;
    if (action === 'fieldOpen') panel.querySelector('.field-entries').textContent = '';
  } finally {
    delete panel.dataset.busy;
    send.disabled = false;
    panel.querySelectorAll('textarea,input').forEach(input => { input.disabled = false; });
  }
}
