const pack = JSON.parse(document.getElementById('continuity-words').textContent);
const messages = pack && typeof pack === 'object' && pack.messages && typeof pack.messages === 'object' ? pack.messages : pack;
const intlLocale = document.documentElement.dataset?.intl || document.documentElement.lang || undefined;
const text = (key, args) => fillMessage(Object.hasOwn(messages, key) ? messages[key] : '', args);
globalThis.t = { text };
const $ = id => document.getElementById(id);
const preview = new URLSearchParams(location.search).has('preview');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let session = null, current = null, state = null, stream = null, identityEpoch = 0, viewEpoch = 0;
// R8: sample project, member and artifact records used only by the preview.
const demoMember = globalThis.t.text('workbench.local-collab.continuity.demo-member');
const demo = {
  project: { id: 'launch', title: globalThis.t.text('workbench.local-collab.continuity.demo-project'), role: 'owner' },
  items: [{
    item_id: 'mobile',
    title: globalThis.t.text('workbench.local-collab.continuity.demo-item'),
    outcome: globalThis.t.text('workbench.local-collab.continuity.demo-outcome'),
    status: 'open',
    cursor: 8,
    revision: 1,
    can_record: true,
    summary: globalThis.t.text('workbench.local-collab.continuity.demo-summary'),
    next_step: globalThis.t.text('workbench.local-collab.continuity.demo-next'),
    next_actor: demoMember,
  }],
  artifacts: [{
    version_uuid: 'd2433ac0-4c24-4ad7-8008-b7418255b066',
    artifact_id: 'guide',
    version: 2,
    title: globalThis.t.text('workbench.local-collab.continuity.demo-guide'),
    content: globalThis.t.text('workbench.local-collab.continuity.demo-content'),
    availability: 'available',
  }],
  members: [{ id: 'owner', display_name: demoMember, role: 'owner' }],
};
function notice(message, error = false) { $('notice').textContent = message; $('notice').className = error ? 'error' : ''; }
// One line each: what the download contains, and every version that came without its body, by the bundle's own reason.
function noticeLines(lines) { $('notice').replaceChildren(...lines.map(line => { const p = document.createElement('p'); p.textContent = line; return p; })); $('notice').className = ''; }
function leftOutText(reason, title, version) {
  if (reason === 'too_large') return globalThis.t.text('workbench.local-collab.continuity.export-too-large', { title, version });
  if (reason === 'bundle_full') return globalThis.t.text('workbench.local-collab.continuity.export-bundle-full', { title, version });
  return globalThis.t.text('workbench.local-collab.continuity.export-unavailable', { title, version });
}
function recoveryText(recovery) {
  if (recovery === 'retry') return globalThis.t.text('common.recovery.retry');
  if (recovery === 'retry_save') return globalThis.t.text('common.recovery.retry-save');
  if (recovery === 'check_result') return globalThis.t.text('common.recovery.check-result');
  if (recovery === 'reconnect') return globalThis.t.text('common.recovery.reconnect');
  if (recovery === 'open_model_settings') return globalThis.t.text('common.recovery.open-model-settings');
  if (recovery === 'adjust_materials') return globalThis.t.text('common.recovery.adjust-materials');
  return '';
}
const STABLE_TEXT_KEY = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/;
function statusFallbackText(status) {
  if (status === 400) return globalThis.t.text('common.error.invalid');
  if (status === 401 || status === 403) return globalThis.t.text('common.error.forbidden');
  if (status === 404) return globalThis.t.text('common.error.endpoint-not-found');
  if (status === 405) return globalThis.t.text('common.error.method-not-allowed');
  if (status === 408 || status === 504) return globalThis.t.text('common.error.timeout');
  if (status === 409) return globalThis.t.text('workbench.local-collab.continuity.conflict');
  if (status === 413) return globalThis.t.text('common.error.too-large');
  if (status === 429) return globalThis.t.text('common.error.rate-limited');
  return globalThis.t.text('common.error.unavailable');
}
function errorWords(error) {
  const { status, textKey, textArgs, localizedError, callId, recovery } = error ?? {};
  let message = '';
  if (typeof textKey === 'string' && STABLE_TEXT_KEY.test(textKey)) {
    if (Object.hasOwn(messages, textKey)) message = fillMessage(messages[textKey], textArgs);
    else if (typeof localizedError === 'string' && localizedError) message = localizedError;
  }
  if (!message) message = statusFallbackText(status);
  const parts = [message];
  const hint = typeof recovery === 'string' ? recoveryText(recovery) : '';
  if (hint) parts.push(hint);
  if (typeof callId === 'string' && callId) parts.push(globalThis.t.text('common.request-client.diagnostic-id-id', { id: callId.slice(0, 8) }));
  return parts.join(' ');
}
async function api(path, body) {
  const headers = {};
  if (document.documentElement.lang) headers['accept-language'] = document.documentElement.lang;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch('/continuity/api' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.ok) return response.json();
  const value = await response.json().catch(() => null);
  const error = new Error();
  error.code = value?.code;
  error.status = response.status;
  error.textKey = typeof value?.text_key === 'string' ? value.text_key : undefined;
  error.textArgs = value?.text_args && typeof value.text_args === 'object' ? value.text_args : undefined;
  error.localizedError = typeof value?.error === 'string' && value.error ? value.error : undefined;
  error.callId = typeof value?.call_id === 'string' && value.call_id ? value.call_id : (typeof value?.request_id === 'string' && value.request_id ? value.request_id : undefined);
  error.recovery = typeof value?.recovery === 'string' && value.recovery ? value.recovery : undefined;
  throw error;
}
function key() { return 'molis-continuity:' + session.member.id; }
function pending() { try { return JSON.parse(localStorage.getItem(key()) || '[]'); } catch { return []; } }
function savePending(list) { localStorage.setItem(key(), JSON.stringify(list)); }
function clearPrivate() {
  identityEpoch++; viewEpoch++; stream?.close(); stream = null;
  $('generated-code').textContent = ''; $('code-panel').hidden = true;
  for (const k of Object.keys(localStorage)) if (k.startsWith('molis-continuity:')) localStorage.removeItem(k);
  session = null; state = null; current = null;
  for (const id of ['identity', 'projects', 'devices', 'project-title']) $(id).replaceChildren();
  $('items').replaceChildren(); $('artifacts').replaceChildren(); $('members').replaceChildren();
  $('workspace').hidden = true; $('login').hidden = false;
}
function render() {
  const s = state;
  $('scope').hidden = preview;
  for (const button of $('projects').querySelectorAll('[data-project]')) {
    if (button.dataset.project === current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('workspace').hidden = false; $('login').hidden = true; $('project-title').textContent = s.project.title;
  $('sync-state').textContent = preview
    ? globalThis.t.text('workbench.local-collab.continuity.preview')
    : globalThis.t.text('workbench.local-collab.continuity.synced', { time: new Intl.DateTimeFormat(intlLocale, { hour: '2-digit', minute: '2-digit' }).format(new Date()) });
  $('team').hidden = s.project.role !== 'owner'; $('export').disabled = preview;
  $('items').innerHTML = s.items.map(g => {
    const draft = pending().find(p => p.project_id === current && p.item_id === g.item_id);
    const pendingAction = draft
      ? draft.conflict
        ? `<button data-retry="${escape(draft.command_id)}">${escape(globalThis.t.text('workbench.local-collab.continuity.resubmit'))}</button>`
        : draft.conflict === false
          ? `<button data-check-latest="${escape(draft.command_id)}">${escape(globalThis.t.text('workbench.local-collab.continuity.check-latest'))}</button>`
          : `<button data-retry="${escape(draft.command_id)}">${escape(globalThis.t.text('workbench.local-collab.continuity.retry'))}</button>`
      : '';
    return `<section class="work-item" data-item="${escape(g.item_id)}"><div class="work-item-top"><h3>${escape(g.title)}</h3><span class="status">${escape(({
      open: globalThis.t.text('workbench.local-collab.continuity.open'),
      completed: globalThis.t.text('workbench.local-collab.continuity.completed'),
      cancelled: globalThis.t.text('workbench.local-collab.continuity.cancelled'),
    })[g.status] || globalThis.t.text('workbench.local-collab.continuity.waiting'))}</span></div><p class="muted">${escape(g.outcome)}</p><p class="progress">${escape(g.summary || globalThis.t.text('workbench.local-collab.continuity.no-progress'))}</p><p class="next">${escape(globalThis.t.text('workbench.local-collab.continuity.next-line', {
      actor: g.next_actor || globalThis.t.text('workbench.local-collab.continuity.unassigned'),
      step: g.next_step || globalThis.t.text('workbench.local-collab.continuity.no-next'),
    }))}</p>${draft ? `<div class="pending"><p>${escape(draft.conflict
      ? globalThis.t.text('workbench.local-collab.continuity.conflict')
      : draft.conflict === false
        ? globalThis.t.text('workbench.local-collab.continuity.unconfirmed')
        : globalThis.t.text('workbench.local-collab.continuity.pending'))}</p><p>${escape(draft.summary)}</p><div class="actions">${pendingAction}<button class="quiet" data-discard="${escape(draft.command_id)}">${escape(globalThis.t.text('workbench.local-collab.continuity.discard'))}</button></div></div>` : ''}${s.project.role !== 'viewer' && g.can_record && !draft ? `<details><summary>${escape(globalThis.t.text('workbench.local-collab.continuity.record'))}</summary><form data-progress="${escape(g.item_id)}"><label>${escape(globalThis.t.text('workbench.local-collab.continuity.progress'))}<textarea name="summary" required placeholder="${escape(globalThis.t.text('workbench.local-collab.continuity.progress-hint'))}"></textarea></label><label>${escape(globalThis.t.text('workbench.local-collab.continuity.next-step'))}<input name="next_step" placeholder="${escape(globalThis.t.text('workbench.local-collab.continuity.next-hint'))}"></label><label>${escape(globalThis.t.text('workbench.local-collab.continuity.actor'))}<input name="next_actor" value="${escape(g.next_actor || session.member.display_name)}"></label><div class="actions"><button type="submit">${escape(globalThis.t.text('workbench.local-collab.continuity.save'))}</button>${preview ? '<span class="muted">' + escape(globalThis.t.text('workbench.local-collab.continuity.sync-hint')) + '</span>' : ''}</div></form></details>` : ''}</section>`;
  }).join('');
  $('artifacts').innerHTML = s.artifacts.length
    ? s.artifacts.map(a => `<details class="artifact"><summary><span class="artifact-title">${escape(a.title)}</span> <span class="muted">${escape(globalThis.t.text('workbench.local-collab.continuity.version', { version: a.version }))}</span></summary><p class="muted">${escape(a.availability === 'available' ? globalThis.t.text('workbench.local-collab.continuity.available') : globalThis.t.text('workbench.local-collab.continuity.source-offline'))}</p><pre>${escape(a.content || globalThis.t.text('workbench.local-collab.continuity.plugin-required'))}</pre></details>`).join('')
    : `<p class="muted">${escape(globalThis.t.text('workbench.local-collab.continuity.no-artifacts'))}</p>`;
  $('members').innerHTML = s.members.map(m => `<div class="member"><span class="member-name">${escape(m.display_name)} <span class="muted">${escape(({
    owner: globalThis.t.text('workbench.local-collab.continuity.owner'),
    editor: globalThis.t.text('workbench.local-collab.continuity.editor'),
    viewer: globalThis.t.text('workbench.local-collab.continuity.viewer'),
  })[m.role] || '')}</span></span>${m.role !== 'owner' ? `<button class="quiet danger" data-revoke="${escape(m.id)}">${escape(globalThis.t.text('workbench.local-collab.continuity.revoke'))}</button>` : ''}</div>`).join('');
}
async function loadProject(id) {
  const identity = identityEpoch, view = ++viewEpoch;
  notice(''); $('sync-state').textContent = globalThis.t.text('workbench.local-collab.continuity.loading');
  try {
    const next = preview ? structuredClone(demo) : await api('/projects/' + encodeURIComponent(id));
    if (identity !== identityEpoch || view !== viewEpoch) return;
    state = next; current = next.project.id; render(); watch(current);
  } catch (error) {
    if (identity !== identityEpoch || view !== viewEpoch) return;
    if ([401, 403].includes(error.status)) { clearPrivate(); notice(globalThis.t.text('workbench.local-collab.continuity.access-expired'), true); }
    else { $('sync-state').textContent = globalThis.t.text('workbench.local-collab.continuity.stale'); notice(errorWords(error), true); }
  }
}
async function start() {
  let identity = ++identityEpoch; viewEpoch++; stream?.close(); stream = null;
  try {
    const next = preview ? { member: { id: 'owner', display_name: demoMember }, projects: [demo.project], devices: [] } : await api('/session');
    if (identity !== identityEpoch) return;
    if (session?.member && session.member.id !== next.member?.id) { clearPrivate(); identity = identityEpoch; }
    session = next;
    if (!session.member) { clearPrivate(); return; }
    savePending(pending().filter(p => session.projects.some(project => project.id === p.project_id)));
    $('identity').textContent = session.member.display_name;
    $('projects').innerHTML = session.projects.map(p => `<button class="quiet" data-project="${escape(p.id)}">${escape(p.title)}</button>`).join('');
    $('devices').innerHTML = session.devices.map(d => `<div class="member"><span>${escape(d.current ? globalThis.t.text('workbench.local-collab.continuity.device-current', { label: d.label }) : d.label)}</span>${!d.current ? `<button class="quiet danger" data-device="${escape(d.id)}">${escape(globalThis.t.text('workbench.local-collab.continuity.disconnect'))}</button>` : ''}</div>`).join('');
    $('empty').hidden = session.projects.length > 0;
    if (session.projects.length) await loadProject(current && session.projects.some(p => p.id === current) ? current : session.projects[0].id);
    else {
      stream?.close(); stream = null; $('generated-code').textContent = ''; $('code-panel').hidden = true;
      $('members').replaceChildren(); $('workspace').hidden = false; $('login').hidden = true;
      $('project-title').textContent = globalThis.t.text('workbench.local-collab.continuity.waiting-project');
      $('items').replaceChildren(); $('artifacts').replaceChildren(); $('team').hidden = true; $('export').disabled = true;
    }
  } catch (error) {
    if (identity !== identityEpoch) return;
    notice(errorWords(error), true); $('login').hidden = false;
  }
}
async function send(command) {
  const identity = identityEpoch, view = viewEpoch;
  try {
    if (preview) {
      demo.items[0].summary = command.summary; demo.items[0].next_step = command.next_step;
      demo.items[0].next_actor = command.next_actor; demo.items[0].cursor++;
    } else await api('/projects/' + encodeURIComponent(command.project_id) + '/progress', Object.fromEntries(['command_id', 'project_id', 'item_id', 'cursor', 'revision', 'summary', 'next_step', 'next_actor'].map(k => [k, command[k]])));
    if (identity !== identityEpoch) return;
    savePending(pending().filter(p => p.command_id !== command.command_id));
    if (view !== viewEpoch) return;
    await loadProject(command.project_id);
    if (identity !== identityEpoch || current !== command.project_id) return;
    notice(preview ? globalThis.t.text('workbench.local-collab.continuity.demo-saved') : globalThis.t.text('workbench.local-collab.continuity.saved'));
  } catch (error) {
    if (identity !== identityEpoch) return;
    if ([401, 403].includes(error.status) && error.code !== 'im.continuity.item_denied') { clearPrivate(); notice(globalThis.t.text('workbench.local-collab.continuity.revoked-update'), true); return; }
    command.conflict = error.status === 409;
    savePending(pending().map(p => p.command_id === command.command_id ? command : p));
    if (view !== viewEpoch) return;
    if (command.conflict) await loadProject(command.project_id);
    else if (state) render();
    if (identity === identityEpoch && current === command.project_id) {
      notice(command.conflict ? globalThis.t.text('workbench.local-collab.continuity.conflict') : error.status ? errorWords(error) : globalThis.t.text('workbench.local-collab.continuity.unconfirmed'), true);
    }
  }
}
document.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const identity = identityEpoch, view = viewEpoch;
  const button = form.querySelector('button[type=submit]');
  if (button) button.disabled = true;
  try {
    if (form.id === 'login-form') {
      await api('/connect', { code: $('code').value, display_name: $('name').value, device_label: $('device-name').value });
      if (identity !== identityEpoch) return;
      $('code').value = ''; await start();
    } else if (form.dataset.progress) {
      const item = state.items.find(g => g.item_id === form.dataset.progress);
      const data = new FormData(form);
      const command = { command_id: crypto.randomUUID(), project_id: current, item_id: item.item_id, cursor: item.cursor, revision: item.revision, summary: data.get('summary'), next_step: data.get('next_step'), next_actor: data.get('next_actor') };
      savePending([...pending(), command]);
      await send(command);
    } else if (form.id === 'invite-form') {
      const value = await api('/projects/' + encodeURIComponent(current) + '/invite', { role: $('role').value });
      if (identity === identityEpoch && view === viewEpoch) {
        showCode(
          globalThis.t.text('workbench.local-collab.continuity.invitation'),
          value,
          globalThis.t.text('workbench.local-collab.continuity.invite-help', { expiry: formatExpiry(value.expires_at) }),
        );
      }
    }
  } catch (error) {
    notice(errorWords(error), true);
  } finally {
    if (button) button.disabled = false;
  }
});
function formatExpiry(timestamp) {
  return new Intl.DateTimeFormat(intlLocale, { dateStyle: 'short', timeStyle: 'short' }).format(timestamp);
}
function showCode(title, value, explanation) {
  $('code-title').textContent = title;
  $('generated-code').textContent = value.code;
  $('code-explanation').textContent = explanation;
  $('code-panel').hidden = false;
  $('code-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const identity = identityEpoch, view = viewEpoch;
  try {
    if (button.dataset.project) await loadProject(button.dataset.project);
    if (button.dataset.revoke) {
      await api('/projects/' + encodeURIComponent(current) + '/revoke', { member_id: button.dataset.revoke });
      if (identity === identityEpoch && view === viewEpoch) await loadProject(current);
    }
    if (button.dataset.device) {
      await api('/devices/revoke', { device_id: button.dataset.device });
      if (identity === identityEpoch) await start();
    }
    if (button.dataset.discard) { savePending(pending().filter(p => p.command_id !== button.dataset.discard)); render(); }
    if (button.dataset.checkLatest && current) await loadProject(current);
    if (button.dataset.retry) {
      let draft = pending().find(p => p.command_id === button.dataset.retry);
      if (draft?.conflict) {
        const latest = state.items.find(g => g.item_id === draft.item_id);
        const old = draft.command_id;
        draft = { ...draft, command_id: crypto.randomUUID(), cursor: latest.cursor, revision: latest.revision };
        delete draft.conflict;
        savePending(pending().map(p => p.command_id === old ? draft : p));
      }
      if (draft) await send(draft);
    }
    if (button.id === 'refresh') await start();
    if (button.id === 'pair') {
      const value = await api('/pair', {});
      if (identity === identityEpoch) {
        showCode(
          globalThis.t.text('workbench.local-collab.continuity.pair'),
          value,
          globalThis.t.text('workbench.local-collab.continuity.pair-help', { expiry: formatExpiry(value.expires_at) }),
        );
      }
    }
    if (button.id === 'close-code') $('code-panel').hidden = true;
    if (button.id === 'logout') { const request = api('/logout', {}); clearPrivate(); await request; }
    if (button.id === 'export') {
      const bundle = await api('/projects/' + encodeURIComponent(current) + '/assets');
      if (identity !== identityEpoch || view !== viewEpoch) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = 'molis-work-assets.json'; a.click(); URL.revokeObjectURL(url);
      noticeLines([
        globalThis.t.text('workbench.local-collab.continuity.export-saved'),
        globalThis.t.text('workbench.local-collab.continuity.export-scope'),
        ...bundle.artifacts.filter(v => v.content.kind === 'unavailable').map(v => leftOutText(v.content.reason, v.title, v.version)),
      ]);
    }
  } catch (error) {
    notice(errorWords(error), true);
  }
});
// Never auto-replay unconfirmed (conflict === false) updates on reconnect: refresh state and let the person verify first.
window.addEventListener('online', async () => { await start(); });
window.addEventListener('offline', () => notice(globalThis.t.text('workbench.local-collab.continuity.offline'), true));
start();

function watch(id) {
  if (preview || stream?.projectId === id) return;
  stream?.close();
  const source = new EventSource('/continuity/api/projects/' + encodeURIComponent(id) + '/events'), identity = identityEpoch;
  stream = source; source.projectId = id;
  const active = () => stream === source && identity === identityEpoch && current === id;
  source.addEventListener('revoked', () => { if (!active()) return; clearPrivate(); notice(globalThis.t.text('workbench.local-collab.continuity.revoked'), true); });
  source.addEventListener('change', () => { if (!active()) return; if (document.activeElement?.matches('input,textarea')) notice(globalThis.t.text('workbench.local-collab.continuity.changed')); else loadProject(id); });
  source.addEventListener('error', async () => {
    if (!active()) return;
    try { await api('/projects/' + encodeURIComponent(id)); }
    catch (error) {
      if (!active()) return;
      if ([401, 403].includes(error.status)) { clearPrivate(); notice(globalThis.t.text('workbench.local-collab.continuity.expired'), true); }
      else notice(error.status ? errorWords(error) : globalThis.t.text('workbench.local-collab.continuity.reconnect'), true);
    }
  });
}
