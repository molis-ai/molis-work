import type { AccountIdentity } from '../account-identity.js';
import { syncDetailsHref } from './account-desktop-nav.js';

const uiText = globalThis.t;

export function requiredElement(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) throw new Error('Missing account element: ' + selector);
  return element;
}
function createAccountToast(): (text: string) => void {
  const toast = document.createElement('div');
  toast.className = 'mw-toast mw-account-toast'; toast.hidden = true;
  toast.setAttribute('role', 'status'); toast.setAttribute('aria-live', 'polite');
  document.body.append(toast);
  let toastTimer: ReturnType<typeof setTimeout> | undefined, pendingToast = '';
  const showToast = () => {
    if (!pendingToast || document.hidden) return;
    clearTimeout(toastTimer);
    toast.textContent = pendingToast;
    pendingToast = '';
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; toast.textContent = ''; }, 3000);
  };
  document.addEventListener('visibilitychange', showToast);
  addEventListener('focus', showToast);
  try {
    if (sessionStorage.getItem('molis-work-account-toast') === 'workbench.personal-account.signed-in') pendingToast = uiText.text("workbench.personal-account.signed-in");
    sessionStorage.removeItem('molis-work-account-toast');
    showToast();
  } catch { /* Storage may be unavailable; a toast is presentation only. */ }
  // An empty text drops a toast still waiting for the page to be seen (the thing it was about is over).
  return text => {
    pendingToast = text;
    showToast();
  };
}
function createAccountMenu() {
  const style = document.createElement('style');
  style.textContent = [
    '.mw-account-popover{position:fixed;z-index:10000;width:248px;max-width:calc(100vw - 24px);box-sizing:border-box;padding:8px;border:1px solid var(--control-border,var(--line));border-radius:var(--r-card,12px);background:var(--popover,var(--paper));color:var(--ink);box-shadow:inset 0 1px 0 var(--edge-highlight,transparent),var(--lift-2);font:13px/1.5 var(--font);animation:craft-drop var(--dur-hover,130ms) var(--ease-quint)}',
    '@media (prefers-reduced-motion:reduce){.mw-account-popover{animation:none}}',
    '.mw-account-popover[hidden]{display:none}',
    '.mw-account-popover[data-anonymous]{padding:12px}',
    '.mw-account-popover :is(button:not(.mw-btn),.mw-account-sync){display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;min-height:40px;padding:8px 10px;border:0;border-radius:var(--r-control,8px);background:transparent;color:inherit;text-decoration:none;font:inherit;cursor:pointer;text-align:left;transition:background-color var(--dur-hover,130ms) var(--ease-quint),color var(--dur-hover,130ms) var(--ease-quint)}',
    '.arrival-tools [data-account-link][aria-expanded=true]{background:var(--nav-hover);color:var(--ink);border-color:var(--line-strong)}',
    '.mw-account-popover .mw-account-sync[hidden]{display:none}',
    '.mw-account-popover .mw-account-sync{gap:6px;font-size:12px;color:var(--muted)}',
    '.mw-account-popover .mw-account-sync:is([data-sync-phase=conflict],[data-sync-phase=failed]){color:var(--red)}',
    '.mw-account-popover :is(button:not(.mw-btn),.mw-account-sync):hover{background:var(--nav-hover)}',
    '.mw-account-popover [data-personal-action=logout]:hover:not(:disabled){color:var(--red)}',
    '.mw-account-popover :is(button:not(.mw-btn),.mw-account-sync):focus-visible{outline:var(--focus-stroke);outline-offset:-2px}',
    '@media (pointer:coarse),(max-width:760px){.mw-account-popover :is(button:not(.mw-btn),.mw-account-sync),.mw-account-popover .mw-account-renew .mw-btn{min-height:44px}}',
    '.mw-account-popover button:disabled{opacity:.5;cursor:wait}',
    '.mw-account-summary{display:flex;align-items:center;gap:10px;padding:6px 8px 12px;margin-bottom:4px;border-bottom:1px solid var(--line)}',
    '.mw-account-popover[data-anonymous] .mw-account-summary{padding:2px 2px 12px;margin-bottom:0;border-bottom:0}',
    '.mw-account-avatar{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:999px;background:var(--surface-soft,var(--wash));border:1px solid var(--line);color:var(--ink-soft)}',
    '.mw-account-avatar svg{width:16px;height:16px}',
    '.mw-account-summary-copy{min-width:0;flex:1}',
    '.mw-account-summary strong,.mw-account-summary small{display:block;overflow-wrap:anywhere}',
    '.mw-account-summary strong{font-size:13px;font-weight:600;line-height:1.35;color:var(--ink)}',
    '.mw-account-summary small{margin-top:2px;color:var(--muted);font-size:12px;line-height:1.45}',
    '.mw-account-note{margin:0;color:var(--muted);font-size:12px;line-height:1.5;overflow-wrap:anywhere}',
    '.mw-account-note[hidden]{display:none}',
    '.mw-account-renew[data-expired]{display:grid;gap:10px;padding:6px 8px 12px;margin-bottom:4px;border-bottom:1px solid var(--line)}',
    '.mw-account-renew[data-anonymous]{display:grid;gap:8px;padding:0}',
    '.mw-account-popover[data-anonymous] [data-unified-account-link]{margin-top:6px}',
    '.mw-account-renew .mw-btn{width:100%;min-height:40px;justify-content:center}',
    '.mw-account-popover[data-expired] .mw-account-sync{display:none}',
    '.mw-account-feedback{margin:8px 8px 2px;font-size:12px;line-height:1.45;overflow-wrap:anywhere}',
    '.mw-account-popover[data-anonymous] .mw-account-feedback{margin:10px 2px 0}',
    '.mw-account-feedback:empty{display:none}',
    '.mw-account-feedback[role=alert]{color:var(--red)}',
    '.project-directory-topbar [data-account-link]{max-width:240px;gap:8px}',
    '.project-directory-topbar [data-personal-name]{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.project-directory-topbar [data-personal-status]{color:var(--muted);font-size:12px;white-space:nowrap}',
  ].join('');
  document.head.append(style);
  style.textContent += '.mw-account-toast{position:fixed;z-index:10001;inset-inline:0;bottom:28px;margin-inline:auto;pointer-events:none}';
  const announce = createAccountToast();
  style.textContent += '@media(max-width:480px){.project-directory-topbar [data-personal-status]{display:none}.project-directory-topbar [data-account-link]{flex-shrink:0;max-width:120px}.project-directory-topbar .brand{white-space:nowrap}}';
  const menu = document.createElement('div');
  menu.className = 'mw-account-popover'; menu.hidden = true; menu.id = 'mw-account-menu';
  menu.setAttribute('role', 'region'); menu.setAttribute('aria-label', uiText.text("workbench.account-menu.account"));
  const avatarIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
  menu.innerHTML = `<div class="mw-account-summary"><span class="mw-account-avatar" aria-hidden="true">${avatarIcon}</span><div class="mw-account-summary-copy"><strong data-menu-name></strong><small data-menu-email></small></div></div><div class="mw-account-renew" data-account-renew><p class="mw-account-note" data-account-expired-note hidden></p><button type="button" data-personal-action="login"></button></div><a class="mw-account-sync" data-sync-indicator hidden><span data-sync-indicator-label></span></a><button type="button" data-personal-action="spaces"></button><button type="button" data-personal-action="switch"></button><button type="button" data-personal-action="logout"></button><button type="button" data-unified-account-link><span data-unified-account-name></span></button><p class="mw-account-feedback" role="status"></p><p class="mw-account-feedback" role="alert"></p>`;
  for (const [action, label] of [['login', uiText.text('workbench.account.sign-in-register')], ['spaces', uiText.text('workbench.spaces.switch')], ['switch', uiText.text('workbench.account.switch-account')], ['logout', uiText.text('workbench.account.sign-out')]]) {
    requiredElement(menu, '[data-personal-action=' + action + ']').textContent = label;
  }
  // The menu's sync row says what the dot on the avatar says, in words, and goes to the details (sync-indicator.ts paints it).
  // Its address is set here, not in the markup: the settings page lists its own /settings links, and this is not one of them.
  const syncRow = requiredElement(menu, '.mw-account-sync'), syncDot = document.querySelector<HTMLElement>('[data-sync-indicator]');
  syncRow.setAttribute('href', syncDetailsHref(location.origin, document.documentElement.dataset.nativeDesktop === 'true'));
  if (syncDot?.dataset.syncPhase) {
    syncRow.hidden = syncDot.hidden; syncRow.dataset.syncPhase = syncDot.dataset.syncPhase; syncRow.title = syncDot.title;
    requiredElement(syncRow, '[data-sync-indicator-label]').textContent = syncDot.querySelector('[data-sync-indicator-label]')?.textContent ?? '';
  }
  // The Molis account (its own dialog, account.ts) was in the project's menu; the foot's account bar is where it is reached now.
  requiredElement(menu, '[data-unified-account-name]').textContent = uiText.text("workbench.account-menu.molis-account");
  document.body.append(menu);
  const notice = document.createElement('div');
  notice.className = 'mw-account-popover'; notice.dataset.accountTransitionNotice = ''; notice.hidden = true;
  notice.style.cssText = 'inset-inline:0;bottom:28px;margin-inline:auto'; notice.setAttribute('role', 'status');
  notice.innerHTML = '<p data-account-transition-message></p><button type="button" data-personal-action="cancel"></button>';
  requiredElement(notice, '[data-account-transition-message]').textContent = uiText.text("workbench.account-menu.switching-accounts-please-wait");
  requiredElement(notice, 'button').textContent = uiText.text("common.control.cancel"); document.body.append(notice);
  const paintStatic = () => {
    menu.setAttribute('aria-label', uiText.text("workbench.account-menu.account"));
    requiredElement(menu, '[data-personal-action=login]').textContent = uiText.text('workbench.account.sign-in-register');
    requiredElement(menu, '[data-personal-action=switch]').textContent = uiText.text('workbench.account.switch-account');
    requiredElement(menu, '[data-personal-action=logout]').textContent = uiText.text('workbench.account.sign-out');
    requiredElement(menu, '[data-unified-account-name]').textContent = uiText.text("workbench.account-menu.molis-account");
    requiredElement(notice, '[data-account-transition-message]').textContent = uiText.text("workbench.account-menu.switching-accounts-please-wait");
    requiredElement(notice, 'button').textContent = uiText.text("common.control.cancel");
  };
  paintStatic();
  return { menu, notice, announce };
}
interface AccountMenuState {
  identity: AccountIdentity | null;
  space: string; configured: boolean; loaded: boolean; busy: boolean; preparing: boolean;
  /** The login expired: this computer keeps the person and their space, cloud work waits for 重新登录. */
  expired: boolean;
}

/** Account presentation and keyboard/focus behavior; the account owner supplies its current state on every use. */
export function createAccountMenuController(state: () => AccountMenuState, refresh: () => void) {
  const links = [...document.querySelectorAll<HTMLElement>('[data-account-link]')];
  const {menu,notice,announce} = createAccountMenu();
  let trigger: HTMLElement | null = null, showingLoading = false;
  const feedback = (text: string, error = false) => {
    if (!error) showingLoading = false;
    requiredElement(menu, '[role="' + (error ? 'alert' : 'status') + '"]').textContent = text;
    if (state().preparing && error && text) requiredElement(notice, '[data-account-transition-message]').textContent = text;
  };
  const close = (focus = false) => {
    menu.hidden = true; links.forEach(a => a.setAttribute('aria-expanded', 'false'));
    // Choosing the account row closes its parent details; that hidden row cannot receive focus on Escape.
    if (focus) (trigger?.closest('details:not([open])')?.querySelector<HTMLElement>(':scope > summary') || trigger)?.focus();
  };
  const paint = () => {
    const {identity,space,busy,configured,expired} = state();
    const name = identity?.displayName || identity?.email || uiText.text(document.body.hasAttribute('data-local-workbench')
      ? "workbench.account-menu.local-user" : "workbench.account-menu.not-signed");
    document.querySelectorAll('[data-personal-name]').forEach(el => {
      el.textContent = !identity && el.closest('.arrival-tools') ? uiText.text("workbench.shell.not-signed") : name;
      el.setAttribute('translate', identity ? 'no' : 'yes');
    });
    // Expired, the bar's small line is a short word that fits; the whole sentence is its hover text and the menu's note.
    document.querySelectorAll<HTMLElement>('[data-personal-status]').forEach(el => {
      el.textContent = uiText.text(expired ? "workbench.account-menu.login-expired" : space === 'team' ? "workbench.spaces.team" : space === 'account' ? "workbench.account-menu.personal-space" : "workbench.account-menu.local-space");
      if (expired) el.title = uiText.text("workbench.account-menu.login-expired-toast"); else el.removeAttribute('title');
    });
    // The arrival bar's workspace switcher says the same kind, with what that kind means for storage and sync.
    const workspaceIcon = expired ? "alert" : space === 'team' ? "globe" : space === 'account' ? "cloud" : "home";
    const workspaceSub = expired ? "workbench.account.sign-in-again"
      : space === 'team' ? "workbench.chooser.workspace-team-sub"
        : space === 'account' ? "workbench.chooser.workspace-cloud-sub"
          : identity ? "workbench.chooser.workspace-local-signed-sub" : "workbench.chooser.workspace-local-sub";
    document.querySelectorAll<HTMLElement>('[data-workspace-sub]').forEach(el => { el.textContent = uiText.text(workspaceSub); });
    document.querySelectorAll<SVGUseElement>('[data-workspace-icon] use').forEach(el => el.setAttribute('href', '#icon-' + workspaceIcon));
    document.querySelectorAll('[data-account-compact-label]').forEach(el => { el.textContent = uiText.text(identity ? "workbench.account-menu.account" : "workbench.account-menu.sign"); });
    links.forEach(a => { a.title = identity ? uiText.text("workbench.account-menu.manage-identity", { name }) : uiText.text("workbench.account-menu.sign-sign-up-molis-ai"); a.setAttribute('aria-label', a.title); });
    const menuName = requiredElement(menu,'[data-menu-name]'); menuName.textContent = name; menuName.translate = !identity;
    requiredElement(menu,'[data-menu-email]').textContent = identity?.email || uiText.text("workbench.account-menu.sign-manage-molis-account");
    const note = requiredElement(menu,'[data-account-expired-note]');
    note.hidden = !expired;
    note.textContent = expired ? uiText.text("workbench.account-menu.login-expired-note") : '';
    const login = requiredElement(menu,'[data-personal-action=login]');
    const local = document.body.hasAttribute('data-local-workbench');
    requiredElement(menu, '[data-unified-account-link]').hidden = local;
    login.hidden = !!identity && !expired;
    login.textContent = uiText.text(expired ? 'workbench.account.sign-in-again' : 'workbench.account.sign-in-register');
    // Expired, 重新登录 is the one thing to do: the note and a bounded primary button form one block above the other rows,
    // and the sync row stays out of the menu (the note already says sync is paused; the avatar's dot still shows it).
    const anonymous = !identity && !expired;
    const primaryLogin = expired || anonymous;
    menu.toggleAttribute('data-expired', expired);
    menu.toggleAttribute('data-anonymous', anonymous);
    const renew = requiredElement(menu,'[data-account-renew]');
    renew.toggleAttribute('data-expired', expired);
    renew.toggleAttribute('data-anonymous', anonymous);
    login.classList.toggle('mw-btn', primaryLogin);
    login.classList.toggle('mw-btn--primary', primaryLogin);
    login.classList.toggle('mw-btn--md', primaryLogin);
    requiredElement(menu,'[data-personal-action=spaces]').hidden = !identity;
    requiredElement(menu,'[data-personal-action=switch]').hidden = !identity;
    requiredElement(menu,'[data-personal-action=logout]').hidden = !identity;
    // Explicit hidden override because menu buttons use display:flex.
    menu.querySelectorAll<HTMLButtonElement>('[data-personal-action]').forEach(b => { b.style.display = b.hidden ? 'none' : ''; b.disabled = busy || !configured; });
  };
  links.forEach(link => {
    link.setAttribute('aria-controls', menu.id); link.setAttribute('aria-expanded', 'false');
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!menu.hidden && trigger === link) { close(); return; }
      trigger = link; paint(); menu.hidden = false; link.setAttribute('aria-expanded', 'true');
      const rect = link.getBoundingClientRect();
      const preferredLeft = rect.left + rect.width / 2 > innerWidth / 2 ? rect.right - menu.offsetWidth : rect.left;
      menu.style.left = Math.max(12, Math.min(preferredLeft, innerWidth - menu.offsetWidth - 12)) + 'px';
      menu.style.top = Math.max(12, rect.top > innerHeight / 2 ? rect.top - menu.offsetHeight - 8 : Math.min(rect.bottom + 8, innerHeight - menu.offsetHeight - 12)) + 'px';
      if (!state().loaded) { feedback(uiText.text("workbench.account-menu.reading-account-status")); showingLoading = true; }
      [...menu.querySelectorAll<HTMLButtonElement>('button:not([hidden])')].find(button => button.getClientRects().length)?.focus(); refresh();
    });
  });
  // The Molis account opens its own dialog (account.ts): the menu steps aside and returns focus to its trigger so closing the dialog lands there.
  requiredElement(menu, '[data-unified-account-link]').addEventListener('click', () => close(true));
  // Sync details open in the SPA settings cover without reloading: close the menu so it does not float over the cover.
  requiredElement(menu, '.mw-account-sync').addEventListener('click', () => close());
  document.addEventListener('pointerdown', e => { const target = e.target; if (target instanceof Node && !menu.contains(target) && !links.some(a => a.contains(target))) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); close(true); } });
  document.addEventListener('molis-work:place-changed', () => close());
  addEventListener('molis:surface-interaction', () => close());
  addEventListener('blur', () => { if (!menu.hidden) close(); });
  addEventListener('resize', () => close());
  return {menu,notice,paint,feedback,announce,close: () => close(),clearLoading: () => { if (showingLoading) feedback(''); },
    setBusy(value: boolean) { document.querySelectorAll<HTMLButtonElement>('[data-personal-action]').forEach(button => { button.disabled = value && button.dataset.personalAction !== 'cancel'; }); },
  };
}
