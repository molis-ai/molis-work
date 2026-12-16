import { openPageDialog } from './page-dialog.js';
import { subscribeShellEvents } from './shell-event-stream.js';

interface Entry { id: string; text: string; publisherUserId: string; reviewedBy: string | null }
interface Page {
  pending: {clientId: string; text: string}[];
  entries: Entry[]; removed: string[]; cursor: number; hasMore: boolean;
  canManage: boolean; viewerUserId: string; teamId: string;
}

export function teamMemoryPanel(teamId: string, name: string, readOnly: boolean, signal: AbortSignal) {
  const t = globalThis.t.text;
  const panel = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = t('workbench.team-memory.title');
  const list = document.createElement('ul');
  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  panel.append(summary, feedback, list);
  const entries = new Map<string, Entry>();
  let cursor = 0, generation = 0, reading = false, refreshAgain = false;
  const draft = document.createElement('textarea');
  let publish: HTMLButtonElement | undefined;
  let sending: {clientId: string; text: string} | undefined;
  let edit: {id: string; controller: AbortController} | undefined;
  const clear = () => {
    if (publish) publish.hidden = true;
    generation++; cursor = 0; entries.clear(); list.replaceChildren(); edit?.controller.abort();
  };
  const report = (error: unknown) => {
    const fallback = error && typeof error === 'object' && 'code' in error && error.code === 'TEAM_PUBLICATION_CHANGED'
      ? t('workbench.team-memory.changed') : t('workbench.spaces.unavailable');
    molisWorkRequest.show(feedback, error, fallback);
  };
  const write = async (action: string, data: object) => {
    try {
      await molisWorkRequest('/api/team-memory/' + action, {method:'POST', signal, body:{teamId, ...data}});
    } finally {
      if (!signal.aborted) await refresh();
    }
  };
  const button = (label: string, click: () => Promise<void>) => {
    const el = document.createElement('button');
    el.type = 'button'; el.className = 'mw-btn mw-btn--secondary'; el.textContent = t(label);
    el.addEventListener('click', async () => {
      if (el.disabled || signal.aborted) return;
      el.disabled = true;
      try { await click(); } catch (error) { if (!signal.aborted) report(error); }
      finally { el.disabled = false; }
    });
    return el;
  };
  const paint = (page: Page) => {
    const fragment = document.createDocumentFragment();
    if (publish) {
      publish.hidden = false;
      publish.textContent = t(page.pending.length ? 'workbench.team-memory.separate' : 'workbench.team-memory.publish');
    }
    for (const row of page.pending) {
      const item = document.createElement('li'), text = document.createElement('p'), state = document.createElement('small');
      text.textContent = row.text;
      state.textContent = t('workbench.team-memory.pending');
      item.append(text, state);
      if (!readOnly) item.append(button('workbench.team-memory.retry', () => write('retry', {clientId:row.clientId})));
      fragment.append(item);
      if (row.clientId === sending?.clientId && draft.value.trim() === sending.text) draft.value = '';
    }
    for (const row of entries.values()) {
      const item = document.createElement('li'), text = document.createElement('p');
      text.textContent = row.text;
      const by = document.createElement('small');
      by.textContent = row.publisherUserId + (row.reviewedBy ? ' · ' + t('workbench.team-memory.reviewed', {name:row.reviewedBy}) : '');
      item.append(text, by);
      if (row.publisherUserId === page.viewerUserId) item.append(button('workbench.team-memory.retract', () => write('retract', {id:row.id})));
      if (page.canManage) {
        if (!row.reviewedBy) item.append(button('workbench.team-memory.review', () => write('review', {id:row.id})));
        item.append(button('workbench.settings-memory.edit', async () => {
          edit = { id: row.id, controller: new AbortController() };
          const value = await openPageDialog({title:t('workbench.settings-memory.edit')}, {initial:row.text, signal:AbortSignal.any([signal, edit.controller.signal])});
          edit = undefined;
          if (typeof value === 'string' && value.trim()) await write('edit', {id:row.id, text:value.trim()});
        }));
        item.append(button('workbench.team-memory.unpublish', () => write('unpublish', {id:row.id})));
      }
      fragment.append(item);
    }
    list.replaceChildren(fragment);
  };
  async function refresh() {
    if (!panel.open || signal.aborted || document.hidden) return;
    if (reading) { refreshAgain = true; return; }
    const started = generation;
    reading = true;
    try {
      let page: Page;
      do {
        const query = new URLSearchParams({teamId, after:String(cursor)});
        page = await molisWorkRequest<Page>('/api/team-memory?' + query, {signal});
        if (started !== generation || signal.aborted || !panel.open || document.hidden) return;
        if (page.teamId !== teamId) throw new Error(t('workbench.spaces.unavailable'));
        for (const id of page.removed) { entries.delete(id); if (edit?.id === id) edit.controller.abort(); }
        for (const entry of page.entries) entries.set(entry.id, entry);
        cursor = page.cursor;
      } while (page.hasMore);
      feedback.textContent = ''; paint(page);
    } catch (error) {
      clear(); if (!signal.aborted) report(error);
    } finally {
      reading = false;
      if (refreshAgain) { refreshAgain = false; void refresh(); }
    }
  }
  if (!readOnly) {
    draft.className = 'mw-input';
    draft.setAttribute('aria-label', t('workbench.team-memory.title'));
    publish = button('workbench.team-memory.publish', async () => {
      const text = draft.value.trim();
      if (!text) { draft.focus(); return; }
      if (await openPageDialog({title:t('workbench.team-memory.confirm', {name}),
        body:t('workbench.team-memory.preview', {text}),
        confirmLabel:t('workbench.team-memory.publish')}, {signal}) !== true) return;
      // Only a new explicit confirmation mints an identity. Recovery always selects a saved intent by id.
      sending = {clientId:crypto.randomUUID(), text};
      await write('publish', {...sending,confirmed:true});
      if (draft.value.trim() === text) draft.value = '';
      sending = undefined;
    });
    publish.hidden = true;
    panel.append(draft, publish);
  }
  let events: ReturnType<typeof subscribeShellEvents> | undefined, poll: number | undefined;
  const stop = () => { events?.close(); events = undefined; window.clearInterval(poll); clear(); };
  panel.addEventListener('toggle', () => {
    stop();
    if (!panel.open || signal.aborted) return;
    void refresh();
    events = subscribeShellEvents({frame(event) { if ((event.kind === 'platform' && event.topic === 'sync') || event.kind === 'reset') void refresh(); }});
    poll = window.setInterval(() => void refresh(), 5000);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); else void refresh(); }, {signal});
  window.addEventListener('offline', clear, {signal});
  signal.addEventListener('abort', stop, {once:true});
  return panel;
}
