import type {} from "@molis-ai/molis-work-plugin-sdk";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { StorageSpace, TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { icon, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { syncDetailsHref } from "./account-desktop-nav.js";
import type { AccountIdentity } from "../account-cache-key.js";
import { toastFailure } from "./browser-utils.js";
import { openPageDialog } from "./page-dialog.js";
import { subscribeShellEvents } from "./shell-event-stream.js";

const uiText = globalThis.t;

export function requiredElement(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) throw new Error("Missing account element: " + selector);
  return element;
}

function createAccountToast(): (text: string, failure?: unknown) => void {
  let pendingToast = "", pendingFailure: unknown;
  const showToast = () => {
    if (!pendingToast || document.hidden) return;
    if (pendingFailure !== undefined) toastFailure(pendingFailure, pendingToast);
    else window.molisToast?.(pendingToast);
    pendingFailure = undefined;
    pendingToast = "";
  };
  document.addEventListener("visibilitychange", showToast);
  addEventListener("focus", showToast);
  try {
    if (sessionStorage.getItem("molis-work-account-toast") === "workbench.personal-account.signed-in") pendingToast = uiText.text("workbench.personal-account.signed-in");
    sessionStorage.removeItem("molis-work-account-toast");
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
  const style = document.createElement("style");
  style.textContent = ".mw-account-popover{position:fixed;z-index:10000;width:264px;max-width:calc(100vw - 20px);box-sizing:border-box;padding:6px;border:0;border-radius:15px;background:var(--popover);color:var(--ink);box-shadow:var(--lift-3);font:13px/1.5 var(--font)}.mw-account-popover[hidden],.mw-account-popover [hidden]{display:none!important}.mw-account-popover :is(.mw-menu__item,.mw-account-sync){display:flex;align-items:center;gap:10px;width:100%;min-height:38px;box-sizing:border-box;padding:6px 10px;border:0;border-radius:10px;background:none;color:inherit;font-size:13.5px;font-weight:500;text-align:left;text-decoration:none;cursor:pointer}.mw-account-popover .mw-menu__item>svg{flex:none;width:16px;height:16px;color:var(--muted)}.mw-account-popover .mw-account-sync{gap:6px;font-size:12px;font-weight:400;color:var(--muted)}.mw-account-popover .mw-account-sync:is([data-sync-phase=conflict],[data-sync-phase=failed]){color:var(--red)}.mw-account-popover :is(.mw-menu__item,.mw-account-sync):is(:hover,:focus-visible){background:var(--nav-hover)}.mw-account-popover :is(.mw-menu__item,.mw-account-sync):focus-visible{outline:var(--focus-stroke);outline-offset:-2px}@media (pointer:coarse),(max-width:760px){.mw-account-popover :is(.mw-menu__item,.mw-account-sync),.mw-account-popover .mw-account-renew .mw-btn{min-height:44px}}.mw-account-popover button:disabled{opacity:.5;cursor:wait}.mw-account-popover hr{margin:6px 4px;border:0;border-top:1px solid var(--line)}.mw-account-summary{padding:8px 10px 10px}.mw-account-summary strong,.mw-account-summary small{display:block;overflow-wrap:anywhere}.mw-account-summary small{color:var(--muted);font-size:12px}.mw-account-note{margin:0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}.mw-account-renew[data-expired]{display:grid;gap:10px;padding:0 10px 10px}.mw-account-renew .mw-btn{width:100%;justify-content:center}.mw-account-popover[data-expired] .mw-account-sync{display:none}.mw-account-feedback{margin:6px 10px;font-size:12px;overflow-wrap:anywhere}.mw-account-feedback:empty{display:none}.mw-account-feedback[role=alert]{color:var(--red)}";
  document.head.append(style);
  const announce = createAccountToast();
  const menu = document.createElement("div");
  menu.className = "mw-account-popover"; menu.hidden = true; menu.id = "mw-account-menu";
  menu.setAttribute("role", "region"); menu.setAttribute("aria-label", uiText.text("workbench.account-menu.account"));
  const row = (attrs: string, glyph: PluginIconName) => '<button type="button" class="mw-menu__item" ' + attrs + ">" + icon(glyph) + "<span></span></button>";
  menu.innerHTML = '<div class="mw-account-summary"><strong data-menu-name></strong><small data-menu-email></small></div><div class="mw-account-renew" data-account-renew><p class="mw-account-note" data-account-expired-note hidden></p>' + row('data-personal-action="login"', "key") + '</div><a class="mw-account-sync" data-sync-indicator hidden><span data-sync-indicator-label></span></a><hr>' + row('data-personal-action="spaces"', "switch") + row('data-personal-action="switch"', "user") + row("data-unified-account-link", "cloud") + row('data-personal-action="logout"', "logout") + '<p class="mw-account-feedback" role="status"></p><p class="mw-account-feedback" role="alert"></p>';
  for (const [action, label] of [["login", uiText.text("workbench.account.sign-in-register")], ["spaces", uiText.text("workbench.spaces.switch")], ["switch", uiText.text("workbench.account.switch-account")], ["logout", uiText.text("workbench.account.sign-out")]]) {
    requiredElement(menu, "[data-personal-action=" + action + "] > span").textContent = label;
  }
  // The menu's sync row says what the dot on the avatar says, in words, and goes to the details (sync-indicator.ts paints it).
  // Its address is set here, not in the markup: the settings page lists its own /settings links, and this is not one of them.
  const syncRow = requiredElement(menu, ".mw-account-sync"), syncDot = document.querySelector<HTMLElement>("[data-sync-indicator]");
  syncRow.setAttribute("href", syncDetailsHref(location.origin, document.documentElement.dataset.nativeDesktop === "true"));
  if (syncDot?.dataset.syncPhase) {
    syncRow.hidden = syncDot.hidden; syncRow.dataset.syncPhase = syncDot.dataset.syncPhase; syncRow.title = syncDot.title;
    requiredElement(syncRow, "[data-sync-indicator-label]").textContent = syncDot.querySelector("[data-sync-indicator-label]")?.textContent ?? "";
  }
  // The Molis account (its own dialog, account.ts) was in the project's menu; the foot's account bar is where it is reached now.
  requiredElement(menu, "[data-unified-account-link] > span").textContent = uiText.text("workbench.account-menu.molis-account");
  // The page supplies the personal rows for the first circle on the bottom bar.
  const rows = document.querySelector<HTMLTemplateElement>("template[data-account-menu-rows]");
  if (rows) requiredElement(menu, "hr").before(rows.content);
  document.body.append(menu);
  const notice = document.createElement("div");
  notice.className = "mw-account-popover"; notice.dataset.accountTransitionNotice = ""; notice.hidden = true;
  notice.style.cssText = "inset-inline:0;bottom:calc(var(--helm-h, 0px) + 12px);margin-inline:auto"; notice.setAttribute("role", "status");
  notice.innerHTML = '<p class="mw-account-feedback" data-account-transition-message></p><button type="button" class="mw-menu__item" data-personal-action="cancel"></button>';
  requiredElement(notice, "[data-account-transition-message]").textContent = uiText.text("workbench.account-menu.switching-accounts-please-wait");
  requiredElement(notice, "button").textContent = uiText.text("common.control.cancel"); document.body.append(notice);
  requiredElement(menu, "[data-unified-account-link] > span").dataset.unifiedAccountName = "";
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
  const links = [...document.querySelectorAll<HTMLElement>("[data-account-link]")];
  const { menu, notice, announce } = createAccountMenu();
  let trigger: HTMLElement | null = null, showingLoading = false;
  const feedback = (text: string, error = false, failure?: unknown) => {
    const write = (target: HTMLElement) => {
      if (failure !== undefined) molisWorkRequest.show(target, failure, text);
      else target.textContent = text;
    };
    if (!error) showingLoading = false;
    write(requiredElement(menu, '[role="' + (error ? "alert" : "status") + '"]'));
    if (state().preparing && error && text) write(requiredElement(notice, "[data-account-transition-message]"));
  };
  const close = (focus = false) => {
    menu.hidden = true; links.forEach(a => a.setAttribute("aria-expanded", "false"));
    // Choosing the account row closes its parent details; that hidden row cannot receive focus on Escape.
    if (focus) (trigger?.closest("details:not([open])")?.querySelector<HTMLElement>(":scope > summary") || trigger)?.focus();
  };
  const paint = () => {
    const { identity, space, busy, configured, expired } = state();
    const name = identity?.displayName || identity?.email || uiText.text("workbench.account-menu.not-signed");
    document.querySelectorAll("[data-personal-name]").forEach(el => { el.textContent = name; el.setAttribute("translate", identity ? "no" : "yes"); });
    // Expired, the bar's small line is a short word that fits; the whole sentence is its hover text and the menu's note.
    document.querySelectorAll<HTMLElement>("[data-personal-status]").forEach(el => {
      el.textContent = uiText.text(expired ? "workbench.account-menu.login-expired" : space === "team" ? "workbench.spaces.team" : space === "account" ? "workbench.account-menu.personal-space" : "workbench.account-menu.local-space");
      if (expired) el.title = uiText.text("workbench.account-menu.login-expired-toast"); else el.removeAttribute("title");
    });
    document.querySelectorAll("[data-account-compact-label]").forEach(el => { el.textContent = uiText.text(identity ? "workbench.account-menu.account" : "workbench.account-menu.sign"); });
    links.forEach(a => { if (a.hasAttribute("data-bar-you")) return; a.title = identity ? uiText.text("workbench.account-menu.manage-identity", { name }) : uiText.text("workbench.account-menu.sign-sign-up-molis-ai"); a.setAttribute("aria-label", a.title); });
    const menuName = requiredElement(menu, "[data-menu-name]"); menuName.textContent = name; menuName.translate = !identity;
    requiredElement(menu, "[data-menu-email]").textContent = identity?.email || uiText.text("workbench.account-menu.sign-manage-molis-account");
    const note = requiredElement(menu, "[data-account-expired-note]");
    note.hidden = !expired;
    note.textContent = expired ? uiText.text("workbench.account-menu.login-expired-note") : "";
    const login = requiredElement(menu, "[data-personal-action=login]");
    login.hidden = !!identity && !expired;
    requiredElement(login, "span").textContent = uiText.text(expired ? "workbench.account.sign-in-again" : "workbench.account.sign-in-register");
    // Expired, 重新登录 is the one thing to do: the note and a bounded primary button form one block above the other rows,
    // and the sync row stays out of the menu (the note already says sync is paused; the avatar's dot still shows it).
    menu.toggleAttribute("data-expired", expired);
    requiredElement(menu, "[data-account-renew]").toggleAttribute("data-expired", expired);
    login.classList.toggle("mw-menu__item", !expired);
    login.classList.toggle("mw-btn", expired);
    login.classList.toggle("mw-btn--primary", expired);
    login.classList.toggle("mw-btn--md", expired);
    requiredElement(menu, "[data-personal-action=spaces]").hidden = !identity;
    requiredElement(menu, "[data-personal-action=switch]").hidden = !identity;
    requiredElement(menu, "[data-personal-action=logout]").hidden = !identity;
    menu.querySelectorAll<HTMLButtonElement>("[data-personal-action]").forEach(b => { b.disabled = busy || !configured; });
  };
  links.forEach(link => {
    link.setAttribute("aria-controls", menu.id); link.setAttribute("aria-expanded", "false");
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!menu.hidden && trigger === link) { close(); return; }
      trigger = link; paint(); menu.hidden = false; link.setAttribute("aria-expanded", "true");
      const rect = link.getBoundingClientRect();
      menu.style.left = Math.max(10, Math.min(rect.left, innerWidth - menu.offsetWidth - 10)) + "px";
      // It grows away from what opened it: what is read after it opens never covers the circle under it.
      const above = rect.top > innerHeight / 2;
      menu.style.maxHeight = Math.max(0, (above ? rect.top : innerHeight - rect.bottom) - 19) + "px";
      menu.style.overflowY = "auto";
      menu.style.top = above ? "auto" : rect.bottom + 9 + "px";
      menu.style.bottom = above ? innerHeight - rect.top + 9 + "px" : "auto";
      if (!state().loaded) { feedback(uiText.text("workbench.account-menu.reading-account-status")); showingLoading = true; }
      [...menu.querySelectorAll<HTMLButtonElement>("button:not([hidden])")].find(button => button.getClientRects().length)?.focus(); refresh();
    });
  });
  // The Molis account opens its own dialog (account.ts): the menu steps aside and returns focus to its trigger so closing the dialog lands there.
  requiredElement(menu, "[data-unified-account-link]").addEventListener("click", () => close(true));
  // Sync details open in the SPA settings cover without reloading: close the menu so it does not float over the cover.
  requiredElement(menu, ".mw-account-sync").addEventListener("click", () => close());
  menu.addEventListener("click", event => { if ((event.target as Element).closest(".mw-menu__item")) close(); });
  document.addEventListener("pointerdown", e => { const target = e.target; if (target instanceof Node && !menu.contains(target) && !links.some(a => a.contains(target))) close(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !menu.hidden) { e.preventDefault(); close(true); } });
  document.addEventListener("molis-work:place-changed", () => close());
  addEventListener("molis:surface-interaction", () => close());
  addEventListener("blur", () => { if (!menu.hidden) close(); });
  addEventListener("resize", () => close());
  return {
    menu, notice, paint, feedback, announce, close: () => close(), clearLoading: () => { if (showingLoading) feedback(""); },
    setBusy(value: boolean) { document.querySelectorAll<HTMLButtonElement>("[data-personal-action]").forEach(button => { button.disabled = value && button.dataset.personalAction !== "cancel"; }); },
  };
}

export function teamAiPanel(signal: AbortSignal) {
  const t = globalThis.t.text;
  const panel = document.createElement("fieldset");
  const title = document.createElement("legend");
  title.textContent = t("workbench.team-ai.title");
  const track = document.createElement("select");
  track.className = "mw-input";
  track.setAttribute("aria-label", t("workbench.team-ai.track"));
  track.add(new Option(t("workbench.team-ai.managed"), "managed"));
  track.add(new Option(t("workbench.team-ai.byok"), "byok"));
  const prompt = document.createElement("textarea");
  prompt.className = "mw-input";
  prompt.placeholder = t("workbench.team-ai.prompt");
  prompt.setAttribute("aria-label", prompt.placeholder);
  const run = document.createElement("button");
  run.type = "button";
  run.className = "mw-btn mw-btn--secondary";
  run.textContent = t("workbench.team-ai.invoke");
  const output = document.createElement("p");
  output.setAttribute("role", "status");
  let attempt: { requestId: string; prompt: string; track: string } | undefined;
  const unchanged = () => attempt?.prompt === prompt.value && attempt.track === track.value;
  const submit = async () => {
    if (!prompt.value.trim() || run.disabled) return;
    if (!attempt || attempt.prompt !== prompt.value || attempt.track !== track.value) {
      attempt = { requestId: crypto.randomUUID(), prompt: prompt.value, track: track.value };
    }
    run.disabled = true;
    output.textContent = t("workbench.team-ai.running");
    try {
      const result = await molisWorkRequest<{ label: string; text: string; truncated?: boolean }>("/api/team-ai", { method: "POST", body: attempt, key: attempt.requestId, signal });
      output.textContent = [result.label, result.text, ...(result.truncated ? [t("common.model.answer-truncated")] : [])].join("\n");
      attempt = undefined;
    } catch (error) {
      if (!signal.aborted) molisWorkRequest.show(output, error, t("workbench.spaces.unavailable"),
        unchanged() ? { retry: () => { if (unchanged()) void submit(); } } : undefined);
    } finally { run.disabled = false; }
  };
  const edited = () => {
    if (attempt && !unchanged()) {
      output.querySelector("[data-molis-failure-step=retry]")?.remove();
    }
  };
  prompt.addEventListener("input", edited);
  track.addEventListener("change", edited);
  run.addEventListener("click", submit);
  panel.append(title, track, prompt, run, output);
  return panel;
}

interface TeamMemoryEntry { id: string; text: string; publisherUserId: string; reviewedBy: string | null }
interface TeamMemoryPage {
  pending: { clientId: string; text: string }[];
  entries: TeamMemoryEntry[]; removed: string[]; cursor: number; hasMore: boolean;
  canManage: boolean; viewerUserId: string; teamId: string;
}

export function teamMemoryPanel(teamId: string, name: string, readOnly: boolean, signal: AbortSignal) {
  const t = globalThis.t.text;
  const panel = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = t("workbench.team-memory.title");
  const list = document.createElement("ul");
  const feedback = document.createElement("p");
  feedback.setAttribute("role", "status");
  panel.append(summary, feedback, list);
  const entries = new Map<string, TeamMemoryEntry>();
  let cursor = 0, generation = 0, reading = false, refreshAgain = false;
  const draft = document.createElement("textarea");
  let publish: HTMLButtonElement | undefined;
  let sending: { clientId: string; text: string } | undefined;
  let edit: { id: string; controller: AbortController } | undefined;
  const clear = () => {
    if (publish) publish.hidden = true;
    generation++; cursor = 0; entries.clear(); list.replaceChildren(); edit?.controller.abort();
  };
  const report = (error: unknown) => {
    const fallback = error && typeof error === "object" && "code" in error && error.code === "TEAM_PUBLICATION_CHANGED"
      ? t("workbench.team-memory.changed") : t("workbench.spaces.unavailable");
    molisWorkRequest.show(feedback, error, fallback);
  };
  const write = async (action: string, data: object) => {
    try {
      await molisWorkRequest("/api/team-memory/" + action, { method: "POST", signal, body: { teamId, ...data } });
    } finally {
      if (!signal.aborted) await refresh();
    }
  };
  const button = (label: string, click: () => Promise<void>) => {
    const el = document.createElement("button");
    el.type = "button"; el.className = "mw-btn mw-btn--secondary"; el.textContent = t(label);
    el.addEventListener("click", async () => {
      if (el.disabled || signal.aborted) return;
      el.disabled = true;
      try { await click(); } catch (error) { if (!signal.aborted) report(error); }
      finally { el.disabled = false; }
    });
    return el;
  };
  const paint = (page: TeamMemoryPage) => {
    const fragment = document.createDocumentFragment();
    if (publish) {
      publish.hidden = false;
      publish.textContent = t(page.pending.length ? "workbench.team-memory.separate" : "workbench.team-memory.publish");
    }
    for (const row of page.pending) {
      const item = document.createElement("li"), text = document.createElement("p"), state = document.createElement("small");
      text.textContent = row.text;
      state.textContent = t(readOnly ? "workbench.team-memory.pending-read-only" : "workbench.team-memory.pending", { name });
      item.append(text, state);
      if (!readOnly) item.append(button("workbench.team-memory.retry", () => write("retry", { clientId: row.clientId })));
      fragment.append(item);
      if (row.clientId === sending?.clientId && draft.value.trim() === sending.text) draft.value = "";
    }
    for (const row of entries.values()) {
      const item = document.createElement("li"), text = document.createElement("p");
      text.textContent = row.text;
      const by = document.createElement("small");
      by.textContent = row.publisherUserId + (row.reviewedBy ? " · " + t("workbench.team-memory.reviewed", { name: row.reviewedBy }) : "");
      item.append(text, by);
      if (row.publisherUserId === page.viewerUserId) item.append(button("workbench.team-memory.retract", () => write("retract", { id: row.id })));
      if (page.canManage) {
        if (!row.reviewedBy) item.append(button("workbench.team-memory.review", () => write("review", { id: row.id })));
        item.append(button("workbench.settings-memory.edit", async () => {
          edit = { id: row.id, controller: new AbortController() };
          const value = await openPageDialog({ title: t("workbench.settings-memory.edit") }, { initial: row.text, multiline: true, signal: AbortSignal.any([signal, edit.controller.signal]) });
          edit = undefined;
          if (typeof value === "string" && value.trim() && value !== row.text) await write("edit", { id: row.id, text: value.trim() });
        }));
        item.append(button("workbench.team-memory.unpublish", () => write("unpublish", { id: row.id })));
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
      let page: TeamMemoryPage;
      do {
        const query = new URLSearchParams({ teamId, after: String(cursor) });
        page = await molisWorkRequest<TeamMemoryPage>("/api/team-memory?" + query, { signal });
        if (started !== generation || signal.aborted || !panel.open || document.hidden) return;
        if (page.teamId !== teamId) throw new Error(t("workbench.spaces.unavailable"));
        for (const id of page.removed) { entries.delete(id); if (edit?.id === id) edit.controller.abort(); }
        for (const entry of page.entries) entries.set(entry.id, entry);
        cursor = page.cursor;
      } while (page.hasMore);
      feedback.textContent = ""; paint(page);
    } catch (error) {
      clear(); if (!signal.aborted) report(error);
    } finally {
      reading = false;
      if (refreshAgain) { refreshAgain = false; void refresh(); }
    }
  }
  if (!readOnly) {
    draft.className = "mw-input";
    draft.setAttribute("aria-label", t("workbench.team-memory.title"));
    publish = button("workbench.team-memory.publish", async () => {
      const text = draft.value.trim();
      if (!text) { draft.focus(); return; }
      if (await openPageDialog({ title: t("workbench.team-memory.confirm", { name }),
        body: t("workbench.team-memory.preview", { text }),
        confirmLabel: t("workbench.team-memory.publish") }, { signal }) !== true) return;
      // Only a new explicit confirmation mints an identity. Recovery always selects a saved intent by id.
      sending = { clientId: crypto.randomUUID(), text };
      await write("publish", { ...sending, confirmed: true });
      if (draft.value.trim() === text) draft.value = "";
      sending = undefined;
    });
    publish.hidden = true;
    panel.append(draft, publish);
  }
  let events: ReturnType<typeof subscribeShellEvents> | undefined;
  const stop = () => { events?.close(); events = undefined; clear(); };
  panel.addEventListener("toggle", () => {
    stop();
    if (!panel.open || signal.aborted) return;
    void refresh();
    events = subscribeShellEvents({ frame(event) { if ((event.kind === "platform" && event.topic === "sync") || event.kind === "reset") void refresh(); } });
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) clear(); else void refresh(); }, { signal });
  window.addEventListener("offline", clear, { signal });
  signal.addEventListener("abort", stop, { once: true });
  return panel;
}

const ROLE_LABEL = { OWNER: "workbench.spaces.owner", ADMIN: "workbench.spaces.admin", MEMBER: "workbench.spaces.member" } as const;

interface SpaceView {
  current: StorageSpace;
  teams: { space: StorageSpace; name: string }[];
  status: TeamSpaceStatus | null;
  unavailable: boolean;
  seatUnconfirmed: boolean;
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text) node.textContent = text;
  return node;
}

export type SpaceTarget = { kind: "local" | "personal" } | { kind: "team"; teamId: string };

export async function openTeamSpaceSwitcher(select: (target: SpaceTarget) => Promise<void>) {
  const t = globalThis.t.text;
  const dialog = element("dialog", "mw-dialog mw-dialog--form");
  const title = element("h2", "", t("workbench.spaces.switch"));
  title.id = "space-switcher-title";
  dialog.setAttribute("aria-labelledby", title.id);
  const header = element("header", "mw-form__header");
  header.append(title);
  const body = element("div", "mw-form__body");
  const feedback = element("p", "mw-muted", t("workbench.account-menu.reading-account-status"));
  feedback.setAttribute("role", "status");
  const footer = element("footer", "mw-form__footer");
  const close = element("button", "mw-btn mw-btn--secondary", t("common.control.close"));
  close.addEventListener("click", () => dialog.close());
  footer.append(close);
  const content = element("div", "mw-form mw-dialog__shell");
  content.append(header, body, footer);
  body.append(feedback);
  dialog.append(content);
  document.body.append(dialog);
  const controller = new AbortController();
  dialog.addEventListener("close", () => { controller.abort(); dialog.remove(); }, { once: true });
  dialog.showModal();
  try {
    const view = await molisWorkRequest<SpaceView>("/api/spaces?view=teams", { signal: controller.signal });
    if (!dialog.open) return;
    feedback.textContent = view.unavailable ? t("workbench.spaces.unavailable") : "";
    const label = element("label", "", t("workbench.spaces.space"));
    const choices = element("select", "mw-input");
    label.append(choices);
    choices.add(new Option(t("workbench.account-menu.local-space"), "local"));
    choices.add(new Option(t("workbench.account-menu.personal-space"), "personal"));
    for (const { space, name } of view.teams) choices.add(new Option(name, "team:" + space.teamId!));
    const currentTeam = view.current.teamId ?? "";
    const current = currentTeam ? "team:" + currentTeam : view.current.kind === "local" ? "local" : "personal";
    if (currentTeam && !view.teams.some(team => team.space.teamId === currentTeam)) choices.add(new Option(currentTeam, current));
    choices.value = current;
    const scope = element("p", "mw-muted");
    scope.id = "space-switcher-scope";
    scope.setAttribute("aria-live", "polite");
    choices.setAttribute("aria-describedby", scope.id);
    const showScope = () => {
      scope.textContent = choices.value === "local" ? t("workbench.spaces.local-scope")
        : choices.value === "personal" ? t("workbench.spaces.personal-scope") : t("workbench.spaces.team-scope");
    };
    showScope();
    body.prepend(label, scope);
    if (view.seatUnconfirmed) body.append(element("p", "mw-muted", t("workbench.spaces.read-only")));
    if (view.status) {
      const status = view.status;
      const fallback = t("workbench.spaces.unknown");
      const facts = [
        [t("workbench.spaces.role"), t(ROLE_LABEL[status.role])],
        [t("workbench.spaces.plan"), status.planCode ?? (status.active ? t("workbench.spaces.active") : t("workbench.spaces.expired"))],
        [t("workbench.spaces.storage"), t("workbench.spaces.bytes", { used: globalThis.format.number(status.usedBytes), limit: globalThis.format.number(status.limitBytes) })],
        [t("workbench.spaces.credits"), status.creditBalance != null ? globalThis.format.number(status.creditBalance) : fallback],
      ];
      const list = element("dl", "");
      for (const [label, value] of facts) list.append(element("dt", "mw-muted", label!), element("dd", "", value));
      body.append(list);
      if (status.active && status.seatAssigned) body.append(teamAiPanel(controller.signal));
      body.append(teamMemoryPanel(currentTeam, view.teams.find(team => team.space.teamId === currentTeam)?.name ?? currentTeam, status.readOnly, controller.signal));
      if (status.readOnly) body.append(element("p", "mw-muted", t("workbench.spaces.read-only")));
      for (const [label, url] of [[t("workbench.spaces.auth-console"), status.authConsoleUrl], [t("workbench.spaces.billing-console"), status.billingConsoleUrl]] as const) {
        if (!url) continue;
        let destination: URL;
        try { destination = new URL(url); } catch { continue; }
        if (destination.protocol !== "https:" && !isLoopbackHttpUrl(destination)) continue;
        const link = element("a", "mw-btn mw-btn--secondary", label);
        link.href = destination.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        body.append(link);
      }
    }
    const apply = element("button", "mw-btn mw-btn--primary", t("workbench.spaces.switch"));
    apply.disabled = true;
    choices.addEventListener("change", () => { showScope(); apply.disabled = choices.value === current; });
    apply.addEventListener("click", () => { dialog.close(); void select(choices.value === "local" || choices.value === "personal" ? { kind: choices.value } : { kind: "team", teamId: choices.value.slice(5) }); });
    footer.append(apply);
  } catch (error) {
    if (dialog.open) molisWorkRequest.show(feedback, error, t("workbench.spaces.unavailable"));
  }
}
