import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codeRootFile, contextFileSkip, contextSkipRuleName } from "@molis-ai/molis-work-contracts/services/materials"; import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { accountCachePrefix, pageSessionScope } from "../account-cache-key.js";
import { CONTEXT_ONBOARDING_BLANK_NAME_PART } from "./context-onboarding-blank-name.js"; import { CONTEXT_ONBOARDING_RECOVERY_PART } from "./context-onboarding-recovery.js"; import { CONTEXT_ONBOARDING_TAKE_PART } from "./context-onboarding-take.js"; import { CONTEXT_ONBOARDING_SESSIONS_PART } from "./context-onboarding-sessions.js"; import { CONTEXT_ONBOARDING_WELCOME_PART } from "./context-onboarding-welcome.js";
import { isSkippedFolder, materialFileRules } from "@molis-ai/molis-work-contracts/services/materials";
// The arrival frame draws the existing Home journey: sources, scope, reading and naming.
// Providers own authorization; the Host owns the ids and phases under /api/onboarding/context.
export const CONTEXT_ONBOARDING_CLIENT = String.raw`
(() => {
  const arrival = window.molisArrival;
  const frame = document.querySelector('.arrival'), app = document.getElementById('cx-app'), dialog = document.getElementById('cx-dialog'), bar = document.querySelector('.arrival-bar');
  if (!frame || !app || !dialog || !bar || !arrival) return;
  const readText = globalThis.t.text, esc = ${escapeHtml};
  const glyph = name => '<svg aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
  const desktop = document.documentElement.dataset.nativeDesktop === 'true';
  const native = Boolean(globalThis.__TAURI__?.core?.invoke);
  const firstRun = document.body.dataset.onboardingMode === 'first_run';
  const directories = ['downloads','documents','desktop','custom'];
  const materialFileRules = ${JSON.stringify(materialFileRules)};
  const isSkippedFolder = ${isSkippedFolder.toString()}, contextFileSkip = ${contextFileSkip.toString()}, contextSkipRuleName = ${contextSkipRuleName.toString()}, codeRootFile = ${codeRootFile.toString()}, objectLinkAt = ${objectLinkAt.toString()}, accountCachePrefix = ${accountCachePrefix.toString()}, pageSessionScope = ${pageSessionScope.toString()};
  const kinds = [...(native?directories:['directory']),'files','browser','mail','chat','sessions'];
  const names = {downloads:"workbench.context-onboarding.downloads",documents:"workbench.context-onboarding.documents",desktop:"workbench.context-onboarding.desktop",custom:"workbench.context-onboarding.another-folder",files:"workbench.context-onboarding.pick-files",directory:"workbench.context-onboarding.folder-materials",sessions:"workbench.context-onboarding.sessions",browser:"workbench.context-onboarding.browser-content",mail:"workbench.context-onboarding.work-email",chat:"workbench.context-onboarding.chat-history"};
  const sourceName = kind => readText(names[kind]);
  const sourceIcons = {downloads:'folder',documents:'folder',desktop:'folder',custom:'folder',files:'file',directory:'folder',browser:'globe',mail:'mail',chat:'message',sessions:'history'};
  const folderIcons = {downloads:'download',documents:'note',desktop:'frame',custom:'folder-open'};
  const grants = {}, uploads = new Map();
  let preparing = '', readingLocal = '', uploading = null, counting = null, reviewFiles = false, folded = new Set();
  const invoke = (command,args) => globalThis.__TAURI__.core.invoke(command,args);
  const directory = s => directories.includes(s.kind);
  const size = bytes => bytes < 1000 ? Math.max(1, Math.round(bytes)) + ' B' : bytes < 1000000 ? Math.max(1, Math.round(bytes/1000)) + ' KB' : bytes < 1e9 ? (bytes/1000000).toFixed(1) + ' MB' : (bytes/1e9).toFixed(1) + ' GB';
  const amount = bytes => bytes ? size(bytes) : '0 B';
  // How long the rest of a phase may take, from the calls it has made: said once one has finished, never guessed before.
  const remaining = (left, timing) => { if (!timing?.calls) return globalThis.t.text("workbench.context-onboarding.estimating-time-left"); const minutes = Math.ceil(left * timing.ms / timing.calls / 60000); return minutes <= 1 ? globalThis.t.text("workbench.context-onboarding.under-minute-left") : minutes < 60 ? globalThis.t.text("workbench.context-onboarding.about-n-min-left", {n:minutes}) : globalThis.t.text("workbench.context-onboarding.about-h-h-m-min-left", {h:Math.floor(minutes / 60), m:minutes % 60}); };
  const included = s => (s.metadata?.files||[]).filter(f=>!(s.excluded||[]).some(p=>f.path===p||f.path.startsWith(p+'/')));
  let config = {}, journey = null, expanded = null, busy = false, error = '', blank = false, materialsOnly = false, editing = false, timer = 0, inputTimer = 0, authTimer = 0, pollGen = 0, authGen = 0, opener = null, takeNotice = '';
  const stopPolling = () => { pollGen += 1; authGen += 1; clearTimeout(timer); clearTimeout(authTimer); timer = 0; authTimer = 0; };
  let saveQueue = Promise.resolve();
  const api = (path, body) => molisWorkRequest(path, {body, fallback:globalThis.t.text("workbench.context-onboarding.request-failed-try-again")});
  const failureText = value => typeof value==='string' ? value : molisWorkRequest.text(value);
  const keepFailure = err => err && typeof err==='object' && 'callId' in err ? err : String(err?.message||err);
  const endpoint = suffix => contextPath+'/'+journey.id+(suffix?'/'+suffix:'');
  const source = kind => journey.sources.find(s => s.kind === kind);
  const mailboxes = () => config.mailboxes || [];
  const mailProvider = s => {
    const list = mailboxes();
    if (s?.service_id) return list.find(m => m.service_id === s.service_id);
    if (s?.connection_id) return list.find(m => m.connections.some(c => c.connection_id === s.connection_id));
    const connected = list.filter(m => m.connections.some(c => c.state === 'connected'));
    return connected.length === 1 ? connected[0] : list.length === 1 ? list[0] : null;
  };
  const mailConnections = s => (mailProvider(s)?.connections || []).filter(c => c.state === 'connected');
  const mailConfigured = s => Boolean(mailProvider(s)?.configured);
  const mailTitle = s => mailProvider(s)?.title || readText("workbench.context-onboarding.work-email");
  const mailAccountTitle = s => mailProvider(s)?.account_title || mailTitle(s);
  const mailUnavailable = () => { const s = source('mail'); return !mailConfigured(s) && !mailConnections(s).length && !mailboxes().some(m => m.configured || (m.connections || []).some(c => c.state === 'connected')); };
${CONTEXT_ONBOARDING_SESSIONS_PART}
  const stagedReady = s => included(s).length > 0 && included(s).every(f => Boolean(s.staged_digests?.[f.path]));
  const ready = s => s.references?.length || s.held_secrets?.length ? true : directory(s) ? native && grants[s.kind]?.state==='ready' : s.kind==='sessions' ? Boolean(existing() && sessionsState?.allowed && sessionsState.readable > 0) : s.kind==='mail' ? Boolean(s.connection_id && mailConnections(s).some(c=>c.connection_id===s.connection_id)) : s.kind==='browser' ? Boolean(s.text?.trim()) : Boolean(s.files?.length||uploads.has(s.kind)||stagedReady(s));
  const readable = () => picked().filter(ready);
  const sourceStatus = s => readText(s.references?.length ? "workbench.context-onboarding.staged" : directory(s) ? (grants[s.kind]?.state==='ready'?"workbench.context-onboarding.authorized":grants[s.kind]?.state==='unavailable'?"workbench.context-onboarding.reauthorization-required":"workbench.context-onboarding.awaiting-authorization") : ready(s)?"workbench.context-onboarding.added":s.kind==='mail'?(mailConfigured(s)?"workbench.context-onboarding.awaiting-connection":"workbench.context-onboarding.unavailable-now"):"workbench.context-onboarding.awaiting-material");
  const startLabel = () => busy ? (counting && !counting.saving ? (counting.nativeDir ? globalThis.t.text("workbench.context-onboarding.counting-folder-progress", {done:counting.done, kept:counting.kept, size:size(counting.bytes)}) : globalThis.t.text("workbench.context-onboarding.counting-done-total", counting)) : preparing?readText("workbench.context-onboarding.preparing"):uploading?globalThis.t.text("workbench.context-onboarding.uploading-k-n", uploading):readingLocal?readText("workbench.context-onboarding.reading-now"):readText("workbench.context-onboarding.saving")) : readText("workbench.context-onboarding.confirm-scope");
  /* ───────── Markup: the design system's parts, drawn in the browser (same classes as primitives/*.ts) ───────── */
  const recParts = globalThis.molisRecoveryParts;
  const attrs = map => Object.keys(map || {}).filter(k => map[k] !== undefined && map[k] !== null && map[k] !== false).map(k => map[k] === true ? ' ' + k : ' ' + k + '="' + esc(map[k]) + '"').join('');
  // md is the default height, left to the button so it follows the person's density.
  const btn = o => '<button type="' + (o.type || 'button') + '" class="mw-btn mw-btn--' + (o.variant || 'secondary') + (o.size && o.size !== 'md' ? ' mw-btn--' + o.size : '') + (o.cls ? ' ' + o.cls : '') + '" data-slot="button"' + (o.disabled ? ' disabled' : '') + attrs(o.attrs) + '>' + (o.icon ? glyph(o.icon) : '') + '<span data-slot="button-label">' + esc(o.label) + '</span>' + (o.key ? '<kbd class="mw-btn__key" aria-hidden="true">' + esc(o.key) + '</kbd>' : '') + '</button>';
  const choice = o => '<button type="button" class="mw-choice" data-slot="choice" aria-pressed="' + (o.selected ? 'true' : 'false') + '"' + attrs(o.attrs) + '><span class="mw-choice__label">' + (o.icon ? glyph(o.icon) : '') + esc(o.label) + (o.note ? '<small>' + esc(o.note) + '</small>' : '') + '</span><span class="mw-choice__check" aria-hidden="true">' + glyph('check') + '</span></button>';
  const status = (label, tone, icon, state) => '<span class="mw-status mw-status--' + tone + ' mw-status--plain" data-slot="status"' + (state ? ' data-mw-state="' + state + '"' : '') + '>' + (!state && icon ? glyph(icon) : '') + '<span>' + esc(label) + '</span></span>';
  const steps = (total, current) => '<ol class="mw-steps" data-slot="steps" aria-label="' + esc(globalThis.t.text("workbench.context-onboarding.onboarding-progress")) + '">' + Array.from({length: total}, (_, i) => '<li' + (i === current ? ' aria-current="step"' : '') + (i < current ? ' class="is-done"' : '') + '><span></span></li>').join('') + '</ol>';
  const barStatus = o => '<div class="mw-bar-status" data-slot="bar-status" role="status" aria-live="polite"><span class="mw-bar-status__tile" aria-hidden="true">' + (o.spin ? '<span class="mw-spinner" data-slot="spinner" aria-hidden="true"></span>' : glyph(o.glyph || 'info')) + '</span><span class="mw-bar-status__text"><strong>' + esc(o.title) + '</strong>' + (o.caption ? '<small>' + esc(o.caption) + '</small>' : '') + '</span></div>';
  const dirRow = o => '<button type="button" class="mw-dir-row mw-dir-row--meta directory-list-row' + (o.selected ? ' is-selected' : '') + (o.cls ? ' ' + o.cls : '') + '" data-slot="directory-row" title="' + esc(o.title) + '"' + attrs(o.attrs) + '><span class="mw-dir-row__icon">' + glyph(o.icon) + '</span><span class="mw-dir-row__copy"><span class="mw-dir-row__headline"><strong>' + esc(o.title) + '</strong>' + (o.count === undefined ? '' : '<span class="mw-dir-row__count">' + esc(o.count) + '</span>') + '</span><small>' + esc(o.caption) + '</small></span>' + (o.end || '') + '</button>';
  const note = (text, icon, tone) => recParts.renderNote({ text, icon, tone });
  const kindChip = name => recParts.renderFileKind(name);
  const fileRow = o => '<li class="mw-file-row' + (o.cls ? ' ' + o.cls : '') + '" data-slot="file-row">' + (o.check ? '<label class="mw-file-row__label"><input class="mw-check" type="checkbox"' + (o.check.checked ? ' checked' : '') + attrs(o.check.attrs) + '>' + (o.chip || kindChip(o.name)) + '<span class="mw-file-row__name">' + esc(o.name) + '</span></label>' : '<span class="mw-file-row__label">' + (o.chip || kindChip(o.name)) + '<span class="mw-file-row__name">' + esc(o.name) + '</span></span>') + (o.size ? '<span class="mw-file-row__size" title="' + esc(o.size) + '">' + esc(o.size) + '</span>' : '') + (o.state || '') + (o.detail ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-row__detail" data-slot="button" aria-label="' + esc(o.detail.label) + '" title="' + esc(o.detail.label) + '"' + attrs(o.detail.attrs) + '>' + glyph('note') + '</button>' : '') + (o.remove ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-row__x" data-slot="button" aria-label="' + esc(o.remove.label) + '" title="' + esc(o.remove.label) + '"' + attrs(o.remove.attrs) + '>' + glyph('x') + '</button>' : '') + '</li>';
  // ONB-35: one file's details stay one click away without turning the compact row into a disclosure. The dialog reads
  // only metadata already held by the page (upload/file metadata or the staged reference), never the material body.
  // Time range and refresh stay outside the checkbox label: a button inside the label is the checkbox, so it neither changes the range nor folds the list.
  const fileGroup = o => {
    const pick = (o.check ? '<input class="mw-check" type="checkbox"' + (o.check.checked ? ' checked' : '') + (o.check.mixed ? ' data-mixed' : '') + attrs(o.check.attrs) + '>' : '') + '<span class="mw-file-group__ic">' + glyph(o.icon) + '</span><span class="mw-file-group__text"><strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(o.title) + '</strong>' + (o.caption ? '<small>' + esc(o.caption) + '</small>' : '') + '</span>' + (o.count ? '<span class="mw-file-group__count">' + esc(o.count) + '</span>' : '') + (o.status || '');
    const id = o.attrs && o.attrs['data-group'], open = !id || !folded.has(id);
    const fold = id && (o.rows.length || o.note) ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm" data-fold="' + esc(id) + '" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="' + esc(globalThis.t.text(open ? "workbench.context-onboarding.collapse-group" : "workbench.context-onboarding.expand-group")) + '" style="flex:none">' + glyph(open ? 'chevron-down' : 'chevron-right') + '</button>' : '';
    const remove = o.remove ? '<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-group__x" data-slot="button" aria-label="' + esc(o.remove.label) + '" title="' + esc(o.remove.label) + '"' + attrs(o.remove.attrs) + ' style="flex:none">' + glyph('x') + '</button>' : '';
    const identity = (o.check ? '<label class="mw-file-group__pick" style="display:flex;align-items:center;gap:12px;flex:1;min-width:0;cursor:pointer">' + pick + '</label>' : '<span class="mw-file-group__pick" style="display:flex;align-items:center;gap:12px;flex:1;min-width:0">' + pick + '</span>');
    const tools = o.tools ? '<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px">' + o.tools + '</div>' : '';
    return '<section class="mw-file-group" data-slot="file-group"' + attrs(o.attrs) + '><div class="mw-file-group__head" style="display:flex;flex-direction:column;align-items:stretch;gap:8px"><div style="display:flex;align-items:center;gap:12px;min-width:0">' + identity + fold + remove + '</div>' + tools + '</div>' + (open ? '<ul class="mw-file-list">' + o.rows.join('') + '</ul>' + (o.note ? '<p class="mw-file-group__note">' + esc(o.note) + '</p>' : '') : '') + '</section>';
  };
  const empty = o => '<div class="mw-empty" data-slot="empty"><span class="mw-empty__mark">' + glyph(o.icon) + '</span><h2>' + esc(o.title) + '</h2><p>' + esc(o.body) + '</p>' + (o.action || '') + '</div>';
  const collapsible = (summary, body) => '<details class="mw-collapsible" data-slot="collapsible"><summary>' + esc(summary) + '</summary><div class="mw-collapsible__body">' + body + '</div></details>';
  const progressBar = (value, max, label) => '<div class="mw-progress" data-slot="progress" role="progressbar" aria-valuemin="0" aria-valuemax="' + max + '" aria-valuenow="' + Math.min(value, max) + '" aria-label="' + esc(label) + '"><span style="width:' + (max ? Math.min(100, value / max * 100) : 0) + '%"></span></div>';
  const meter = (value, max, label, text) => '<div class="ob-upload">' + progressBar(value, max, label) + '<small>' + esc(text) + '</small></div>';
  const toggles = (label, items) => '<div class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="' + esc(label) + '">' + items.map(i => '<button type="button" class="mw-toggle' + (i.current ? ' is-current' : '') + '" aria-pressed="' + (i.current ? 'true' : 'false') + '"' + attrs(i.attrs) + '>' + esc(i.label) + '</button>').join('') + '</div>';
  const title = text => '<h1 id="ob-title" tabindex="-1">' + text + '</h1>';
  const question = (text, sub) => '<header class="ob-q">' + title(esc(text)) + (sub ? '<p>' + esc(sub) + '</p>' : '') + '</header>';
  const errorLine = text => '<p class="cx-error" role="alert">' + esc(failureText(text || '')) + '</p>';
  // Every step of the journey is a Welcome step: the question on the left, what it makes on the right.
  const split = (view, left, right, cls) => '<div class="stage-single"><div class="stage-sheet welcome onboard" data-ob-view="' + view + '"><section class="welcome-q ob-left" data-scroll>' + left + '</section><div class="welcome-scene"><section class="ob-right' + (cls ? ' ' + cls : '') + '" data-scroll>' + right + '</section></div></div></div>';
  const stageHead = (heading, meta) => '<header class="ob-stage-head"><h2>' + esc(heading) + '</h2><span>' + meta + '</span></header>';
  /* ───────── Where in the journey ───────── */
  const introKey = 'molis-work:onboarding-intro';
  const readIntro = () => { try { return localStorage.getItem(introKey); } catch { return null; } };
  let introStep = null;
  if (firstRun && readIntro() !== 'done') { let saved = null; try { saved = sessionStorage.getItem(introKey); } catch { /* Ignore unavailable sessionStorage during onboarding intro. */ } introStep = saved === 'appearance' ? 'appearance' : saved === 'language' ? 'language' : 'opening'; }
  const setIntro = next => { introStep = next; try { if (next) sessionStorage.setItem(introKey, next); else { sessionStorage.removeItem(introKey); localStorage.setItem(introKey, 'done'); } } catch { /* Ignore unavailable web storage while persisting onboarding step. */ } };
  const stepLabels = () => firstRun ? ['language','appearance','sources','scope','model','reading','start'] : ['sources','scope','model','reading','start'];
  const stepIndex = step => stepLabels().indexOf(step);
  const stepsBar = step => steps(stepLabels().length, stepIndex(step));
  const exitButton = () => firstRun ? btn({variant:'ghost', size:'lg', label:globalThis.t.text("workbench.context-onboarding.not-now"), cls:'arrival-back', attrs:{id:'cx-exit'}}) : btn({variant:'ghost', size:'lg', icon:'back', label:globalThis.t.text("workbench.context-onboarding.return-project"), cls:'arrival-back', attrs:{id:'cx-exit', 'aria-label':globalThis.t.text("workbench.context-onboarding.return-project")}});
  const primaryText = (label, action, o) => btn({variant:'primary', size:'lg', label, key:'↵', cls:'ob-continue', disabled:o?.disabled, attrs:{'data-action':action, 'aria-keyshortcuts':'Enter', ...(o?.attrs||{})}});
  const primary = (label, action, options) => primaryText(readText(label), action, options);
  // A phone hides the label of a button that has an icon, so it keeps its name.
  const secondary = (label, action, o) => btn({variant:'secondary', size:'lg', icon:o?.icon, label:globalThis.t.text(label), disabled:o?.disabled, attrs:{'data-action':action, ...(o?.icon ? {'aria-label':globalThis.t.text(label)} : {})}});
${CONTEXT_ONBOARDING_WELCOME_PART}
  /* ───────── Sources: add what the project is made from ───────── */
  const sourceRows = () => [
    {id:'folder', kinds: native ? directories : ['directory'], icon:'folder', name:readText("workbench.context-onboarding.folder-materials"), caption: native ? readText("workbench.context-onboarding.folder-materials-native") : readText("workbench.context-onboarding.folder-materials-web")},
    {id:'files', kinds:['files'], icon:'file', name:readText("workbench.context-onboarding.pick-files"), caption:readText("workbench.context-onboarding.file-types")},
    {id:'browser', kinds:['browser'], icon:'globe', name:readText("workbench.context-onboarding.browser-content"), caption:readText("workbench.context-onboarding.browser-source-hint")},
    {id:'chat', kinds:['chat'], icon:'message', name:readText("workbench.context-onboarding.chat-history"), caption:readText("workbench.context-onboarding.chat-source-hint")},
    {id:'mail', kinds:['mail'], icon:'mail', name:mailTitle(source('mail')), caption:''},
    {id:'sessions', kinds:['sessions'], icon:'history', name:readText("workbench.context-onboarding.sessions"), caption:readText(existing() ? "workbench.context-onboarding.sessions-hint" : "workbench.context-onboarding.sessions-hint-new")},
  ];
  const sourcesOf = row => row.kinds.map(kind => source(kind)).filter(Boolean);
  const countOf = s => ((s.references?.length || 0) + (s.held_secrets?.length || 0)) || (s.kind === 'sessions' ? (existing() ? sessionsState?.readable || 0 : 0) : s.kind === 'browser' ? (s.text?.trim() ? 1 : 0) : s.kind === 'mail' ? (ready(s) ? 1 : 0) : (included(s).length || s.files?.length || 0));
  const rowCount = row => sourcesOf(row).filter(s => s.selected && ready(s)).reduce((sum, s) => sum + countOf(s), 0);
  function mailCaption(s = source('mail')) {
    const conns = mailConnections(s), provider = mailAccountTitle(s);
    if (!ready(s) && conns.length) return globalThis.t.text("workbench.context-onboarding.choose-existing-account");
    if (!ready(s) && !mailConfigured(s)) return globalThis.t.text("workbench.context-onboarding.mail-provider-not-set-up", { provider });
    const c = conns.find(c => c.connection_id === s.connection_id);
    return (c ? c.account_label || c.display_name : mailTitle(s)) + ' · ' + globalThis.t.text("workbench.context-onboarding.last-n-n-up-20-emails-no-attachments", {n:s.days || 30});
  }
  // A row that only chooses files opens the system chooser itself: the inputs stay in the page, out of sight.
  const picker = kind => '<input id="cx-upload-' + kind + '" class="mw-sr-only" type="file" multiple tabindex="-1" aria-hidden="true"' + (kind === 'directory' ? ' webkitdirectory directory' : '') + ' data-upload="' + kind + '">';
  const pickerOf = id => id === 'files' || id === 'chat' ? id : id === 'folder' && !native ? 'directory' : '';
  const RANGES = [7, 30, 90, 0];
  const rangeLabel = days => days === 0 ? readText("workbench.context-onboarding.any-time") : readText("workbench.context-onboarding.range-days", { n: days });
  const folderDays = () => {
    const chosen = directories.map(kind => source(kind)).filter(s => s?.selected);
    const rows = chosen.length ? chosen : directories.map(kind => source(kind)).filter(Boolean);
    const first = rows[0] ? (rows[0].days ?? 30) : 30;
    return rows.every(s => (s.days ?? 30) === first) ? first : null;
  };
  function rowConfig(row) {
    if (row.id === 'sessions') return sessionsConfig();
    if (row.id === 'folder') {
      const days = folderDays();
      const shortPath = p => p ? p.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~') : '';
      const place = kind => {
        const s = source(kind), grant = grants[kind], on = Boolean(s?.selected);
        const path = grant?.state === 'ready' ? (grant.path || '') : '';
        const shownPath = shortPath(path);
        const hint = (on && shownPath) || (kind === 'custom' && shownPath) || (grant?.state === 'unavailable' ? globalThis.t.text("workbench.context-onboarding.reauthorization-required") : globalThis.t.text("workbench.context-onboarding.not-chosen-yet"));
        return '<button type="button" class="ob-folder-tile' + (on ? ' is-picked' : '') + '" aria-pressed="' + (on ? 'true' : 'false') + '" data-pick="' + esc(kind) + '" title="' + esc(path || hint) + '">'
          + '<span class="ob-folder-tile__ic" aria-hidden="true">' + glyph(folderIcons[kind] || 'folder') + '</span>'
          + '<span class="ob-folder-tile__copy"><strong>' + esc(globalThis.t.text(names[kind])) + '</strong><small>' + esc(hint) + '</small></span>'
          + '<span class="ob-folder-tile__check" aria-hidden="true">' + glyph('check') + '</span>'
          + '</button>';
      };
      const customChange = grants.custom?.state === 'ready'
        ? '<button type="button" class="ob-cfg-link" data-authorize="custom">' + esc(globalThis.t.text("workbench.context-onboarding.change")) + '</button>'
        : '';
      return '<div class="ob-cfg-block"><div class="ob-cfg-head"><p class="ob-label">' + globalThis.t.text("workbench.context-onboarding.location") + '</p>' + customChange + '</div><div class="ob-picks" role="group" aria-label="' + globalThis.t.text("workbench.context-onboarding.location") + '">' + directories.map(place).join('') + '</div></div>'
        + '<div class="ob-cfg-block"><div class="ob-cfg-head"><p class="ob-label">' + globalThis.t.text("workbench.context-onboarding.time-range") + '</p></div>' + toggles(globalThis.t.text("workbench.context-onboarding.time-range"), RANGES.map(d => ({label:rangeLabel(d), current:days === d, attrs:{'data-range-pick':String(d)}}))) + '</div>';
    }
    if (row.id === 'browser') { const s = source('browser'); return '<div class="ob-cfg-block"><label class="ob-label" for="cx-browser-text">' + globalThis.t.text("workbench.context-onboarding.page-text") + '</label><textarea class="mw-textarea" id="cx-browser-text" rows="3" data-kind="browser" data-field="text" placeholder="' + esc(globalThis.t.text("workbench.context-onboarding.copy-content-need-page-paste-here")) + '">' + esc(s.text || '') + '</textarea></div><div class="ob-cfg-block"><label class="ob-label" for="cx-url">' + globalThis.t.text("workbench.context-onboarding.page-address-optional") + '</label><input type="url" class="mw-input" id="cx-url" data-kind="browser" data-field="url" placeholder="https://" value="' + esc(s.url || '') + '"></div>' + note(globalThis.t.text("workbench.context-onboarding.only-pasted-text-used-other-tabs-history-never"), 'shield'); }
    if (row.id === 'mail') {
      const s = source('mail'), list = mailboxes(), conns = mailConnections(s), provider = mailAccountTitle(s);
      const activeService = mailProvider(s)?.service_id || '';
      const serviceSelect = list.length > 1 || (list.length && !activeService)
        ? '<div class="ob-cfg-block"><label class="ob-label" for="cx-mail-service">' + globalThis.t.text("workbench.context-onboarding.work-email") + '</label><select class="mw-select" data-slot="select" id="cx-mail-service" data-field="service_id" data-kind="mail">' + (activeService ? '' : '<option value="" disabled selected>' + mailTitle(s) + '</option>') + list.map(m => '<option value="' + esc(m.service_id) + '" ' + (m.service_id === activeService ? 'selected' : '') + '>' + esc(m.title) + '</option>').join('') + '</select></div>'
        : '';
      if (!activeService && list.length) return serviceSelect;
      const account = '<div class="ob-cfg-block"><label class="ob-label" for="cx-account">' + globalThis.t.text("workbench.context-onboarding.use-account") + '</label><select class="mw-select" data-slot="select" id="cx-account" data-field="connection_id" data-kind="mail"><option value="">' + (conns.length ? globalThis.t.text("workbench.context-onboarding.choose-existing-account") : globalThis.t.text("workbench.context-onboarding.connect-mail-provider", { provider })) + '</option>' + conns.map(c => '<option value="' + esc(c.connection_id) + '" ' + (c.connection_id === s.connection_id ? 'selected' : '') + '>' + esc(c.account_label || c.display_name) + '</option>').join('') + '</select></div>';
      const days = '<div class="ob-cfg-block"><label class="ob-label" for="cx-days">' + globalThis.t.text("workbench.context-onboarding.time-range-2") + '</label><select class="mw-select" data-slot="select" id="cx-days" data-field="days" data-kind="mail"><option value="7" ' + (s.days === 7 ? 'selected' : '') + '>' + globalThis.t.text("workbench.context-onboarding.last-7-days") + '</option><option value="30" ' + (s.days !== 7 ? 'selected' : '') + '>' + globalThis.t.text("workbench.context-onboarding.last-30-days") + '</option></select></div>';
      return serviceSelect + account + days + note(globalThis.t.text("workbench.context-onboarding.reads-up-20-email-bodies-never-reads-attachments"), 'shield') + (!mailConfigured(s) ? note(globalThis.t.text("workbench.context-onboarding.mail-provider-not-set-up", { provider }), 'circle-alert', 'warning') : '<div class="ob-cfg-actions">' + btn({variant:'secondary', icon:'mail', label:globalThis.t.text(conns.length ? "workbench.context-onboarding.connect-another-mail-provider" : "workbench.context-onboarding.connect-mail-provider", { provider }), attrs:{'data-action':'connect'}}) + '</div>');
    }
    return '';
  }
  // What a row says on its right is what pressing it does, until something is in: then how much.
  function rowWord(row) {
    if (row.id === 'sessions' && sessionsLater()) return readText("workbench.context-onboarding.sessions-later");
    const n = rowCount(row);
    if (n) return globalThis.t.text("workbench.context-onboarding.added-n", {n});
    if (row.id === 'mail' && mailUnavailable()) return globalThis.t.text("workbench.context-onboarding.unavailable-now");
    return row.id === 'folder' && native && directories.some(kind => source(kind)?.selected && grants[kind]?.state === 'unavailable') ? globalThis.t.text("workbench.context-onboarding.reauthorization-required") : globalThis.t.text("workbench.context-onboarding.add");
  }
  // Accordion rows show an optional green count pill + rotating chevron (never a fake "+ 添加");
  // direct file-picker rows show an optional green count pill + the "+ 添加" button; unavailable rows show muted text.
  function rowAct(row) {
    const n = rowCount(row) || (row.id === 'sessions' && sessionsLater() ? 1 : 0);
    const quiet = row.id === 'mail' && mailUnavailable();
    if (quiet) return '<span class="ob-source__end"><span class="ob-source__act is-quiet"><span>' + esc(rowWord(row)) + '</span></span></span>';
    const pill = n ? '<span class="ob-source__act is-added">' + glyph('check') + '<span>' + esc(rowWord(row)) + '</span></span>' : '';
    if (pickerOf(row.id)) {
      const actLabel = n ? globalThis.t.text("workbench.context-onboarding.add") : rowWord(row);
      return '<span class="ob-source__end">' + pill + '<span class="ob-source__act mw-btn mw-btn--secondary mw-btn--sm">' + glyph('plus') + '<span>' + esc(actLabel) + '</span></span></span>';
    }
    return '<span class="ob-source__end">' + pill + '<span class="ob-source__chev" aria-hidden="true">' + glyph('chevron-down') + '</span></span>';
  }
  function sourceList() {
    return '<div class="ob-sources" role="list" aria-label="' + globalThis.t.text("workbench.context-onboarding.choose-material-sources") + '">' + sourceRows().map(row => {
      const unavailable = row.id === 'mail' && mailUnavailable();
      const open = expanded === row.id && !pickerOf(row.id), has = rowCount(row) > 0 || (row.id === 'sessions' && sessionsLater()), own = !pickerOf(row.id) && !unavailable;
      const caption = row.id === 'mail' ? mailCaption() : row.caption;
      return '<div class="ob-source' + (open ? ' is-open' : '') + (has ? ' has-items' : '') + '" role="listitem" data-src="' + row.id + '">' + dirRow({title:row.name, caption:caption, icon:row.icon, end:rowAct(row), selected:open, cls:unavailable ? 'is-unavailable' : '', attrs:{'data-open':row.id, disabled:unavailable, 'aria-expanded':own ? String(open) : null, 'aria-controls':own ? 'cfgp-' + row.id : null}}) + (open ? '<div class="ob-source__cfg" id="cfgp-' + row.id + '">' + rowConfig(row) + '</div>' : '') + '</div>';
    }).join('') + '</div><p class="ob-quiet">' + esc(readText("workbench.context-onboarding.drop-files-here")) + '</p>' + (native ? '' : picker('directory')) + picker('files') + picker('chat');
  }
  const fileCount = s => included(s).length || s.files?.length || 0;
  function groupFor(s) {
    const kind = s.kind, label = kind === 'mail' ? mailTitle(s) : readText(names[kind]), add = {attrs:{'data-group':kind}, remove:{label:readText("workbench.context-onboarding.remove-source", { name: label }), attrs:{'data-remove':kind}}};
    if (!s.metadata && s.references?.length) return fileGroup({...add, icon:sourceIcons[kind], title:label, caption:globalThis.t.text("workbench.context-onboarding.n-n-stored-snapshot-will-be-reused", {n:s.references.length}), rows:[]});
    if (kind === 'sessions') return fileGroup({...add, icon:'history', title:readText(names.sessions), caption:sessionsWhy(), rows:[]});
    if (kind === 'mail') return fileGroup({...add, icon:'mail', title:mailTitle(s), caption:mailCaption(s), rows:[fileRow({name:globalThis.t.text("workbench.context-onboarding.emails-last-n-n", {n:s.days || 30}) + '.eml', size:'≤ 20', chip:kindChip('x.eml')})]});
    if (kind === 'browser') { const bytes = new TextEncoder().encode(s.text || '').length; return fileGroup({...add, icon:'globe', title:globalThis.t.text("workbench.context-onboarding.page-text"), caption:(s.url || globalThis.t.text("workbench.context-onboarding.pasted-text")), rows:[fileRow({name:globalThis.t.text("workbench.context-onboarding.page-text-n-n", {n:globalThis.format.number((s.text || '').length)}) + '.txt', size:size(bytes)})]}); }
    const files = (s.metadata?.files || (s.files || []).map(f => ({path:f.path, size:0}))), listed = included(s).length ? included(s) : files;
    const shown = listed.slice(0, 8), more = listed.length - shown.length;
    const caption = directory(s) ? [grants[kind]?.path || s.path || '', (s.days === 0 ? globalThis.t.text("workbench.context-onboarding.any-time") : globalThis.t.text("workbench.context-onboarding.last-n-n", {n:s.days ?? 30}))].filter(Boolean).join(' · ') : kind === 'directory' ? String(files[0]?.path || '').split('/')[0] : kind === 'chat' ? globalThis.t.text("workbench.context-onboarding.exported-text-records") : '';
    return fileGroup({...add, icon:sourceIcons[kind], title:directory(s) ? globalThis.t.text("workbench.context-onboarding.folder") + ' · ' + globalThis.t.text(names[kind]) : globalThis.t.text(names[kind]), caption, status:directory(s) ? status(globalThis.t.text("workbench.context-onboarding.authorized"), 'done', 'status-done') : '',
      rows:shown.map(f => fileRow({name:f.path, size:f.size ? size(f.size) : '', ...(s.metadata?.files?.some(x => x.path === f.path) ? { detail: { label: globalThis.t.text("workbench.context-onboarding.details"), attrs: { 'data-detail-kind': 'file', 'data-detail-source': s.kind, 'data-detail-index': String(s.metadata.files.findIndex(x => x.path === f.path)) } }, remove: { label: globalThis.t.text("workbench.context-onboarding.remove"), attrs: { 'data-remove-file': s.kind, 'data-remove-path': f.path } } } : {})})), note:[more > 0 ? globalThis.t.text("workbench.context-onboarding.n-more-files-included", {n:more}) : '', s.metadata?.skipped ? globalThis.t.text("workbench.context-onboarding.n-n-left-out-time-type-access", {n:s.metadata.skipped}) : ''].filter(Boolean).join(' ')});
  }
  function materialsPane() {
    const groups = picked().filter(ready);
    const later = sessionsLater()
      ? '<div class="ob-sessions-banner" data-group="sessions"><span class="ob-sessions-banner__lead">' + glyph('history') + '<span>' + esc(readText("workbench.context-onboarding.sessions-new-note")) + '</span></span><button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only mw-btn--sm mw-file-group__x" data-slot="button" data-remove="sessions" aria-label="' + esc(readText("workbench.context-onboarding.remove-source", { name: readText(names.sessions) })) + '" title="' + esc(readText("workbench.context-onboarding.remove-source", { name: readText(names.sessions) })) + '">' + glyph('x') + '</button></div>'
      : '';
    if (!groups.length) return later || '<div class="ob-mini" aria-hidden="true"><div class="ob-mini-surface"><b class="ob-mini-title"></b>' + miniRow('folder',58,40) + miniRow('file',66,34) + miniRow('globe',44,52) + '</div></div><p class="ob-scene-note">' + globalThis.t.text("workbench.context-onboarding.pick-source-its-materials-line-up-here") + '</p>';
    const total = selectionTotal();
    return stageHead(globalThis.t.text("workbench.context-onboarding.bringing"), globalThis.t.text("workbench.context-onboarding.files-count-groups-groups-size-text-not-read", {count:total.count, groups:groups.length, size:size(total.bytes)})) + groups.map(groupFor).join('') + later;
  }
  function resumeNotice() {
    return config.resume && config.resume.id !== journey.id ? '<p class="ob-resume cx-resume">' + glyph('history') + '<span>' + globalThis.t.text("workbench.context-onboarding.have-unfinished-import-last-time") + (config.resume.title ? ' · ' + esc(config.resume.title) : '') + '</span>' + btn({variant:'link', size:'sm', label:globalThis.t.text("workbench.context-onboarding.continue-where-left-off"), attrs:{'data-action':'resume'}}) + '</p>' : '';
  }
  const docState = s => s.error ? 'failed' : s.references?.length ? 'done' : ready(s) ? 'ready' : 'pending';
${CONTEXT_ONBOARDING_RECOVERY_PART}
  function sourcesView() {
    const sceneHref = (existing() ? '/projects/' + encodeURIComponent(journey.project_id) : '') + '/onboarding?scene';
    const total = selectionTotal(), any = picked().filter(ready), pausedDir = pausedNativeDir();
    const countUi = counting && !counting.saving
      ? note(globalThis.t.text("workbench.context-onboarding.counting-chosen-files-they-appear-right-when-count"), 'clock') + (counting.nativeDir ? note(globalThis.t.text("workbench.context-onboarding.counting-folder-progress", {done:counting.done, kept:counting.kept, size:size(counting.bytes)}), 'folder') : meter(counting.done, counting.total, globalThis.t.text("workbench.context-onboarding.count"), globalThis.t.text("workbench.context-onboarding.seen-done-total-keeping-kept-size", {done:counting.done, total:counting.total, kept:counting.kept, size:size(counting.bytes)}))) + '<div class="ob-cfg-actions">' + btn({variant:'secondary', size:'sm', label:readText("workbench.context-onboarding.stop-counting"), attrs:{'data-action':'stop-scan'}}) + '</div>'
      : counting && counting.saving ? note(globalThis.t.text("workbench.context-onboarding.list-large-being-saved"), 'clock')
      : (pausedScan || pausedDir) ? (pausedDir ? note(readText("workbench.context-onboarding.partial-scan-saved-note"), 'info') : '') + '<div class="ob-cfg-actions">' + btn({variant:'secondary', size:'sm', label:readText("workbench.context-onboarding.continue-counting"), attrs:{'data-action':'continue-scan', ...(pausedDir && !pausedScan ? {'data-continue-dir': pausedDir.kind} : {})}}) + '</div>'
      : (partialRestoredKinds.size > 0 || picked().some(s => s.metadata?.truncated && !s.references?.length)) ? note(readText("workbench.context-onboarding.partial-scan-saved-note"), 'info') : '';
    const left = (existing() ? question(readText("workbench.context-onboarding.continue-from-tools"), globalThis.t.text("workbench.context-onboarding.continue-from-tools-sub", {project:journey.project_title || ''})) : question(globalThis.t.text("workbench.context-onboarding.bring-existing-materials"), globalThis.t.text("workbench.context-onboarding.files-pages-chats-become-new-project-s-background"))) + resumeNotice()
      + (journey.summary ? note(readText("workbench.context-onboarding.materials-already-read-kept-starting-again-replaces-current"), 'info') : '')
      + (journey.oauth_status === 'pending' ? '<div class="ob-notice" role="status"><span data-mw-state="reauth" aria-hidden="true"></span>' + '<span>' + globalThis.t.text("workbench.context-onboarding.finish-mail-authorization-browser", { provider: mailAccountTitle(source('mail')) }) + '</span>' + btn({variant:'secondary', size:'sm', label:globalThis.t.text("workbench.context-onboarding.skip-mail-continue", { provider: mailTitle(source('mail')) }), attrs:{'data-action':'skip-auth'}}) + '</div>' : '')
      + errorLine(error) + sourceList() + '<div class="ob-notes">' + countUi + note(globalThis.t.text("workbench.context-onboarding.adding-records-only-names-sizes-text-read-when"), 'shield') + note(globalThis.t.text("workbench.context-onboarding.no-limit-how-many-how-large-large-folder"), 'info') + '</div>';
    return {kind:'onboard', view:'sources', step:'sources', left, right:materialsPane(), rightCls:(any.length || sessionsLater()) ? '' : 'is-empty',
      bar:{start:exitButton() + stepsBar('sources'), center:'<a class="mw-btn mw-btn--ghost" href="' + sceneHref + '">' + esc(readText("workbench.scene.title")) + '</a>', end:(existing() ? '' : secondary("workbench.context-onboarding.skip",'blank')) + primaryText(startLabel(), 'prepare', {disabled:!picked().length || busy})}};
  }
  /* ───────── Scope: the person's last word on what is read ───────── */
  const previewReady = s => ready(s) && (!directory(s)||Boolean(s.references?.length||s.metadata));
  function selectionTotal() {
    let count=0,bytes=0;
    for(const s of picked()) {
      if(s.metadata){const files=included(s);count+=files.length;bytes+=files.reduce((n,f)=>n+f.size,0);}
      else if(s.references?.length){count+=s.references.length;bytes+=s.references.reduce((n,r)=>n+(r.original?.size_bytes||0),0);}
      else if(s.kind==='browser'&&s.text?.trim()){count++;bytes+=new TextEncoder().encode(s.text).length;}
      else if(s.kind==='sessions'){count+=sessionsState?.readable||0;}
    }
    return {count,bytes};
  }
  // No count or size limit (user 2026-10-22); past this much, the page says the files are read in a queue it may leave.
  const QUEUED = {count: 50, bytes: 50000000};
  function missingBlock(s) {
    const conns = s.kind === 'mail' ? mailConnections(s) : [];
    const label = s.kind === 'mail' ? mailTitle(s) : globalThis.t.text(names[s.kind]);
    const fix = directory(s) ? btn({variant:'secondary', size:'sm', label:globalThis.t.text("workbench.context-onboarding.choose-authorize"), attrs:{'data-authorize':s.kind}}) : s.kind === 'sessions' ? (sessionsState && !sessionsState.error && !sessionsState.allowed ? permitButton() : '') : s.kind === 'mail' ? btn({variant:'secondary', size:'sm', label:conns.length ? globalThis.t.text("workbench.context-onboarding.choose-existing-account") : globalThis.t.text("workbench.context-onboarding.connect-mail-provider", { provider: mailAccountTitle(s) }), attrs:{'data-action':conns.length ? 'choose-account' : 'connect'}}) : btn({variant:'secondary', size:'sm', label:globalThis.t.text("workbench.context-onboarding.add-content"), attrs:{'data-add':s.kind}});
    return '<section class="mw-file-group"><div class="mw-file-group__head"><span class="mw-file-group__ic">' + glyph(sourceIcons[s.kind]) + '</span><span class="mw-file-group__text"><strong>' + esc(label) + '</strong><small>' + esc(s.error || (s.kind === 'sessions' ? sessionsWhy() : '') || globalThis.t.text(directory(s) ? "workbench.context-onboarding.authorization-isn-t-finished-can-choose-directory-again" : s.kind === 'mail' ? "workbench.context-onboarding.once-account-connected-mail-chosen-period-read-when" : "workbench.context-onboarding.add-some-content-first-after-refresh-files-chosen")) + '</small></span>' + fix + btn({variant:'ghost', size:'sm', label:globalThis.t.text("workbench.context-onboarding.skip-time"), attrs:{'data-skip':s.kind}}) + '</div></section>';
  }
  function scopeGroup(s) {
    if (!previewReady(s)) return missingBlock(s);
    const add = {attrs:{'data-group':s.kind}}, label = s.kind === 'mail' ? mailTitle(s) : globalThis.t.text(names[s.kind]);
    if (!s.metadata && (s.references?.length || s.held_secrets?.length)) return fileGroup({...add, icon:sourceIcons[s.kind], title:label, caption:globalThis.t.text("workbench.context-onboarding.stored-text-reused-changing-range-reads-again"), rows:[]});
    if (!s.metadata) return fileGroup({...add, icon:sourceIcons[s.kind], title:label, caption:s.kind === 'mail' ? mailCaption(s) : s.kind === 'sessions' ? sessionsWhy() : globalThis.t.text("workbench.context-onboarding.added-content-processed-once-start"), rows:[]});
    const items = s.metadata.files, selected = included(s), folders = [...new Set(items.filter(f=>f.path.includes('/')).map(f=>f.path.slice(0,f.path.indexOf('/'))))];
    const limit = scopeVisible[s.kind] || 200, shownItems = items.slice(0, limit);
    const rows = folders.map(folder => fileRow({name:folder + '/', chip:'<span class="mw-file-kind" data-slot="file-kind">' + glyph('folder') + '</span>', size:globalThis.t.text("workbench.context-onboarding.include-subfolders"), check:{checked:!(s.excluded||[]).includes(folder), attrs:{id:'cx-d-' + s.kind + '-' + folders.indexOf(folder), 'data-folder':s.kind, 'data-path':folder}}}))
      .concat(shownItems.map((file, i) => fileRow({name:file.path, size:size(file.size), state:'<span class="mw-file-row__state">' + globalThis.t.text("workbench.context-onboarding.not-read") + '</span>', check:{checked:selected.includes(file), attrs:{id:'cx-f-' + s.kind + '-' + i, 'data-file':s.kind, 'data-index':i}}, detail:{label:globalThis.t.text("workbench.context-onboarding.details"), attrs:{'data-detail-kind':'file', 'data-detail-source':s.kind, 'data-detail-index':String(i)}}})))
      .concat(items.length > limit ? ['<li class="ob-more-row">' + btn({variant:'ghost', size:'sm', label:globalThis.t.text("workbench.context-onboarding.show-more-files", {n:items.length - limit}), attrs:{'data-more-files':s.kind}}) + '</li>'] : []);
    const uploadResume = pausedUploads.has(s.kind) ? btn({variant:'secondary', size:'sm', label:readText("workbench.context-onboarding.continue-counting"), attrs:{'data-action':'continue-upload', 'data-continue-upload':s.kind}}) : '';
    const tools = directory(s) ? toggles(readText("workbench.context-onboarding.source-time-range", { source: readText(names[s.kind]) }), RANGES.map(days => ({label:rangeLabel(days), current:(s.days ?? 30) === days, attrs:{'data-range':s.kind, 'data-days':String(days)}}))) + (native && s.metadata?.cancelled ? btn({variant:'secondary', size:'sm', label:readText("workbench.context-onboarding.continue-counting"), attrs:{'data-action':'continue-scan', 'data-continue-dir':s.kind}}) : '') + btn({variant:'ghost', size:'sm', icon:'refresh', label:globalThis.t.text("workbench.context-onboarding.refresh-preview"), attrs:{'data-refresh':s.kind}}) : (pausedScan?.kind === s.kind ? btn({variant:'secondary', size:'sm', label:readText("workbench.context-onboarding.continue-counting"), attrs:{'data-action':'continue-scan'}}) : uploadResume);
    const seen = s.metadata.skipped || 0, sr = s.metadata.skipped_reasons;
    const onlyFiltered = seen > 0 && (!directory(s) || (s.days ?? 30) === 0 || Boolean(sr && !sr.time && ((sr.ignored || 0) + (sr.secret || 0) + (sr.unreadable || 0) > 0)));
    const emptyNote = () => globalThis.t.text(s.metadata.total_entries === 0 || (!seen && (!directory(s) || (s.days ?? 30) === 0)) ? "workbench.context-onboarding.folder-is-empty" : onlyFiltered ? "workbench.context-onboarding.no-supported-files-filtered" : "workbench.context-onboarding.no-supported-files-time-range-widen-skip");
    return fileGroup({...add, icon:sourceIcons[s.kind], title:directory(s) ? globalThis.t.text("workbench.context-onboarding.folder") + ' · ' + globalThis.t.text(names[s.kind]) : label, caption:s.kind === 'mail' ? mailCaption(s) : (grants[s.kind]?.path || s.path || ''), count:items.length ? selected.length + '/' + items.length : (seen ? String(seen) : '0/0'),
      check:{checked:items.length ? selected.length === items.length : s.selected, mixed:items.length > 0 && selected.length > 0 && selected.length < items.length, attrs:{id:'cx-all-' + s.kind, 'data-files-all':s.kind}}, tools, rows,
      note:[s.metadata.cancelled ? globalThis.t.text("workbench.context-onboarding.partial-scan-saved-note") : s.metadata.truncated ? globalThis.t.text("workbench.context-onboarding.folder-has-too-many-entries-scan-them-all") : (!items.length ? emptyNote() : ''), seen ? seen + ' ' + globalThis.t.text("workbench.context-onboarding.items-left-out-time-type-access") : ''].filter(Boolean).join(' ')});
  }
  function scopeView() {
    const total = selectionTotal(), missing = picked().some(s => !previewReady(s)), queued = total.count > QUEUED.count || total.bytes > QUEUED.bytes;
    const left = question(globalThis.t.text("workbench.context-onboarding.confirm-what-gets-read"), globalThis.t.text(picked().some(s => s.references?.length || s.reused_references?.length) ? "workbench.context-onboarding.stored-text-reused-newly-chosen-files-show-only" : "workbench.context-onboarding.deselect-files-don-t-need-their-text-read")) + errorLine(error) + scopeDeltaCard() + lateNotice()
      + (uploading ? note(globalThis.t.text("workbench.context-onboarding.uploading-files-stay-page-until-upload-finishes-after"), 'clock') + meter(uploading.done, uploading.total, globalThis.t.text("workbench.context-onboarding.upload-progress"), globalThis.t.text("workbench.context-onboarding.done-total-uploaded", {done:amount(uploading.done), total:amount(uploading.total)})) : queued ? note(globalThis.t.text("workbench.context-onboarding.that-s-lot-material-once-start-files-read"), 'clock') : '')
      + note(globalThis.t.text(config.ai_available ? "workbench.context-onboarding.after-start-selected-text-read-sent-chosen-model" : "workbench.context-onboarding.after-start-selected-text-read-stored-computer-original"), 'shield')
      + (picked().some(s => s.kind === 'mail') ? note(globalThis.t.text("workbench.context-onboarding.value-20-most-recent-emails-chosen-time-read"), 'mail') : '')
      + draftsChoice() + collapsible(globalThis.t.text("workbench.context-onboarding.how-reading-works"), '<p>' + globalThis.t.text("workbench.context-onboarding.no-limit-how-many-files-how-big-each") + '</p>');
    const listed = journey.sources.filter(s => s.selected || (directory(s) && s.metadata));
    const right = stageHead(globalThis.t.text("workbench.context-onboarding.confirm-one-one"), globalThis.t.text("workbench.context-onboarding.n-selected-size", {n:total.count, size:size(total.bytes)})) + listed.map(scopeGroup).join('') + staleSummaryCard();
    return {kind:'onboard', view:'preview', step:'scope', left, right,
      bar:{start:exitButton() + stepsBar('scope'), center:barStatus({glyph:'shield', title:globalThis.t.text("workbench.context-onboarding.n-selected-size", {n:total.count, size:size(total.bytes)}), caption:missing ? globalThis.t.text("workbench.context-onboarding.finish-sources-above-skip-what-don-t-need") : config.ai_available ? globalThis.t.text("workbench.context-onboarding.after-start-text-read-sent-chosen-model") : globalThis.t.text("workbench.context-onboarding.after-start-text-read-kept-device")}),
        end:secondary("workbench.context-onboarding.previous",'sources',{icon:'back'}) + (uploading || readingLocal ? primaryText(uploading ? globalThis.t.text("workbench.context-onboarding.uploading-k-n", uploading) : globalThis.t.text("workbench.context-onboarding.reading-name", {name:readingLocal}), 'start', {disabled:true}) : primary("workbench.context-onboarding.next",'model'))}};
  }

  /* ───────── Reading: the Host reads and sorts; the person may leave and come back ───────── */
  function readingView() {
    const done = picked().filter(s=>s.references||s.error).length, total = Math.max(1, picked().length);
    const materialsReady = journey.phase==='failed' && journey.needs_model && picked().some(s=>s.references?.length||s.held_secrets?.length);
    if (materialsReady) {
      return {kind:'onboard', view:'materials', step:'reading',
        left:question(globalThis.t.text("workbench.context-onboarding.materials-ready"), globalThis.t.text("workbench.context-onboarding.give-project-name-start-reading-writing-summary-can")) + errorLine(error) + scopeDeltaCard() + lateNotice() + note(config.model ? globalThis.t.text("workbench.context-onboarding.model-ready-for-summary") : globalThis.t.text("workbench.context-onboarding.connect-model-for-summary"), config.model ? 'check' : 'info') + '<p class="ob-quiet">' + (config.model ? '' : btn({variant:'link', size:'sm', label:globalThis.t.text("workbench.context-onboarding.connect-text-model"), attrs:{'data-action':'model'}}) + ' ') + btn({variant:config.model ? 'secondary' : 'ghost', size:'sm', label:globalThis.t.text(config.model ? "workbench.context-onboarding.continue-2" : "workbench.context-onboarding.continue-after-connecting"), attrs:{'data-action':'retry'}}) + '</p>',
        right:stageHead(globalThis.t.text("workbench.context-onboarding.materials-read"), '') + receipts() + verificationPanel() + staleSummaryCard(),
        bar:{start:exitButton() + stepsBar('reading'), center:barStatus({glyph:'check', title:globalThis.t.text("workbench.context-onboarding.materials-ready"), caption:globalThis.t.text("workbench.context-onboarding.originals-kept-device")}), end:secondary("workbench.context-onboarding.adjust-sources",'restart') + primary("workbench.context-onboarding.save-materials-start",'materials-only')}};
    }
    const reading = journey.phase==='reading', failed = journey.phase==='failed';
    const heading = readText(reading ? (done===picked().length ? "workbench.context-onboarding.tracing-how-work-fits-together" : "workbench.context-onboarding.reading-materials") : "workbench.context-onboarding.materials-kept");
    // Files, not sources: each source is read file by file, and its checkpoint says how far it has come.
    const files = picked().reduce((n, s) => ({done:n.done + (s.references ? s.references.length + (s.issues?.length || 0) + (s.held_secrets?.length || 0) : s.reading?.done || 0), total:n.total + (s.references ? s.references.length + (s.issues?.length || 0) + (s.held_secrets?.length || 0) : s.reading?.total || 0)}), {done:0, total:0});
    const synthesis = journey.synthesis, todo = journey.drafts && journey.drafts.status !== 'none' ? journey.drafts : null, bytes = journey.reading_bytes?.total ? journey.reading_bytes : null;
    // Reading goes by bytes; the summary and the todo drafts by their calls, with what is left timed by the calls done (2026-10-22).
    const summing = done >= picked().length && reading, calls = synthesis?.batches;
    const phases = [[readText("workbench.context-onboarding.reading-materials-2"), (files.total ? globalThis.t.text("workbench.context-onboarding.done-total-total", {done:files.done, total:files.total}) : globalThis.t.text("workbench.context-onboarding.done-total-total", {done, total:picked().length})) + (bytes ? ' · ' + amount(Math.min(bytes.done, bytes.total)) + ' / ' + amount(bytes.total) : ''), done >= picked().length ? 'done' : 'progress', null],
      [readText("workbench.context-onboarding.sorting-materials"), (synthesis && synthesis.total > 1 ? globalThis.t.text("workbench.context-onboarding.batch-k-n", {n:synthesis.total, k:Math.min(synthesis.completed + 1, synthesis.total)}) : globalThis.t.text("workbench.context-onboarding.background-progress-timeline")) + (summing && calls?.all ? ' · ' + remaining(calls.all - calls.done, synthesis.timing) : ''), summing ? 'progress' : 'idle', calls?.all > 1 ? [calls.done, calls.all, globalThis.t.text("workbench.context-onboarding.summary-progress")] : null],
      ...(todo && todo.total > 1 ? [[readText("workbench.context-onboarding.drafts-heading"), (todo.status === 'pending' ? globalThis.t.text("workbench.context-onboarding.drafting-batch", {n:todo.total, k:Math.min(todo.batches.length + 1, todo.total)}) : globalThis.t.text("workbench.context-onboarding.done-total-total-2", {done:todo.batches.length, total:todo.total})) + (todo.status === 'pending' && reading ? ' · ' + remaining(todo.total - todo.batches.length, todo.timing) : ''), todo.status === 'ready' ? 'done' : todo.status === 'pending' && reading ? 'progress' : 'idle', [todo.batches.length, todo.total, globalThis.t.text("workbench.context-onboarding.draft-progress")]]] : [])];
    const queuedHint = reading && (files.total > 1 || (synthesis && synthesis.total > 1)) ? note(globalThis.t.text(files.done < files.total ? "workbench.context-onboarding.that-s-lot-material-read-one-file-time" : "workbench.context-onboarding.can-leave-page-pick-up-where-left-off"), 'clock') : '';
    const left = question(heading, globalThis.t.text(reading ? "workbench.context-onboarding.can-leave-pick-up-organizing-later" : "workbench.context-onboarding.after-fixing-connection-model-settings-can-finish"))
      + '<ol class="ob-phases" role="list">' + phases.map(([name, sub, tone, bar]) => '<li class="ob-phase is-' + tone + '"><span class="ob-phase__mark" data-mw-state="' + (tone === 'done' ? 'done' : tone === 'progress' ? (reading ? 'running' : failed ? 'failed' : 'doing') : 'idle') + '"></span><span class="ob-phase__text"><strong>' + name + '</strong><small>' + esc(sub) + '</small>' + (bar ? progressBar(bar[0], bar[1], bar[2]) : '') + '</span></li>').join('') + '</ol>'
      + (journey.synthesis ? note(readText("workbench.context-onboarding.batches") + ' · ' + readText("workbench.context-onboarding.round-n",{n:journey.synthesis.stage}) + ' · ' + journey.synthesis.completed + ' / ' + journey.synthesis.total, 'info') : '')
      + scopeDeltaCard() + lateNotice() + queuedHint + errorLine(journey.error||error) + failureGuidance()
      + (reading ? '<div class="ob-cfg-actions">' + btn({variant:'secondary', size:'sm', label:globalThis.t.text("workbench.context-onboarding.stop-and-adjust-scope"), attrs:{'data-action':'restart'}}) + '</div>' : failed ? '<div class="ob-cfg-actions">' + btn({variant:'secondary', size:'sm', label:globalThis.t.text("workbench.context-onboarding.back-list-adjust-range"), attrs:{'data-action':'restart'}}) + (picked().some(s=>s.references?.length) ? btn({variant:'secondary', size:'sm', label:globalThis.t.text("workbench.context-onboarding.bring-materials-start"), attrs:{'data-action':'materials-only'}}) : '') + '</div>' : '') + note(globalThis.t.text("workbench.context-onboarding.only-what-just-selected-read"), 'shield');
    return {kind:'onboard', view:'reading', step:'reading', left,
      right:stageHead(globalThis.t.text("workbench.context-onboarding.reading-materials-2"), files.total ? globalThis.t.text("workbench.context-onboarding.done-total-total", {done:'<b>' + files.done + '</b>', total:files.total}) : globalThis.t.text("workbench.context-onboarding.done-total-total", {done:'<b>' + done + '</b>', total:picked().length})) + (bytes ? progressBar(Math.min(bytes.done, bytes.total), bytes.total, globalThis.t.text("workbench.context-onboarding.reading-progress")) : files.total ? progressBar(files.done, files.total, globalThis.t.text("workbench.context-onboarding.reading-progress")) : progressBar(done, total, globalThis.t.text("workbench.context-onboarding.reading-progress"))) + receipts() + verificationPanel() + staleSummaryCard(),
      bar:{start:exitButton() + stepsBar('reading'), center:barStatus({spin:reading, glyph:'alert', title:heading, caption:globalThis.t.text(reading ? "workbench.context-onboarding.can-leave-pick-up-organizing-later-2" : "workbench.context-onboarding.materials-kept")}),
        end:failed ? btn({variant:'secondary', size:'lg', label:globalThis.t.text(config.model ? "workbench.context-onboarding.change" : "workbench.context-onboarding.connect-text-model"), attrs:{'data-action':'model'}}) + primary("workbench.context-onboarding.continue-2",'retry',{disabled:busy}) : btn({variant:'primary', size:'lg', icon:'clock', label:globalThis.t.text("workbench.context-onboarding.sorting"), disabled:true})}};
  }

  /* ───────── Naming: what the project is, and what it starts with ───────── */
  function markdown(text) {
    const out=[];let paragraph=[];
    const flush=()=>{if(paragraph.length){out.push('<p>'+paragraph.join('\n')+'</p>');paragraph=[];}};
    for(const line of esc(text).split('\n')){const heading=/^#{1,3} (.+)$/.exec(line);if(heading){flush();out.push('<h3>'+heading[1]+'</h3>');}else if(!line.trim())flush();else paragraph.push(line);}
    flush();return out.join('').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/\[S(\d+)\]/g,'<button class="cx-citation" data-cite="S$1" aria-label="'+globalThis.t.text("workbench.context-onboarding.view-source")+' S$1">[S$1]</button>');
  }
  // Drafts from the same materials, by the plugin that drafts them (contract-design §2.5): the person keeps what they want; only the selected items are submitted.
  let draftPicked=null, draftWordsFor='';
${CONTEXT_ONBOARDING_TAKE_PART}
  // Each draft state uses the platform's status tone.
  const TONE={answer:['attention','status-needs-you'],running:['progress','status-progress'],waiting:['hold','status-waiting'],idle:['quiet','status-todo']};
  /** The drafting plugin's words for these drafts, read once for each set of batches (a grant from the journey's answer, never on every poll). */
  async function installDraftWords(){
    const d=journey&&journey.drafts, at=d?journey.id+':'+d.plugin_id+':'+d.batches.map(b=>b.batch_id+'@'+(b.snapshot?b.snapshot.revision:'')).join(','):'';
    if(!d||!d.plugin_id||!d.batches.length||at===draftWordsFor||!globalThis.molisWorkSurfaceText)return;
    draftWordsFor=at;
    try{const words=await api(endpoint('words'));await globalThis.molisWorkSurfaceText.install('/api/ui/locales',words.surface_text||[],AbortSignal.timeout(30000));render();}catch{draftWordsFor='';}
  }
  function drafts(){
    const d=journey.drafts;if(!d)return '';
    if(d.status==='none')return '<p class="mw-brief__quiet">'+globalThis.t.text("workbench.context-onboarding.no-plugin-drafts")+'</p>';
    // One list to confirm, however many batches the drafts were organized in; a batch not read back yet shows nothing of its own.
    const batches=(d.batches||[]).map(b=>b.snapshot).filter(Boolean), candidates=batches.flatMap(b=>b.candidates), referenceOnly=batches.reduce((n,b)=>n+b.reference_only,0);
    const say=ref=>globalThis.say({owner:d.plugin_id,...ref});
    if(d.status==='pending')return '<p class="mw-brief__quiet" role="status">'+(d.total>1?globalThis.t.text("workbench.context-onboarding.drafting-batch",{n:d.total,k:Math.min(d.batches.length+1,d.total)}):globalThis.t.text("workbench.context-onboarding.finding-what-needs-materials"))+'</p>';
    if(d.status==='failed'||!batches.length)return '<p class="mw-brief__quiet">'+(d.error?globalThis.t.text("workbench.context-onboarding.drafts-unavailable-reason",{reason:esc(d.error)}):globalThis.t.text("workbench.context-onboarding.drafts-unavailable"))+'</p>';
    const open=candidates.filter(c=>!c.decision);
    if(!draftPicked)draftPicked=new Set(open.filter(c=>c.selected).map(c=>c.candidate_id));
    const notes=batches.flatMap(b=>b.notes).map(n=>'<p class="mw-brief__hint">'+say(n)+'</p>').join('');
    if(!open.length)return '<p class="mw-brief__quiet">'+globalThis.t.text("workbench.context-onboarding.nothing-materials-needs-move")+'</p>'+notes;
    return '<p class="mw-brief__hint">'+globalThis.t.text("workbench.context-onboarding.selected-drafts")+' <b>'+globalThis.t.text("workbench.context-onboarding.n-total-selected",{n:draftPicked.size,total:open.length})+'</b></p><ul class="mw-file-list cx-drafts">'+open.map(c=>{
      const k=TONE[c.label.state]||TONE.idle, meta=c.meta.map(say).filter(Boolean).join(' · ');
      return '<li class="mw-file-row is-todo cx-draft"><label class="mw-file-row__label"><input type="checkbox" class="mw-check" id="cx-t-'+esc(c.candidate_id)+'" data-draft="'+esc(c.candidate_id)+'" '+(draftPicked.has(c.candidate_id)?'checked':'')+'><span class="cx-draft-copy"><span class="mw-file-row__name">'+esc(c.title)+'</span>'+(meta?'<small class="cx-draft-meta">'+meta+'</small>':'')+(c.evidence?'<small class="cx-draft-evidence">“'+esc(c.evidence)+'”</small>':'')+'</span></label>'+status(globalThis.say.text({owner:d.plugin_id,...c.label.text}),k[0],k[1])+'</li>';
    }).join('')+'</ul>'+notes+(referenceOnly?'<p class="mw-brief__hint">'+globalThis.t.text("workbench.context-onboarding.reference-only-count",{n:referenceOnly})+'</p>':'');
  }
  /** The new project as it will look in the chooser: the same brief, drawn from what is being decided. */
  function briefPreview(name, summary, nextHtml, kicker) {
    // The same sentence the chooser will show once the project exists: the first paragraph that says something (a heading is a title), as plain words.
    const first = String(summary || '').split(/\n\s*\n/).map(p => p.split('\n').filter(line => !/^\s*#{1,6}\s/.test(line)).join(' ').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/\s*\[S\d+\]/g,'').replace(/\x60([^\x60]+)\x60/g,'$1').replace(/\s+/g,' ').trim()).find(Boolean) || '';
    return '<div class="ob-preview" aria-label="' + esc(globalThis.t.text("workbench.context-onboarding.how-new-project-will-look")) + '"><article class="mw-brief" data-slot="brief"><p class="mw-brief__kicker"><span>' + esc(kicker) + '</span></p><h1 class="mw-brief__title ob-project-name">' + esc(name) + '</h1>'
      + (first ? '<p class="mw-brief__desc">' + esc(first) + '</p>' : '<p class="mw-brief__desc is-missing">' + glyph('info') + '<span>' + globalThis.t.text("workbench.context-onboarding.no-description-yet-open-project-add-line-its") + '</span></p>')
      + (nextHtml ? '<div class="mw-brief__cols"><section class="mw-brief__sec"><h2>' + nextHtml.title + '</h2>' + nextHtml.body + '</section></div>' : '') + '</article></div>';
  }
  function review() {
    const s=journey.summary, draftsHtml = drafts(), picks = draftPicked ? draftPicked.size : 0;
    const left = (existing() ? question(readText("workbench.context-onboarding.name-summary-existing"), globalThis.t.text("workbench.context-onboarding.summary-goes-into-project", {project:journey.project_title || ''})) : question(globalThis.t.text("workbench.context-onboarding.name-new-project"), globalThis.t.text("workbench.context-onboarding.project-suggestion-was-drawn-materials-name-summary-can"))) + errorLine(error||journey.error) + lateNotice()
      + '<div class="ob-name"><label class="ob-label" for="cx-project-title">' + globalThis.t.text(existing() ? "workbench.context-onboarding.summary-title" : "workbench.context-onboarding.project-name") + '</label><input id="cx-project-title" class="mw-input ob-name__input" data-plain-field value="' + esc(s.title) + '"></div>'
      + '<div class="ob-name"><div class="cx-actions"><span class="ob-label">' + globalThis.t.text("workbench.context-onboarding.work-summary") + '</span>' + btn({variant:'ghost', size:'sm', label:globalThis.t.text(editing ? "workbench.context-onboarding.done-editing" : "workbench.context-onboarding.edit-summary"), attrs:{'data-action':'edit'}}) + '</div>'
      + (s.truncated ? note(readText("workbench.context-onboarding.summary-truncated"), 'circle-alert', 'warning') : '')
      + (editing ? '<textarea id="cx-summary-editor" class="mw-textarea cx-summary-editor" rows="10" aria-label="' + globalThis.t.text("workbench.context-onboarding.edit-summary") + '">' + esc(s.body) + '</textarea>' : '<div class="cx-summary">' + markdown(s.body) + '</div>') + '</div>'
      + note(readText("workbench.context-onboarding.sources-sources-materials-n", {sources:picked().length, n:s.references.length}), 'note')
      + (s.references.length ? collapsible(globalThis.t.text("workbench.context-onboarding.based-these-materials-n", {n:s.references.length}), '<div class="cx-sources">' + s.references.map(r=>'<button type="button" class="cx-reference" data-cite="'+r.label+'"><span>'+globalThis.t.text("workbench.context-onboarding.label-version-version",{label:r.label,version:r.version})+'</span>'+esc(r.title)+'</button>').join('') + picked().filter(x=>x.error).map(x=>'<p class="cx-source-meta">'+globalThis.t.text(names[x.kind])+': '+esc(x.error)+'</p>').join('') + picked().map(issues).join('') + '</div>') : '')
      + verificationPanel() + (existing() ? '' : takeChoice()) + documentsChoice() + '<div>' + btn({variant:'ghost', size:'md', icon:'undo', label:globalThis.t.text("workbench.context-onboarding.adjust-sources-redo"), attrs:{'data-action':'restart'}}) + '</div>';
    const right = briefPreview(s.title, s.body, draftsHtml ? {title:readText("workbench.context-onboarding.drafts-heading"), body:draftsHtml} : null, globalThis.t.text("workbench.context-onboarding.just-now-n-n", {n:s.references.length}));
    return {kind:'onboard', view:'review', step:'start', left, right,
      bar:{start:exitButton() + stepsBar('start'), center:barStatus({glyph:'check', title:draftPicked ? globalThis.t.text("workbench.context-onboarding.project-suggestion-ready-n-n", {n:picks}) : globalThis.t.text("workbench.context-onboarding.project-suggestion-ready"), caption:globalThis.t.text(draftPicked&&draftPicked.size?"workbench.context-onboarding.summary-sources-and-selected-drafts":"workbench.context-onboarding.summary-snapshot-its-sources-saved-project")}),
        end:secondary("workbench.context-onboarding.adjust-sources",'restart') + primaryText(busy ? readText("workbench.context-onboarding.saving")
          : picks ? globalThis.t.text("workbench.context-onboarding.use-count-count", {count:picks}) : readText("workbench.context-onboarding.use-start"),'adopt',{disabled:busy})}};
  }
  function savingProject() {
    const saving = journey.phase === 'adopting';
    return {kind:'onboard', view:'saving', step:'start',
      left:question(journey.adoption.title, globalThis.t.text(saving?"workbench.context-onboarding.saving-project-materials-please-wait":"workbench.context-onboarding.project-s-contents-confirmed-saving-again-resumes-same")) + errorLine(error||journey.error),
      right:briefPreview(journey.adoption.title, journey.adoption.body || '', {title:readText("workbench.project-brief.next"), body:'<p class="mw-brief__quiet">' + globalThis.t.text(saving?"workbench.context-onboarding.saving":"workbench.context-onboarding.waiting-finish-saving") + '</p>'}, globalThis.t.text("workbench.context-onboarding.just-now")),
      bar:{start:exitButton() + stepsBar('start'), center:barStatus({spin:saving, glyph:'folder', title:globalThis.t.text(saving?"workbench.context-onboarding.saving-project-materials":"workbench.context-onboarding.project-contents-confirmed"), caption:globalThis.t.text("workbench.context-onboarding.one-moment")}), end:primary(saving?"workbench.context-onboarding.saving":"workbench.context-onboarding.finish-saving-project",'adopt',{disabled:busy||saving})}};
  }
${CONTEXT_ONBOARDING_BLANK_NAME_PART}

  /* ───────── Which screen ───────── */
  let loadError = '';
  function takeNotTaken() {
    const REASON = {
      unavailable: "workbench.context-onboarding.take-not-taken.unavailable",
      moved: "workbench.context-onboarding.take-not-taken.moved",
      refused: "workbench.context-onboarding.take-not-taken.refused",
    };
    const partial = takeNotice === 'partial', reason = ['unavailable', 'moved', 'refused'].includes(takeNotice) ? takeNotice : 'unavailable', r = journey.take_result || {materials:0, of:0};
    return {kind:'onboard', view:'take-not-taken', step:'', html:'<div class="stage-single"><div class="stage-sheet" data-ob-view="take-not-taken"><div class="ob-error-page">' + empty({icon:partial ? 'info' : 'circle-alert', title:partial ? globalThis.t.text("workbench.context-onboarding.take-partial.title", {n:r.materials, total:r.of}) : globalThis.t.text("workbench.context-onboarding.take-not-taken.title"), body:partial ? globalThis.t.text("workbench.context-onboarding.take-partial.body") : globalThis.t.text(REASON[reason]), action:btn({variant:'primary', size:'md', label:globalThis.t.text("workbench.context-onboarding.take-not-taken.continue"), attrs:{'data-action':'take-continue'}})}) + '</div></div></div>', bar:{start:exitButton(), center:'', end:''}};
  }
  function view() {
    if (introStep === 'opening') return opening();
    if (introStep === 'language') return language();
    if (introStep === 'appearance') return appearance();
    if (!journey && !loadError) return {kind:'onboard', view:'loading', step:'', html:'<div class="stage-single"><div class="stage-sheet" data-ob-view="loading"><div class="ob-error-page"><h1 id="ob-title" tabindex="-1">' + globalThis.t.text("workbench.context-onboarding.start-what-re-working") + '</h1><p role="status">' + globalThis.t.text("workbench.context-onboarding.checking-available-sources") + '</p></div></div></div>', bar:{start:exitButton(), center:'', end:''}};
    if (!journey) return {kind:'onboard', view:'error', step:'', html:'<div class="stage-single"><div class="stage-sheet" data-ob-view="error"><div class="ob-error-page">' + empty({icon:'circle-alert', title:globalThis.t.text("workbench.context-onboarding.onboarding-can-t-open-right-now"), body:failureText(loadError), action:btn({variant:'secondary', size:'md', label:globalThis.t.text("common.control.retry"), attrs:{'data-action':'load-again'}})}) + '</div></div></div>', bar:{start:exitButton(), center:'', end:''}};
    if (takeNotice) return takeNotTaken();
    if (journey.requires_reselection) return {kind:'onboard', view:'reselect', step:'sources', left:question(globalThis.t.text("workbench.context-onboarding.continue-work"), journey.error) + (error ? errorLine(error) : ''), right:'<div class="ob-preview">' + empty({icon:'folder', title:globalThis.t.text("workbench.context-onboarding.materials-need-be-chosen-again"), body:globalThis.t.text("workbench.context-onboarding.last-time-s-materials-can-t-be-reused")}) + '</div>', bar:{start:exitButton() + stepsBar('sources'), center:'', end:primary("workbench.context-onboarding.choose-materials-again",'new-journey')}};
    if (journey.adoption) return savingProject();
    if (blank) return blankForm();
    const modelApi = globalThis.molisWorkOnboardingModel;
    const modelHere = journey.phase === 'selecting' || journey.phase === 'failed';
    if (modelApi && modelHere && !uploading && !readingLocal && (modelApi.active || (journey.phase === 'selecting' && journey.previewed && !reviewFiles))) {
      if (!modelApi.active) modelApi.ensure();
      const step = modelApi.view(); if (step) return step;
    }
    if (journey.phase === 'selecting') return journey.previewed && !blank ? scopeView() : sourcesView();
    return journey.summary ? review() : readingView();
  }
  /** The parts that depend on the stage only: the left (the question) and the right (what the choices make). */
  const stageHtml = model => model.html || split(model.view, model.left, model.right, model.rightCls);

  /* ───────── Drawing: the stage is replaced, the bar's blocks are changed one by one ───────── */
  let lastView = null, lastIndex = -1, barCache = {};
  const barSlot = {start:'.bar-start', center:'.bar-center', end:'.bar-end'};
  function paintBar(parts, animate) {
    for (const slot of Object.keys(barSlot)) {
      const html = parts[slot] || '', element = bar.querySelector(barSlot[slot]);
      if (barCache[slot] === html) continue;
      const had = barCache[slot] !== undefined;
      barCache[slot] = html;
      element.innerHTML = html;
      if (had && animate) [...element.children].forEach((child, i) => arrival.arrive(child, [{opacity:0, transform:'translateY(6px)'},{opacity:1, transform:'none'}], {duration:250, delay:i * 30}));
    }
    bar.dataset.bar = firstRun && introStep ? 'welcome' : 'onboard';
  }
  // A journey step leaves by fading back (130ms) and the next one slides in from its direction (420ms). Still mode paints the end.
  let paintGeneration = 0;
  function render(focus, part) {
    const token = ++paintGeneration;
    app.setAttribute('aria-busy',String(busy));
    const model = view(), moved = lastView !== null && model.view !== lastView, index = stepIndex(model.step), wasOpening = lastView === 'opening';
    frame.dataset.screen = model.kind;
    if (model.view === 'opening' && wasOpening) { paintBar(model.bar, false); return; }
    // Language changes translate the welcome question and its bar in place. A late paint of this step keeps those nodes.
    if (model.kind === 'welcome' && model.view === lastView) return;
    const forward = index >= lastIndex;
    const paint = () => {
      if (token !== paintGeneration) return;
      const keep = !moved ? [...app.querySelectorAll('[data-scroll]')].map(node => node.scrollTop) : [];
      const activeId = document.activeElement && app.contains(document.activeElement) ? document.activeElement.id : '';
      if (part === 'right' && !moved && model.right !== undefined && app.querySelector('.ob-right')) app.querySelector('.ob-right').innerHTML = model.right;
      else {
        app.innerHTML = stageHtml(model);
        if (keep.length) [...app.querySelectorAll('[data-scroll]')].forEach((node, i) => { if (keep[i]) node.scrollTop = keep[i]; });
      }
      if(error && typeof error==='object') app.querySelectorAll('.cx-error').forEach(node=>molisWorkRequest.show(node,error));
      if(!journey && loadError && typeof loadError==='object') molisWorkRequest.show(app.querySelector('.mw-empty p'),loadError);
      const right = app.querySelector('.ob-right'); if (right) right.classList.toggle('is-empty', Boolean(model.rightCls));
      app.querySelectorAll('[data-scroll]').forEach(pane => { if (!pane.querySelector('a[href], button, input, select, textarea, summary, [tabindex]')) { pane.tabIndex = 0; pane.setAttribute('role', 'region'); pane.setAttribute('aria-label', globalThis.t.text("workbench.context-onboarding.details")); } });
      paintBar(model.bar, true);
      app.querySelectorAll('.mw-check[data-mixed]').forEach(box => { box.indeterminate = true; });
      const content = app.firstElementChild;
      if (content && moved) arrival.arrive(content, [{opacity:0, transform:'translateX(' + (forward ? 22 : -22) + 'px)'},{opacity:1, transform:'none'}], {duration:420});
      lastView = model.view; lastIndex = index;
      if (focus) document.getElementById(focus)?.focus({preventScroll:true});
      else if (moved) document.getElementById('ob-title')?.focus({preventScroll:true});
      else if (activeId) document.getElementById(activeId)?.focus({preventScroll:true});
      if (model.view === 'opening' && !wasOpening) startOpening();
    };
    const leaving = moved && part !== 'right' ? app.firstElementChild : null;
    const leave = leaving && arrival.arrive(leaving, [{opacity:1, transform:'none'},{opacity:0, transform:'translateX(' + (forward ? -22 : 22) + 'px)'}], {duration:130, fill:'forwards'});
    if (leave) { leave.finished.then(paint).catch(paint); return; }
    paint();
  }
  globalThis.molisWorkOnboardingDraw = { readText, esc, glyph, btn, choice, question, note, stageHead, stepsBar, exitButton, primary, primaryText, secondary, barStatus };
  globalThis.molisWorkOnboardingModelHost = {
    render,
    reload: async () => { try { config = await readConfig(); } catch { /* the file step keeps the model line it had */ } },
    modelLabel: () => config.model || '',
    scopeDeltaHtml: () => scopeDeltaCard(),
    staleSummaryHtml: () => staleSummaryCard(),
    reviewFiles: () => { reviewFiles = true; },
    showModel: () => { reviewFiles = false; },
    problem: () => error ? failureText(error) : '',
    startOffer: () => {
      const total = selectionTotal(), missing = picked().some(s => !previewReady(s));
      return { label: readText(config.ai_available ? "workbench.context-onboarding.start-organizing" : "workbench.context-onboarding.start-with-materials"), disabled: !!(busy || missing || (!total.count && !picked().some(s => s.kind === 'mail'))) };
    },
  };
  const refreshRight = () => render(undefined, 'right');
  function startOpening(fromLogin = false) {
    const wordmark = app.querySelector('.ob-greeting-wordmark [data-wordmark]'), titleMark = document.querySelector('.arrival-titlebar [data-wordmark]');
    if (titleMark) titleMark.style.visibility = 'hidden';
    arrival.mountCaption(app.querySelector('.opening-caption [data-caption]'));
    if (fromLogin) {
      // The name has already expanded into place. Continue it without a blank frame or a second typing sequence.
      wordmark.dataset.pace = 'ritual';
      arrival.settleWordmark(wordmark);
      app.querySelector('.opening').classList.add('is-done', 'is-ready');
      return;
    }
    const handle = arrival.typeWordmark(wordmark, {pace:'ritual', delay:400, onDone:() => app.querySelector('.opening')?.classList.add('is-done', 'is-ready')});
    const glow = app.querySelector('.opening-glow'); arrival.arrive(glow, [{opacity:0},{opacity:1}], {duration:1600});
    openingHandle = handle;
    // The way on arrives a moment after the name is typed (about 2.9s), not after the caret has finished blinking.
    clearTimeout(readyTimer); readyTimer = setTimeout(() => app.querySelector('.opening')?.classList.add('is-ready'), 2900);
  }
  let openingHandle = null, readyTimer = 0;
  /** Any key or click ends the typing at once, and the way on is there. */
  function endOpeningTyping() {
    openingHandle?.skip?.(); clearTimeout(readyTimer);
    app.querySelector('.opening')?.classList.add('is-done', 'is-ready');
  }
  /** The opening ends by settling its wordmark into the title bar. */
  async function leaveOpening(next) {
    const big = app.querySelector('.ob-greeting-wordmark [data-wordmark]'), small = document.querySelector('.arrival-titlebar [data-wordmark]');
    openingHandle?.skip?.(); clearTimeout(readyTimer);
    if (small) { small.style.visibility = 'visible'; small.dataset.state = 'done'; }
    if (big && small && !arrival.still()) {
      small.style.visibility = 'hidden';
      app.querySelector('.opening-glow')?.animate([{opacity:1},{opacity:0}], {duration:640, fill:'forwards'});
      app.querySelector('.opening-caption')?.animate([{opacity:1},{opacity:0}], {duration:240, fill:'forwards'});
      await arrival.flyTo(big, small, {duration:640});
      small.style.visibility = 'visible';
    }
    setIntro(next); render();
  }

  function invalidateSource(s) { delete s.references;delete s.files;delete s.error;delete s.skipped;delete s.issues;delete s.held_secrets;delete s.reused_references;delete s.staged_digests; }
  /** What typing or choosing changed: the right pane, the bar and each row's count, without redrawing the left (the focus is there). */
  function refreshSelection() {
    refreshRight();
    app.querySelectorAll('.ob-source').forEach(node => {
      const row = sourceRows().find(r => r.id === node.dataset.src), end = node.querySelector('.ob-source__end');
      if (!row || !end) return;
      end.outerHTML = rowAct(row);
      node.classList.toggle('has-items', rowCount(row) > 0 || (row.id === 'sessions' && sessionsLater()));
    });
  }
  function flashGroup(kind) {
    if (folded.has(kind)) { folded.delete(kind); refreshRight(); }
    const target = app.querySelector('.ob-right [data-group="' + kind + '"]');
    if (!target) return;
    target.scrollIntoView({ behavior: arrival.still() ? 'auto' : 'smooth', block: 'nearest' });
    target.classList.remove('is-flash');
    void target.offsetWidth;
    target.classList.add('is-flash');
    setTimeout(() => target.classList.remove('is-flash'), 900);
  }
  function save() {
    clearTimeout(inputTimer);
    const id=journey.id, sources=journey.sources.map(({references,issues,error,skipped,held_secrets,reused_references,reading,...s})=>JSON.parse(JSON.stringify(s))),autoStart=journey.auto_start===true,previewed=journey.previewed===true;
    const next=saveQueue.catch(()=>{}).then(async()=>{const saved=await api(contextPath+'/'+id+'/selection',{sources,auto_start:autoStart,previewed,...(draftsPicked?{drafts_taker:draftsPicked}:{})});if(journey&&journey.id===id){journey.scope_delta=saved.scope_delta;journey.stale_summary=saved.stale_summary;journey.summary=saved.summary;for(const ss of saved.sources){const cur=source(ss.kind);if(cur){cur.references=ss.references;cur.reused_references=ss.reused_references;cur.held_secrets=ss.held_secrets;cur.staged_digests=ss.staged_digests;}}}return saved;});
    saveQueue=next; return next;
  }
  function preserveEdits() {
    if(!journey.summary)return;
    const name=document.getElementById('cx-project-title'), body=document.getElementById('cx-summary-editor');
    if(name)journey.summary.title=name.value;if(body)journey.summary.body=body.value;
  }
  function projectLocation() {
    const take = journey.adoption && journey.adoption.take, opened = journey.take_result && journey.take_result.open, home = '/projects/'+encodeURIComponent(journey.project_id); // a folder handed to a plugin: go on there, in what it opened.
    if (take) return objectLinkAt(home, opened ? { surface: take.surface, id: opened.item_id, title: opened.title } : { surface: take.surface });
    // Drafts kept: the drafting plugin's page. Otherwise the summary, where the plugin that kept the documents opens it (contract-design §2.5).
    if (journey.drafts && journey.drafts.surface && journey.drafts.added && journey.drafts.added.length) return objectLinkAt(home, { surface: journey.drafts.surface });
    if (journey.adoption?.blank) return home;
    const summary = journey.summary_open;
    return summary ? objectLinkAt(home, { surface: summary.surface, id: summary.id, title: (journey.adoption?.title || journey.summary?.title || globalThis.t.text("workbench.context-onboarding.project"))+' · '+globalThis.t.text("workbench.context-onboarding.work-summary") }) : home;
  }
  const schedulePoll = (ms) => { clearTimeout(timer); const gen = ++pollGen; timer = setTimeout(() => { if (gen === pollGen) void poll(gen); }, ms); };
  const scheduleAuth = (ms) => { clearTimeout(authTimer); const gen = ++authGen; authTimer = setTimeout(() => { if (gen === authGen) void pollAuthorization(gen); }, ms); };
  async function poll(gen = ++pollGen) {
    clearTimeout(timer); timer = 0;
    const id = journey?.id;
    if (!id) return;
    try {
      const latest = await api(endpoint());
      if (gen !== pollGen || journey?.id !== id) return;
      journey = latest;
      if (journey.phase === 'complete') { if (takeHeld()) { render(); return; } location.assign(projectLocation()); return; }
      render(); void installDraftWords();
      if (journey.phase === 'reading' || journey.phase === 'adopting') schedulePoll(1800);
    } catch (e) {
      if (gen !== pollGen || journey?.id !== id) return;
      error = keepFailure(e); render(); schedulePoll(5000);
    }
  }
  async function connect(auto=false) {
    const mail = source('mail'), provider = mailProvider(mail);
    if (!provider || !mailConfigured(mail)) { expanded='mail'; error=globalThis.t.text("workbench.context-onboarding.mail-provider-not-set-up", { provider: mailAccountTitle(mail) }); render(); return; }
    mail.selected = true;
    mail.service_id = provider.service_id;
    journey.auto_start = auto;
    await save();
    const result = await api('/api/settings/connectors/methods/oauth/start', { service_id: provider.service_id, display_name: provider.title, onboarding_id: journey.id });
    if (globalThis.molisWorkOpenExternalUrl) {
      await globalThis.molisWorkOpenExternalUrl(result.authorization_url); journey.oauth_status='pending'; render(); scheduleAuth(1500);
    } else location.assign(result.authorization_url);
  }
  async function pollAuthorization(gen = ++authGen) {
    clearTimeout(authTimer); authTimer = 0;
    const id = journey?.id;
    if (!id) return;
    try {
      const latest=await api(endpoint());
      if (gen !== authGen || journey?.id !== id) return;
      if(latest.oauth_status==='pending'){scheduleAuth(1800);return;}
      journey=latest;config=await readConfig();
      if (gen !== authGen || journey?.id !== id) return;
      if(latest.oauth_status==='connected'){error='';if(journey.auto_start&&journey.phase==='selecting')await prepare();else if(journey.phase==='reading'||journey.phase==='adopting')await poll();}
      else error=journey.error||globalThis.t.text("workbench.context-onboarding.mail-not-connected-yet", { provider: mailAccountTitle(source('mail')) });
      render();
    }catch(e){if (gen !== authGen || journey?.id !== id) return; error=keepFailure(e);render();scheduleAuth(5000);}
  }
  async function refreshGrants() { if(native) for(const grant of await invoke('context_directory_status')) grants[grant.id]=grant; }
  async function authorize(kind) {
    const s=source(kind), old=grants[kind]?.path;
    grants[kind]=await invoke('context_directory_authorize',{id:kind});
    if(grants[kind].state==='ready') {
      if(old!==grants[kind].path){invalidateSource(s);delete s.metadata;s.excluded=[];}
      s.path=grants[kind].path;
    }
    await save();
  }
  async function prepare() {
    const wasBusy=busy;busy=true;
    try { await saveQueue; journey.auto_start=false; await refreshGrants();
    for(const s of picked()) {
      preparing=names[s.kind];render();
      if(directory(s)&&native){if(grants[s.kind]?.state!=='ready')await authorize(s.kind);if(ready(s)&&!s.metadata?.cancelled)await metadata(s);}
    }
    preparing='';journey.previewed=true;reviewFiles=false;await save();
    const mail=source('mail');if(mail?.selected&&!ready(mail)&&mailConfigured(mail)&&!mailConnections(mail).length&&journey.oauth_status!=='pending')await connect(true);
    }finally{preparing='';busy=wasBusy;render();}
  }
  async function start() {
    const modelApi = globalThis.molisWorkOnboardingModel;
    if (modelApi?.isManagedTab?.()) {
      await modelApi.saveManagedSelection();
      await globalThis.molisWorkOnboardingModelHost.reload();
    } else if (modelApi?.needsByokPersist?.()) {
      await modelApi.saveByokSelection();
      await globalThis.molisWorkOnboardingModelHost.reload();
    }
    modelApi?.close();
    if(journey.phase==='selecting') {
      if(picked().some(s=>!previewReady(s)))throw new Error(globalThis.t.text("workbench.context-onboarding.complete-sources-skip-what-don-t-need-time"));
      // No limits (2026-10-22): each chosen file goes up on its own into the round's staging, and the selection names it by digest.
      const lists=[];
      for(const s of picked()) {
        if(s.references?.length)continue;
        if(directory(s)){const chosen=included(s);if(chosen.length)lists.push([s,chosen]);}
        else{const raw=uploads.get(s.kind)||[], byPath=new Map(uploadPaths(raw).map((path,i)=>[path,raw[i]]));const chosen=included(s).map(m=>{const d=s.staged_digests?.[m.path]||s.files?.find(f=>f.path===m.path)?.staged;return d?{path:m.path,size:0,alreadyStaged:d}:byPath.has(m.path)?{path:m.path,size:m.size,file:byPath.get(m.path)}:null;}).filter(Boolean);if(chosen.length)lists.push([s,chosen]);}
      }
      // Bytes say how far the upload has come, across every source; the page is drawn again at most four times a second.
      const files=lists.reduce((n,[s,chosen])=>n+chosen.filter(f=>!f.alreadyStaged&&!s.staged_digests?.[f.path]).length,0),total=lists.reduce((n,[s,chosen])=>n+chosen.reduce((m,f)=>m+(f.alreadyStaged||s.staged_digests?.[f.path]?0:(f.size||0)),0),0);
      let k=0,sent=0,drawn=0;
      try{for(const [s,chosen] of lists) {
        readingLocal=readText(names[s.kind]);s.files=[];
        for(const item of chosen) {
          const hadDigest=item.alreadyStaged||s.staged_digests?.[item.path];
          if(hadDigest){s.files.push({path:item.path,staged:hadDigest});continue;}
          uploading={k:++k,n:files,done:sent,total};if(Date.now()-drawn>=250){drawn=Date.now();render();}
          // A folder's file goes from the desktop shell straight to the Host, in pieces; the page only gets its digest back.
          if(directory(s)){const file=await invoke('context_directory_stage',{id:s.kind,journey:journey.id,file:item});if(file.staged)(s.staged_digests||={})[file.path]=file.staged;s.files.push(file.staged?{path:file.path,staged:file.staged}:{path:file.path,reason:file.reason||globalThis.t.text("workbench.context-onboarding.couldn-t-read-file")});}
          else{const staged=await molisWorkRequest(endpoint('files')+'?path='+encodeURIComponent(item.path),{file:item.file,fallback:globalThis.t.text("workbench.context-onboarding.upload-failed-try-again")});(s.staged_digests||={})[staged.path]=staged.staged;s.files.push({path:staged.path,staged:staged.staged});}
          sent+=item.size||0;
        }
      }}finally{uploading=null;readingLocal='';}
      await save();
    }
    stopPolling();
    journey=await api(endpoint('start'),{});render();schedulePoll(800);
  }
  async function restart() {
    stopPolling();
    const oldId=journey?.id, previous=journey?.sources || [];
    if(oldId)await clearJourneyUploads(oldId);
    uploads.clear();pausedScan=null;
    journey=await api(contextPath,{id:crypto.randomUUID(),project_id:project||undefined});
    if(journey.existing)journey=await api(endpoint());
    journey.sources=kinds.map(kind=>{const old=previous.find(s=>s.kind===kind);return {kind,selected:false,days:30,...(kind==='mail'&&old?{...(old.service_id?{service_id:old.service_id}:{}),...(old.connection_id?{connection_id:old.connection_id}:{})}:{})};});
    const url=new URL(location.href);url.searchParams.set('journey',journey.id);url.searchParams.delete('oauth');history.replaceState(null,'',url);blank=false;error='';draftPicked=null;await save();
  }
  async function reopen() {
    stopPolling();
    await saveQueue;journey=await api(endpoint('reopen'),{});journey.previewed=false;blank=false;error='';editing=false;draftPicked=null;render();
  }
  function saveDraft() {
    const id=journey.id, draft={title:journey.summary.title,body:journey.summary.body};
    const next=saveQueue.catch(()=>{}).then(()=>api(contextPath+'/'+id+'/draft',draft));saveQueue=next;return next;
  }
  async function adopt(isBlank=false) {
    preserveEdits();await saveQueue;
    const accepted=journey.adoption;
    const name=accepted?.title ?? (isBlank?blankName:journey.summary.title);
    journey=await api(endpoint('adopt'),{title:name,body:accepted?.body ?? (isBlank?'':journey.summary.body),blank:isBlank&&!materialsOnly,materials_only:materialsOnly,keep:!isBlank&&draftPicked?[...draftPicked]:[],...(!accepted&&documentsPicked?{documents_taker:documentsPicked}:{}),...(!isBlank&&!accepted&&takePicked&&codeFolder()?{take:takePicked}:{})});
    blank=false;
    if(journey.phase==='complete'){await clearJourneyUploads(journey.id);if(takeHeld()){render();}
      else if(sessionsNext())location.assign('/onboarding?project='+encodeURIComponent(journey.project_id)+'&sessions=1');
      else location.assign(projectLocation());}else{error=journey.error||globalThis.t.text("workbench.context-onboarding.saving-didn-t-finish-try-again");render();}
  }
  /** A source taken out of the list: nothing about it stays selected, read or remembered. */
  async function removeSource(kind) {
    const s=source(kind);invalidateSource(s);delete s.metadata;delete s.text;delete s.url;s.excluded=[];s.selected=false;uploads.delete(kind);await dropUploadFiles(kind);
    await save();
  }
  async function removeFileFromSource(kind, path) {
    const s = source(kind);
    if (!s || !path) return;
    if (directory(s)) {
      const excluded = new Set(s.excluded || []);
      excluded.add(path);
      s.excluded = [...excluded];
      if (!included(s).length) { await removeSource(kind); return; }
      await save();
      return;
    }
    const list = uploads.get(kind);
    if (Array.isArray(list)) {
      const paths = uploadPaths(list);
      const nextFiles = list.filter((_, i) => paths[i] !== path);
      if (!nextFiles.length) { await removeSource(kind); return; }
      uploads.set(kind, nextFiles);
      const nextPaths = uploadPaths(nextFiles);
      if (s.metadata) {
        s.metadata.files = nextFiles.map((f, i) => ({ path: nextPaths[i], size: f.size, modified_ms: f.lastModified, identity: 'upload' }));
        if (s.metadata.total_entries) s.metadata.total_entries = Math.max(nextFiles.length, s.metadata.total_entries - 1);
      }
      if (s.staged_digests) delete s.staged_digests[path];
      s.excluded = (s.excluded || []).filter(p => p !== path);
      await saveUploadFiles(kind, nextFiles, nextFiles, false, null);
      await save();
      return;
    }
    if (s.metadata?.files) {
      s.metadata.files = s.metadata.files.filter(f => f.path !== path);
      if (s.staged_digests) delete s.staged_digests[path];
      if (!included(s).length) { await removeSource(kind); return; }
      await save();
    }
  }

  /* ───────── What the person does ───────── */
  const root = frame;
  root.addEventListener('input',e=>{
    if(e.target.id==='cx-project-title'||e.target.id==='cx-summary-editor'){preserveEdits();const preview=app.querySelector('.ob-project-name');if(preview&&e.target.id==='cx-project-title')preview.textContent=e.target.value.trim()||globalThis.t.text("workbench.context-onboarding.new-project");return;}
    if(e.target.id==='cx-blank-name'){updateBlankName(e.target);return;}
    if(e.target.dataset.field&&e.target.tagName!=='SELECT'){
      const s=source(e.target.dataset.kind);if(s[e.target.dataset.field]!==e.target.value)invalidateSource(s);
      s[e.target.dataset.field]=e.target.value;if(s.kind==='browser'&&e.target.dataset.field==='text')s.selected=Boolean(s.text?.trim());refreshSelection();clearTimeout(inputTimer);inputTimer=setTimeout(()=>{inputTimer=0;save().catch(e=>{error=keepFailure(e);render();});},400);
    }
  });
  root.addEventListener('change',async e=>{
    const el=e.target;
    // The name is kept by input. Redrawing here after an error would replace the form before it can submit again.
    if(!(el instanceof HTMLElement)||!app.contains(el)||el.id==='cx-blank-name')return;
    // Only what changes the selection is saved; leaving the name field, say, must not touch it (a journey already read refuses).
    // Redraw for this change or its own failure only. An earlier failure still on screen must not redraw here: a field's
    // change fires as the press that leaves it lands, and a redraw then replaces the pressed button, so its click never comes.
    let changed=false, failed=false;
    try {
      if(el.dataset.draftsTaker!==undefined){draftsPicked=el.dataset.draftsTaker;void save();return;}if(el.dataset.documentsTaker!==undefined){documentsPicked=el.dataset.documentsTaker;return;}if(el.dataset.take!==undefined){takePicked=el.checked?el.dataset.take:'';document.querySelectorAll('[data-take]').forEach(box=>{if(box!==el)box.checked=false;});return;}if(el.dataset.draft){if(el.checked)draftPicked.add(el.dataset.draft);else draftPicked.delete(el.dataset.draft);render();return;}
      if(el.id==='cx-project-title'||el.id==='cx-summary-editor'){preserveEdits();await saveDraft();return;}
      if(el.dataset.filesAll!==undefined){const s=source(el.dataset.filesAll);if(!s.metadata.files.length)s.selected=el.checked;else{const all=included(s).length===s.metadata.files.length;invalidateSourceForEdit(s);s.excluded=all?s.metadata.files.map(f=>f.path):[];}changed=true;}
      else if(el.dataset.field){if(el.tagName!=='SELECT'){if(inputTimer){clearTimeout(inputTimer);inputTimer=0;await save();}return;}const s=source(el.dataset.kind);invalidateSource(s);s[el.dataset.field]=el.dataset.field==='days'?Number(el.value):el.value;if(el.dataset.field==='service_id'){s.connection_id='';const conns=mailConnections(s);if(conns.length===1)s.connection_id=conns[0].connection_id;s.selected=Boolean(s.connection_id);}if(el.dataset.field==='connection_id'){s.selected=Boolean(el.value);if(s.kind==='mail'&&!s.service_id&&mailProvider(s))s.service_id=mailProvider(s).service_id;}changed=true;}
      else if(el.dataset.file||el.dataset.folder){
        const s=source(el.dataset.file||el.dataset.folder);invalidateSourceForEdit(s);const path=el.dataset.folder?el.dataset.path:s.metadata.files[Number(el.dataset.index)].path;
        let excluded=new Set(s.excluded||[]);
        if(el.checked){for(const p of excluded)if(p===path||p.startsWith(path+'/'))excluded.delete(p);if(el.dataset.file){for(const p of [...excluded])if(path.startsWith(p+'/')){excluded.delete(p);for(const f of s.metadata.files)if(f.path.startsWith(p+'/')&&f.path!==path)excluded.add(f.path);}}}
        else excluded.add(path);
        s.excluded=[...excluded];changed=true;
      } else if(el.dataset.upload){ await acceptUpload(el); changed=true; }
      if(changed)await save();
    }catch(e){error=keepFailure(e);failed=true;}finally{busy=false;counting=null;if(changed||failed)render(el.id);}
  });
  // Files and folders dragged onto the sources are taken like the ones picked (BLIND-16): files join 「选择文件」; a folder, in the web
  // page, is the folder source with its paths kept (the desktop app reads folders where they are, so there its files join the files).
  const dropped = async items => {
    const files = [], folder = [];
    const read = entry => new Promise((resolve, reject) => entry.file(resolve, reject));
    const walk = async (entry, into) => {
      if (entry.isFile) { const file = await read(entry); Object.defineProperty(file, 'webkitRelativePath', { value: entry.fullPath.replace(/^\//, '') }); into.push(file); return; }
      const reader = entry.createReader();
      for (let batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject)); batch.length; batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))) {
        for (const child of batch) await walk(child, into);
      }
    };
    // An item with no entry (a browser that gives none) is still its file.
    for (const { entry, file } of items) {
      if (entry?.isDirectory) await walk(entry, native ? files : folder);
      else if (entry) files.push(await read(entry));
      else if (file) files.push(file);
    }
    if (folder.length) await acceptUpload({ dataset: { upload: 'directory' }, files: folder });
    if (files.length) await acceptUpload({ dataset: { upload: 'files' }, files });
    return folder.length + files.length > 0;
  };
  window.molisDropZone?.('.ob-sources', on => document.querySelector('.ob-sources')?.toggleAttribute('data-dropping', on));
  root.addEventListener('dragover', e => {
    if (!e.target.closest?.('.ob-sources') || busy || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
  });
  root.addEventListener('drop', async e => {
    if (!e.target.closest?.('.ob-sources') || busy || !e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    // The items are read now: the drop's list is gone once this handler waits.
    const items = [...e.dataTransfer.items].filter(item => item.kind === 'file').map(item => ({ entry: item.webkitGetAsEntry?.() || null, file: item.getAsFile() }));
    let changed = false;
    try { busy = true; render(); changed = await dropped(items); if (changed) await save(); }
    catch (failure) { error = keepFailure(failure); }
    finally { busy = false; counting = null; render(); }
  });
  root.addEventListener('invalid',showMissingBlankName,true);
  root.addEventListener('submit',submitBlankName);
  root.addEventListener('click',async e=>{
    const link=e.target.closest('a[href^="/locale"]');
    if(link){return;}
    // Size and “未读取” sit outside the name's label; the whole row is the choice.
    const rowHit=e.target.closest('.mw-file-row'); if(rowHit && !e.target.closest('label,button,a,input')){const box=rowHit.querySelector('input.mw-check'); if(box){box.click(); return;}}
    const headHit=e.target.closest('.mw-file-group__head'); if(headHit && !e.target.closest('button,a,input,label')){const foldBtn=headHit.querySelector('[data-fold]'); if(foldBtn){foldBtn.click(); return;}}
    const b=e.target.closest('button');if(!b||b.disabled)return;
    if(b.dataset.detailKind){showFileDetail(b);return;}
    if(b.dataset.action==='stop-scan'){stopCounting=true;if(scanningDirId&&native){invoke('context_directory_preview',{id:scanningDirId,days:0,cancel:true}).catch(()=>{});}return;}
    if(b.dataset.action==='continue-scan'){const dirTarget=b.dataset.continueDir?source(b.dataset.continueDir):pausedNativeDir();if(pausedScan||dirTarget){busy=true;error='';render();try{if(pausedScan)await runUploadCount(null,pausedScan);else if(dirTarget)await metadata(dirTarget,dirTarget.metadata?.total_entries||0);await save();}catch(err){error=keepFailure(err);}finally{busy=false;counting=null;render();}}return;}
    if(b.dataset.action==='continue-upload'){const paused=pausedUploads.get(b.dataset.continueUpload);if(paused){busy=true;error='';render();try{await runUploadCount(null,paused);pausedUploads.delete(b.dataset.continueUpload);await save();}catch(err){error=keepFailure(err);}finally{busy=false;counting=null;render();}}return;}
    if(b.dataset.moreFiles){scopeVisible[b.dataset.moreFiles]=(scopeVisible[b.dataset.moreFiles]||200)+400;render();return;}
    if(b.dataset.mrFilter){mrFilter=b.dataset.mrFilter;render();return;}
    if(b.dataset.secretKey){busy=true;error='';render();try{stopPolling();journey=await api(endpoint('secret'),{key:b.dataset.secretKey,decision:b.dataset.secretDecision});if(journey.phase==='reading')schedulePoll(800);}catch(err){error=keepFailure(err);}finally{busy=false;render();}return;}
    if(b.dataset.fold){if(folded.has(b.dataset.fold))folded.delete(b.dataset.fold);else folded.add(b.dataset.fold);render();return;}
    if(b.id==='cx-exit'){try{await saveQueue;if(firstRun)await api('/api/onboarding/dismiss',{kind:'first_run'});try{sessionStorage.removeItem(introKey);}catch{/* Ignore sessionStorage cleanup failure on exit. */}location.assign('/');}catch(err){error=keepFailure(err);render();}return;}
    if(b.id==='cx-theme'){const theme=document.documentElement.dataset.resolvedTheme==='dark'?'light':'dark';document.documentElement.dataset.theme=theme;document.documentElement.dataset.resolvedTheme=theme;try{localStorage.setItem('molis-work:theme',theme);}catch{/* Ignore localStorage failure while toggling onboarding theme. */}render();return;}
    if(b.dataset.open&&pickerOf(b.dataset.open)){document.getElementById('cx-upload-'+pickerOf(b.dataset.open))?.click();return;}
    if(b.dataset.open){expanded=expanded===b.dataset.open?null:b.dataset.open;render();const cfg=app.querySelector('.ob-source__cfg');arrival.arrive(cfg,[{opacity:0,transform:'translateY(-4px)'},{opacity:1,transform:'none'}],{duration:250});app.querySelector('#cx-browser-text')?.focus({preventScroll:true});return;}
    if(await sessionsAct(b))return;
    if(b.dataset.pick){
      const kind=b.dataset.pick, s=source(kind);
      // Left side only adds or locates; removal happens exclusively via × on the right pane.
      if(s.selected){ flashGroup(kind); return; }
      busy=true; error=''; render();
      try {
        if(grants[kind]?.state==='ready'){ await metadata(s); s.selected=Boolean(s.metadata); }
        else { await authorize(kind); if(grants[kind]?.state==='ready'){ await metadata(s); s.selected=Boolean(s.metadata); } }
        await save();
      } catch(err){ error=keepFailure(err); }
      finally { busy=false; render(); if(s.selected) flashGroup(kind); }
      return;
    }
    if(b.dataset.rangePick!==undefined){
      const days=Number(b.dataset.rangePick);
      busy=true; error=''; render();
      try {
        for(const kind of directories){
          const s=source(kind); if(!s) continue;
          const changed=(s.days??30)!==days; s.days=days;
          if(!changed||!s.selected||grants[kind]?.state!=='ready') continue;
          invalidateSource(s); delete s.metadata; s.excluded=[];
          await metadata(s); s.selected=Boolean(s.metadata);
        }
        await save();
      } catch(err){ error=keepFailure(err); }
      finally { busy=false; render(); }
      return;
    }
    if(b.dataset.remove){busy=true;render();try{await removeSource(b.dataset.remove);}catch(err){error=keepFailure(err);}finally{busy=false;render();}return;}
    if(b.dataset.removeFile){busy=true;render();try{await removeFileFromSource(b.dataset.removeFile, b.dataset.removePath);}catch(err){error=keepFailure(err);}finally{busy=false;render();}return;}
    if(b.dataset.cite){opener=b;await openCitationDialog(b.dataset.cite);return;}
    if(b.dataset.authorize||b.dataset.forget||b.dataset.refresh||b.dataset.skip||b.dataset.range||b.dataset.add){
      busy=true;error='';render();
      try{
        if(b.dataset.authorize){const kind=b.dataset.authorize;await authorize(kind);const s=source(kind);if(ready(s)){await metadata(s);s.selected=Boolean(s.metadata);}}
        else if(b.dataset.forget){const kind=b.dataset.forget;grants[kind]=await invoke('context_directory_forget',{id:kind});const s=source(kind);invalidateSource(s);delete s.metadata;delete s.path;s.selected=false;}
        else if(b.dataset.refresh){const s=source(b.dataset.refresh);folded.delete(s.kind);invalidateSource(s);await metadata(s);}
        else if(b.dataset.range){const s=source(b.dataset.range);folded.delete(s.kind);invalidateSource(s);s.days=Number(b.dataset.days);s.excluded=[];await metadata(s);}
        else if(b.dataset.skip)source(b.dataset.skip).selected=false;
        else if(b.dataset.add){journey.previewed=false;expanded=b.dataset.add==='directory'?'folder':b.dataset.add;}
        await save();
      }catch(err){error=keepFailure(err);}finally{busy=false;render();}return;
    }
    if(b.dataset.obTemplate){await globalThis.molisWorkOnboardingModel?.pick(b.dataset.obTemplate);return;}
    if(b.dataset.obModelAct){await globalThis.molisWorkOnboardingModel?.ui?.(b.dataset.obModelAct, b.dataset.obPickModel);return;}
    const action=b.dataset.action;if(!action)return;
    if (action === 'intro-next' || action === 'intro-back') {
      if (introStep === 'opening') { await leaveOpening('language'); return; }
      setIntro(action === 'intro-next' ? (introStep === 'language' ? 'appearance' : null) : (introStep === 'appearance' ? 'language' : 'appearance'));
      render();
      return;
    }
    if(action==='choose-account'){source('mail').selected=true;expanded='mail';render('cx-account');try{await save();}catch(err){error=keepFailure(err);render();}return;}
    if(action==='edit'){preserveEdits();if(editing){try{await saveDraft();}catch(err){error=keepFailure(err);render('cx-summary-editor');return;}}editing=!editing;render(editing?'cx-summary-editor':'cx-project-title');return;}
    if(action==='blank'||action==='materials-only'){materialsOnly=action==='materials-only';blank=true;error='';render('cx-blank-name');return;}
    if(action==='back'){blank=false;materialsOnly=false;error='';render();return;}
    if(action==='personal'){busy=true;render();try{await saveQueue;const result=await api('/api/onboarding/personal',{});location.assign(result.path);}catch(err){error=keepFailure(err);busy=false;render();}return;}
    if(action==='load-again'){journey=null;loadError='';error='';render();await load();return;}
    if(action==='model'||action==='model-back'||action==='model-save'||action==='model-test'){await globalThis.molisWorkOnboardingModel?.act(action);return;}
    if(action==='take-continue'){location.assign(projectLocation());return;}
    busy=true;error='';b.disabled=true;
    try{if(action==='new-journey')await restart();else if(action==='resume'){await save();const url=new URL(location.href);url.searchParams.set('journey',config.resume.id);url.searchParams.delete('oauth');location.assign(url);}else if(action==='skip-auth'){authGen+=1;clearTimeout(authTimer);authTimer=0;source('mail').selected=false;journey.auto_start=false;journey.oauth_status=undefined;await save();if(picked().length)await prepare();}else if(action==='sources'){journey.previewed=false;await save();}else if(action==='prepare')await prepare();else if(action==='connect')await connect(journey.previewed===true);else if(action==='start'||action==='retry')await start();else if(action==='restart')await reopen();else if(action==='adopt')await adopt();}
    catch(err){error=keepFailure(err);}finally{busy=false;b.disabled=false;render();}
  });
  dialog.addEventListener('click',async e=>{
    if(e.target===dialog||e.target.closest('[data-close]')){dialog.close();return;}
    const copyBtn=e.target.closest('[data-copy-hash]');
    if(copyBtn){
      try{await navigator.clipboard?.writeText(copyBtn.dataset.copyHash||'');}catch{/* clipboard may be unavailable */}
      copyBtn.innerHTML=glyph('check');
      setTimeout(()=>{copyBtn.innerHTML=glyph('copy');},1200);
      return;
    }
    const citeBtn=e.target.closest('[data-cite]');
    if(citeBtn){await openCitationDialog(citeBtn.dataset.cite);return;}
  });dialog.addEventListener('close',()=>opener?.focus());
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const target = e.target;
    if (target !== document.body && target?.id !== 'ob-title') return;
    // On the opening the first Enter ends the typing; the way on is there once the name has been typed.
    const opening = introStep === 'opening' ? app.querySelector('.opening') : null;
    if (opening && !opening.classList.contains('is-ready')) { e.preventDefault(); endOpeningTyping(); return; }
    const next = bar.querySelector('.ob-continue:not(:disabled)');
    if (next) { e.preventDefault(); next.click(); }
  });
  // Any key or click ends the opening's typing early; Enter (or the button) goes on.
  document.addEventListener('keydown', e => { if (introStep === 'opening' && e.key !== 'Enter' && e.key !== 'Tab') endOpeningTyping(); });
  app.addEventListener('click', e => { if (introStep === 'opening' && !e.target.closest('button')) endOpeningTyping(); });

  /* ───────── A model connected while this journey is open: read it again when the stage is showing the step. ───────── */
  let otherTabs = null;
  try { otherTabs = new BroadcastChannel('molis-work:model-ready'); } catch (unavailable) { otherTabs = null; }
  if (otherTabs) otherTabs.onmessage = () => {
    readConfig().then(latest => { config = latest; if (lastView === 'preview' || lastView === 'materials' || lastView === 'model') render(); }).catch(() => undefined);
  };
  /* ───────── Start ───────── */
  // The journey is read here, and again in place when the person asks after it could not be read (the error page's 「重试」).
  const load = async () => {try{
    config=await readConfig();await refreshGrants();
    const id=params.get('journey');
    if(id)journey=await api(contextPath+'/'+encodeURIComponent(id)+projectQuery);else await restart();
    if(journey.phase==='selecting'){journey.sources=kinds.map(kind=>journey.sources.find(s=>s.kind===kind)||({kind,selected:false,days:30}));await restoreUploadFiles();}
    await refreshSessions();if(journey.phase==='selecting'&&journey.existing&&params.get('sessions')==='1'){expanded='sessions';await useSessions();}
    if(journey.phase==='selecting'){const mail=source('mail');if(mail){const provider=mailProvider(mail);if(!mail.service_id&&provider)mail.service_id=provider.service_id;const conns=mailConnections(mail);if(!mail.connection_id&&conns.length===1)mail.connection_id=conns[0].connection_id;}}
    if(params.get('start')==='blank'||params.get('name')){blank=true;blankName=(params.get('name')||'').trim();}
    const oauth=params.get('oauth');if(oauth==='failed'||oauth==='cancelled'||journey.oauth_status==='failed'){error=journey.error||globalThis.t.text("workbench.context-onboarding.mail-not-connected-yet", { provider: mailAccountTitle(source('mail')) });expanded='mail';}
    render();if(desktop&&oauth&&!globalThis.molisWorkOpenExternalUrl){frame.dataset.screen='onboard';app.innerHTML='<div class="stage-single"><div class="stage-sheet"><div class="ob-error-page">'+empty({icon:oauth==='connected'?'check':'circle-alert',title:oauth==='connected'?globalThis.t.text("common.presentation.state.connected"):globalThis.t.text("workbench.context-onboarding.mail-not-connected-yet", { provider: mailAccountTitle(source('mail')) }),body:globalThis.t.text("workbench.context-onboarding.return-molis-work-import-picks-up-where-was")})+'</div></div></div>';return;}if(journey.oauth_status==='pending'&&globalThis.molisWorkOpenExternalUrl)scheduleAuth(1000);if(journey.phase==='complete'){if(takeHeld()){render();}else location.assign(projectLocation());}else if(!journey.requires_reselection&&(journey.phase==='reading'||journey.phase==='adopting'))await poll();else if(oauth==='connected'&&journey.auto_start)await prepare();
  }catch(e){loadError=e;error=keepFailure(e);render();}};
  (async()=>{try{
    arrival.mountCaption(document.querySelector('.arrival-titlebar > [data-caption]'));
    const arrived = (() => {
      try {
        const previous = sessionStorage.getItem('molis-work:arrived');
        sessionStorage.setItem('molis-work:arrived', '1');
        return previous;
      } catch { return null; }
    })();
    const mark = document.querySelector('.arrival-titlebar [data-wordmark]');
    if (introStep === 'opening' && arrived === 'login') {
      // Paint the same sheet while the journey loads. The normal render supplies its controls when ready.
      frame.dataset.screen = lastView = 'opening';
      app.innerHTML = opening().html;
      startOpening(true);
    } else if (introStep !== 'opening') {
      if (!arrived) arrival.typeWordmark(mark, {pace:'quick', delay:250});
      else arrival.settleWordmark(mark);
    }
  }catch(e){loadError=e;error=keepFailure(e);render();return;}await load();})();
})();
`;
