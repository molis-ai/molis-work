import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";

export type SpaceTarget = { kind: "local" | "personal" } | { kind: "team"; teamId: string };
interface SpaceDirectory {
  current: StorageSpace;
  teams: { space: StorageSpace; name: string }[];
  unavailable: boolean;
}

export const SPACE_MENU_STYLES = `
  .mw-account-popover [data-personal-action=spaces] > svg:last-child { margin-inline-start:auto; width:15px; height:15px }
  .mw-account-popover [data-personal-action=spaces][aria-expanded=true] { background:var(--nav-hover) }
  .mw-account-popover[data-under-spaces] { visibility:hidden; pointer-events:none }
  .mw-account-popover[data-space-menu] { width:210px; overflow:auto; overscroll-behavior:contain; z-index:10001 }
  .mw-account-popover[data-space-menu][data-compact] { width:264px }
  .mw-account-popover[data-space-menu] [role=menuitemradio] { padding-inline:13px }
  .mw-account-popover[data-space-menu] [aria-checked=true] { font-weight:600 }
  .mw-account-popover[data-space-menu] [aria-checked=true] svg { margin-inline-start:auto; color:var(--ink) }
  .mw-account-popover[data-space-menu] .mw-menu__item span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
  .mw-account-popover[data-space-menu] p { margin:6px 12px; color:var(--muted); font-size:12px }
  .mw-account-popover[data-space-menu] [data-back] { color:var(--muted); margin-bottom:4px }
  @media(prefers-reduced-motion:no-preference) {
    .mw-account-popover[data-space-menu]:not([hidden]) { animation:mw-space-in 135ms ease-out }
    @keyframes mw-space-in { from { opacity:0; translate:-3px 0 } }
  }
`;

function spaceName(view: SpaceDirectory): string {
  const { kind, teamId } = view.current;
  if (kind === "team") return view.teams.find(row => row.space.teamId === teamId)?.name || globalThis.t.text("workbench.spaces.team");
  return kind === "personal" ? globalThis.t.text("workbench.account-menu.personal-space") : globalThis.t.text("workbench.account-menu.local-space");
}

/** The title and switcher only need the space directory. */
export function bindSpaceMenu(account: HTMLElement, dismiss: () => void, select: (target: SpaceTarget) => Promise<void>) {
  const t = globalThis.t.text;
  const label = document.querySelector<HTMLElement>("[data-current-space]");
  const trigger = account.querySelector<HTMLButtonElement>("[data-personal-action=spaces]")!;
  const menu = document.createElement("div");
  menu.id = "mw-space-menu";
  menu.className = "mw-account-popover";
  menu.hidden = true;
  menu.dataset.spaceMenu = "";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", t("workbench.spaces.switch"));
  trigger.insertAdjacentHTML("beforeend", icon("chevron-right"));
  trigger.setAttribute("aria-controls", menu.id);
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-haspopup", "menu");
  document.body.append(menu);

  const back = document.createElement("button");
  back.type = "button";
  back.dataset.back = "";
  back.className = "mw-menu__item";
  back.setAttribute("role", "menuitem");
  back.innerHTML = icon("chevron-left");
  back.append(t("workbench.spaces.switch"));
  let hover: ReturnType<typeof setTimeout> | undefined, hovered = false;
  let request: Promise<SpaceDirectory> | undefined, owner: string | undefined;
  let generation = 0;
  const position = () => {
    if (menu.hidden) return;
    const parent = account.getBoundingClientRect(), row = trigger.getBoundingClientRect();
    const right = parent.right + 6;
    const compact = right + 210 > innerWidth - 10 && parent.left < 226;
    back.hidden = !compact;
    menu.toggleAttribute("data-compact", compact);
    account.toggleAttribute("data-under-spaces", compact);
    menu.style.maxHeight = Math.min(innerHeight - 20, compact ? Number.parseFloat(account.style.maxHeight) : innerHeight) + "px";
    menu.style.left = (compact ? parent.left : right + 210 <= innerWidth - 10 ? right : parent.left - 216) + "px";
    const bottom = parseFloat(account.style.bottom) > 0 ? parent.bottom : innerHeight - 10;
    menu.style.top = Math.max(10, Math.min(compact ? bottom : row.top - 6, bottom - menu.offsetHeight)) + "px";
  };
  const close = (restore = false) => {
    clearTimeout(hover);
    if (menu.hidden) return;
    generation++;
    menu.hidden = true;
    menu.replaceChildren();
    account.removeAttribute("data-under-spaces");
    trigger.setAttribute("aria-expanded", "false");
    if (restore) trigger.focus({ preventScroll: true });
  };
  back.onclick = () => close(true);
  const read = () => {
    if (request) return request;
    const pending = molisWorkRequest<SpaceDirectory>("/api/spaces?view=directory").finally(() => {
      if (request === pending) request = undefined;
    });
    request = pending;
    return pending;
  };
  const title = (name: string) => {
    if (!label) return;
    label.textContent = name;
    label.title = name;
  };
  const paint = (userId: string | undefined, space: string) => {
    const key = JSON.stringify([userId, space]);
    if (key === owner) return;
    owner = key;
    close();
    request = undefined;
    if (!label) return;
    if (space !== "team") {
      title(space === "account" ? t("workbench.account-menu.personal-space") : t("workbench.account-menu.local-space"));
      return;
    }
    title(t("workbench.spaces.team"));
    if (userId) void read().then(view => {
      if (owner === key && view.current.kind === "team") title(spaceName(view));
    }).catch(() => { /* Keep the space type offline. Opening the menu reads the directory again. */ });
  };
  const open = async (keyboard: boolean, viaHover = false) => {
    clearTimeout(hover);
    if (trigger.disabled || trigger.hidden || account.hidden) return;
    if (!menu.hidden && hovered && !viaHover) { hovered = false; return; }
    hovered = viaHover;
    const token = ++generation;
    const message = document.createElement("p");
    message.setAttribute("role", "status");
    message.textContent = t("workbench.account-menu.reading-account-status");
    menu.replaceChildren(back, message);
    trigger.scrollIntoView({ block: "nearest" });
    trigger.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    position();
    const option = (name: string, target: SpaceTarget, current: boolean) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "mw-menu__item";
      row.setAttribute("role", "menuitemradio");
      row.setAttribute("aria-checked", String(current));
      const text = document.createElement("span");
      text.textContent = name;
      row.title = name;
      row.append(text);
      if (current) row.insertAdjacentHTML("beforeend", icon("check"));
      row.onclick = () => {
        if (token !== generation || trigger.disabled) return;
        dismiss();
        if (!current) void select(target);
      };
      menu.append(row);
    };
    try {
      const view = await read();
      if (token !== generation) return;
      title(spaceName(view));
      const { kind, teamId } = view.current;
      option(t("workbench.account-menu.local-space"), { kind: "local" }, kind === "local");
      option(t("workbench.account-menu.personal-space"), { kind: "personal" }, kind === "personal");
      if (view.teams.length || kind === "team") menu.append(document.createElement("hr"));
      for (const { space, name } of view.teams) {
        if (space.teamId) option(name, { kind: "team", teamId: space.teamId }, teamId === space.teamId);
      }
      if (teamId && !view.teams.some(row => row.space.teamId === teamId)) option(spaceName(view), { kind: "team", teamId }, true);
      if (!view.unavailable) message.remove();
      else message.textContent = t("workbench.spaces.unavailable");
    } catch (error) {
      if (token !== generation) return;
      molisWorkRequest.show(message, error, t("workbench.spaces.unavailable"));
    }
    if (message.isConnected) {
      const retry = document.createElement("button");
      retry.className = "mw-menu__item";
      retry.type = "button";
      retry.setAttribute("role", "menuitem");
      retry.textContent = t("common.control.retry");
      retry.onclick = () => { hovered = false; void open(true); };
      menu.append(message, retry);
    }
    position();
    const current = menu.querySelector<HTMLButtonElement>("[aria-checked=true]") ?? menu.querySelector<HTMLButtonElement>("button:not([hidden])");
    if (keyboard || !back.hidden) current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: "nearest" });
  };
  trigger.onclick = event => {
    if (!menu.hidden && !hovered) close(true);
    else void open(event.detail === 0);
  };
  trigger.onpointerenter = event => {
    clearTimeout(hover);
    if (event.pointerType === "mouse" && menu.hidden && innerWidth >= 600) hover = setTimeout(() => void open(false, true), 200);
  };
  trigger.onpointerleave = () => clearTimeout(hover);
  account.addEventListener("scroll", position, { passive: true });
  account.addEventListener("pointerover", event => {
    if (menu.hidden) return;
    clearTimeout(hover);
    if (event.target instanceof Element && !trigger.contains(event.target) && event.target.closest(".mw-menu__item")) {
      hover = setTimeout(() => close(), 300);
    }
  });
  menu.onpointerenter = () => clearTimeout(hover);
  account.addEventListener("pointerleave", () => { if (!menu.hidden) clearTimeout(hover); });
  const keydown = (e: KeyboardEvent) => {
    if (account.hidden) return;
    if (!["Escape", "ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Tab"].includes(e.key)) return;
    const level = menu.hidden ? account : menu;
    const items = [...level.querySelectorAll<HTMLElement>(".mw-menu__item:not(:disabled), .mw-account-sync")].filter(el => el.getClientRects().length);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (!menu.hidden && (e.key === "Escape" || e.key === "ArrowLeft")) close(true);
    else if (menu.hidden && e.key === "ArrowRight" && document.activeElement === trigger) void open(true);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const base = index < 0 ? (e.key === "ArrowDown" ? -1 : 0) : index;
      items[(base + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === "Tab") { dismiss(); return; }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener("keydown", keydown, true);
  return { menu, close, paint };
}
