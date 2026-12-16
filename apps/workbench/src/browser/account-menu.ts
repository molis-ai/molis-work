import { icon, type PluginIconName } from '@molis-ai/molis-work-plugin-sdk/ui';
import type { AccountIdentity } from '../account-identity.js';

const uiText = globalThis.t;

export function requiredElement(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) throw new Error('Missing account element: ' + selector);
  return element;
}
function createAccountToast(): (text: string, failure?: unknown) => void {
  const toast = document.createElement('div');
  toast.className = 'mw-toast mw-account-toast'; toast.hidden = true;
  toast.setAttribute('role', 'status'); toast.setAttribute('aria-live', 'polite');
  document.body.append(toast);
  let toastTimer: ReturnType<typeof setTimeout> | undefined, pendingToast = '';
  let pendingFailure: unknown;
  const showToast = () => {
    if (!pendingToast || document.hidden) return;
    clearTimeout(toastTimer);
    if (pendingFailure !== undefined) {
      toast.hidden = false;
      molisWorkRequest.toast(toast, pendingFailure, pendingToast);
      pendingToast = '';
      pendingFailure = undefined;
      return;
    }
    toast.classList.remove('is-error');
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
  return (text, failure) => {
    pendingFailure = failure;
    pendingToast = text;
    showToast();
  };
}
function createAccountMenu() {
  const style = document.createElement('style');
  style.textContent = '.mw-account-popover{position:fixed;z-index:10000;width:264px;max-width:calc(100vw - 20px);box-sizing:border-box;padding:6px;border:0;border-radius:15px;background:var(--popover);color:var(--ink);box-shadow:var(--lift-3);font:13px/1.5 var(--font)}.mw-account-popover[hidden],.mw-account-popover [hidden]{display:none!important}.mw-account-popover :is(.mw-menu__item,.mw-account-sync){display:flex;align-items:center;gap:10px;width:100%;min-height:38px;box-sizing:border-box;padding:6px 10px;border:0;border-radius:10px;background:none;color:inherit;font-size:13.5px;font-weight:500;text-align:left;text-decoration:none;cursor:pointer}.mw-account-popover .mw-menu__item>svg{flex:none;width:16px;height:16px;color:var(--muted)}.mw-account-popover .mw-account-sync{gap:6px;font-size:12px;font-weight:400;color:var(--muted)}.mw-account-popover .mw-account-sync:is([data-sync-phase=conflict],[data-sync-phase=failed]){color:var(--red)}.mw-account-popover :is(.mw-menu__item,.mw-account-sync):is(:hover,:focus-visible){background:var(--nav-hover)}.mw-account-popover :is(.mw-menu__item,.mw-account-sync):focus-visible{outline:var(--focus-stroke);outline-offset:-2px}@media (pointer:coarse),(max-width:760px){.mw-account-popover :is(.mw-menu__item,.mw-account-sync),.mw-account-popover .mw-account-renew .mw-btn{min-height:44px}}.mw-account-popover button:disabled{opacity:.5;cursor:wait}.mw-account-popover hr{margin:6px 4px;border:0;border-top:1px solid var(--line)}.mw-account-summary{padding:8px 10px 10px}.mw-account-summary strong,.mw-account-summary small{display:block;overflow-wrap:anywhere}.mw-account-summary small{color:var(--muted);font-size:12px}.mw-account-note{margin:0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}.mw-account-renew[data-expired]{display:grid;gap:10px;padding:0 10px 10px}.mw-account-renew .mw-btn{width:100%;justify-content:center}.mw-account-popover[data-expired] .mw-account-sync{display:none}.mw-account-feedback{margin:6px 10px;font-size:12px;overflow-wrap:anywhere}.mw-account-feedback:empty{display:none}.mw-account-feedback[role=alert]{color:var(--red)}';
  document.head.append(style);
  style.textContent += '.mw-account-toast.is-error:not(.is-visible){display:none}.mw-account-toast{position:fixed;z-index:10001;inset-inline:0;bottom:28px;margin-inline:auto;pointer-events:none}';
  const announce = createAccountToast();
  const menu = document.createElement('div');
  menu.className = 'mw-account-popover'; menu.hidden = true; menu.id = 'mw-account-menu';
  menu.setAttribute('role', 'region'); menu.setAttribute('aria-label', uiText.text("workbench.account-menu.account"));
  const row = (attrs: string, glyph: PluginIconName) => '<button type="button" class="mw-menu__item" ' + attrs + '>' + icon(glyph) + '<span></span></button>';
  menu.innerHTML = '<div class="mw-account-summary"><strong data-menu-name></strong><small data-menu-email></small></div><div class="mw-account-renew" data-account-renew><p class="mw-account-note" data-account-expired-note hidden></p>' + row('data-personal-action="login"', 'key') + '</div><a class="mw-account-sync" data-sync-indicator hidden><span data-sync-indicator-label></span></a><hr>' + row('data-personal-action="spaces"', 'switch') + row('data-personal-action="switch"', 'user') + row('data-unified-account-link', 'cloud') + row('data-personal-action="logout"', 'logout') + '<p class="mw-account-feedback" role="status"></p><p class="mw-account-feedback" role="alert"></p>';
  for (const [action, label] of [['login', uiText.text('workbench.account.sign-in-register')], ['spaces', uiText.text('workbench.spaces.switch')], ['switch', uiText.text('workbench.account.switch-account')], ['logout', uiText.text('workbench.account.sign-out')]]) {
    requiredElement(menu, '[data-personal-action=' + action + '] > span').textContent = label;
  }
  // The menu's sync row says what the dot on the avatar says, in words, and goes to the details (sync-indicator.ts paints it).
  // Its address is set here, not in the markup: the settings page lists its own /settings links, and this is not one of them.
  const syncRow = requiredElement(menu, '.mw-account-sync'), syncDot = document.querySelector<HTMLElement>('[data-sync-indicator]');
  syncRow.setAttribute('href', '/settings/sync');
  if (syncDot?.dataset.syncPhase) {
    syncRow.hidden = syncDot.hidden; syncRow.dataset.syncPhase = syncDot.dataset.syncPhase; syncRow.title = syncDot.title;
    requiredElement(syncRow, '[data-sync-indicator-label]').textContent = syncDot.querySelector('[data-sync-indicator-label]')?.textContent ?? '';
  }
  // The Molis account (its own dialog, account.ts) was in the project's menu; the foot's account bar is where it is reached now.
  requiredElement(menu, '[data-unified-account-link] > span').textContent = uiText.text("workbench.account-menu.molis-account");
  // The workbench's own rows (通知, 记忆, 能力, 设置), where the page gives them: this menu is the bottom bar's first circle there.
  const rows = document.querySelector<HTMLTemplateElement>('template[data-account-menu-rows]');
  if (rows) requiredElement(menu, 'hr').before(rows.content);
  document.body.append(menu);
  const notice = document.createElement('div');
  notice.className = 'mw-account-popover'; notice.dataset.accountTransitionNotice = ''; notice.hidden = true;
  notice.style.cssText = 'inset-inline:0;bottom:28px;margin-inline:auto'; notice.setAttribute('role', 'status');
  notice.innerHTML = '<p class="mw-account-feedback" data-account-transition-message></p><button type="button" class="mw-menu__item" data-personal-action="cancel"></button>';
  requiredElement(notice, '[data-account-transition-message]').textContent = uiText.text("workbench.account-menu.switching-accounts-please-wait");
  requiredElement(notice, 'button').textContent = uiText.text("common.control.cancel"); document.body.append(notice);
  requiredElement(menu, '[data-unified-account-link] > span').dataset.unifiedAccountName = '';
  const paintStatic = () => {
    menu.setAttribute('aria-label', uiText.text("workbench.account-menu.account"));
    requiredElement(menu, '[data-personal-action=login] > span').textContent = uiText.text('workbench.account.sign-in-register');
    requiredElement(menu, '[data-personal-action=switch] > span').textContent = uiText.text('workbench.account.switch-account');
    requiredElement(menu, '[data-personal-action=logout] > span').textContent = uiText.text('workbench.account.sign-out');
    requiredElement(menu, '[data-unified-account-link] > span').textContent = uiText.text("workbench.account-menu.molis-account");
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
  const feedback = (text: string, error = false, failure?: unknown) => {
    const write = (target: HTMLElement) => {
      if (failure !== undefined) molisWorkRequest.show(target, failure, text);
      else target.textContent = text;
    };
    if (!error) showingLoading = false;
    write(requiredElement(menu, '[role="' + (error ? 'alert' : 'status') + '"]'));
    if (state().preparing && error && text) write(requiredElement(notice, '[data-account-transition-message]'));
  };
  const close = (focus = false) => {
    menu.hidden = true; links.forEach(a => a.setAttribute('aria-expanded', 'false'));
    // Choosing the account row closes its parent details; that hidden row cannot receive focus on Escape.
    if (focus) (trigger?.closest('details:not([open])')?.querySelector<HTMLElement>(':scope > summary') || trigger)?.focus();
  };
  const paint = () => {
    const {identity,space,busy,configured,expired} = state();
    const name = identity?.displayName || identity?.email || uiText.text("workbench.account-menu.not-signed");
    document.querySelectorAll('[data-personal-name]').forEach(el => { el.textContent = name; el.setAttribute('translate', identity ? 'no' : 'yes'); });
    // Expired, the bar's small line is a short word that fits; the whole sentence is its hover text and the menu's note.
    document.querySelectorAll<HTMLElement>('[data-personal-status]').forEach(el => {
      el.textContent = uiText.text(expired ? "workbench.account-menu.login-expired" : space === 'team' ? "workbench.spaces.team" : space === 'account' ? "workbench.account-menu.personal-space" : "workbench.account-menu.local-space");
      if (expired) el.title = uiText.text("workbench.account-menu.login-expired-toast"); else el.removeAttribute('title');
    });
    document.querySelectorAll('[data-account-compact-label]').forEach(el => { el.textContent = uiText.text(identity ? "workbench.account-menu.account" : "workbench.account-menu.sign"); });
    links.forEach(a => { if (a.hasAttribute('data-bar-you')) return; a.title = identity ? uiText.text("workbench.account-menu.manage-identity", { name }) : uiText.text("workbench.account-menu.sign-sign-up-molis-ai"); a.setAttribute('aria-label', a.title); });
    const menuName = requiredElement(menu,'[data-menu-name]'); menuName.textContent = name; menuName.translate = !identity;
    requiredElement(menu,'[data-menu-email]').textContent = identity?.email || uiText.text("workbench.account-menu.sign-manage-molis-account");
    const note = requiredElement(menu,'[data-account-expired-note]');
    note.hidden = !expired;
    note.textContent = expired ? uiText.text("workbench.account-menu.login-expired-note") : '';
    const login = requiredElement(menu,'[data-personal-action=login]');
    login.hidden = !!identity && !expired;
    requiredElement(login, 'span').textContent = uiText.text(expired ? 'workbench.account.sign-in-again' : 'workbench.account.sign-in-register');
    // Expired, 重新登录 is the one thing to do: the note and a bounded primary button form one block above the other rows,
    // and the sync row stays out of the menu (the note already says sync is paused; the avatar's dot still shows it).
    menu.toggleAttribute('data-expired', expired);
    requiredElement(menu,'[data-account-renew]').toggleAttribute('data-expired', expired);
    login.classList.toggle('mw-menu__item', !expired);
    login.classList.toggle('mw-btn', expired);
    login.classList.toggle('mw-btn--primary', expired);
    login.classList.toggle('mw-btn--md', expired);
    requiredElement(menu,'[data-personal-action=spaces]').hidden = !identity;
    requiredElement(menu,'[data-personal-action=switch]').hidden = !identity;
    requiredElement(menu,'[data-personal-action=logout]').hidden = !identity;
    menu.querySelectorAll<HTMLButtonElement>('[data-personal-action]').forEach(b => { b.disabled = busy || !configured; });
  };
  links.forEach(link => {
    link.setAttribute('aria-controls', menu.id); link.setAttribute('aria-expanded', 'false');
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!menu.hidden && trigger === link) { close(); return; }
      trigger = link; paint(); menu.hidden = false; link.setAttribute('aria-expanded', 'true');
      const rect = link.getBoundingClientRect();
      menu.style.left = Math.max(10, Math.min(rect.left, innerWidth - menu.offsetWidth - 10)) + 'px';
      // It grows away from what opened it: what is read after it opens never covers the circle under it.
      const above = rect.top > innerHeight / 2;
      menu.style.top = above ? 'auto' : rect.bottom + 9 + 'px';
      menu.style.bottom = above ? innerHeight - rect.top + 9 + 'px' : 'auto';
      if (!state().loaded) { feedback(uiText.text("workbench.account-menu.reading-account-status")); showingLoading = true; }
      [...menu.querySelectorAll<HTMLButtonElement>('button:not([hidden])')].find(button => button.getClientRects().length)?.focus(); refresh();
    });
  });
  // The Molis account opens its own dialog (account.ts): the menu steps aside and returns focus to its trigger so closing the dialog lands there.
  requiredElement(menu, '[data-unified-account-link]').addEventListener('click', () => close(true));
  // Sync details open in the SPA settings cover without reloading: close the menu so it does not float over the cover.
  requiredElement(menu, '.mw-account-sync').addEventListener('click', () => close());
  menu.addEventListener('click', event => { if ((event.target as Element).closest('.mw-menu__item')) close(); });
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
