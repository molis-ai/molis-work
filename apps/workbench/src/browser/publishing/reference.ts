import type { FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssetRef } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import {
  PUSH_REFERENCE_KIND,
  type PushPreview,
  type PushPublishResult,
  type PushReference,
  type PushReferenceVersion,
  type PushTargetView,
  type PushWithdrawResult,
} from "@molis-ai/molis-work-contracts/platform/push-publication";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { dateArg, escapeHtml, icon, listArg, renderButton, renderMenuItem, renderSkeleton, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { anchorRect } from "../shell/pane-messages.js";
import { latestRead, type PublishingHost, type PublishingRequest, type ToPublishItem } from "./ports.js";

/* ───────── Shared version words & DOM diff highlighting ───────── */

type Versioned = { readonly version: AssetRef };
/** A version inside a sentence: its number, or the day it was fixed where its owner gives none. */
export const versionName = ({ version: { snapshot } }: Versioned): string =>
  snapshot.ordinal ? globalThis.t.text("workbench.publishing.version", { n: snapshot.ordinal }) : globalThis.t.text("workbench.publishing.version-of", { at: dateArg(snapshot.at, "month-day") });
/** The same, where it stands first or alone. */
export const versionHeading = ({ version: { snapshot } }: Versioned): string =>
  snapshot.ordinal ? globalThis.t.text("workbench.publishing.version-heading", { n: snapshot.ordinal }) : globalThis.t.text("workbench.publishing.version-of-heading", { at: dateArg(snapshot.at, "month-day") });
export const day = (at: string): string => globalThis.t.text("workbench.publishing.day", { at: dateArg(at, "month-day") });

const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, pre, tr";
/** Words, and each character of a script that puts no spaces between them. */
const PARTS = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|\s+/gu;
const blockWords = (element: Element) => element.textContent!.replace(/\s+/gu, " ").trim();
const blocksOf = (root: Element) => [...root.querySelectorAll<HTMLElement>(BLOCKS)].filter((block) => !block.querySelector(BLOCKS) && blockWords(block));
const compareParts = (before: readonly string[], after: readonly string[]) =>
  compareTexts(before.map((p) => p + "\n").join(""), after.map((p) => p + "\n").join("")).ops;

function markWords(before: string, block: HTMLElement): void {
  const parts = compareParts(before.match(PARTS) ?? [], blockWords(block).match(PARTS) ?? []);
  const line = document.createDocumentFragment();
  for (const { kind, line: part } of parts) {
    const last = line.lastChild, tag = kind === "insert" ? "INS" : kind === "delete" ? "DEL" : "#text";
    if (last?.nodeName === tag) last.textContent += part.text;
    else line.append(kind === "equal" ? part.text : Object.assign(document.createElement(tag), { textContent: part.text }));
  }
  block.replaceChildren(line);
}

/** Marks in `after`, as it is drawn, what it says otherwise than `before`: whole blocks that came or went, and the words that changed in the rest. */
export function markChanges(before: Element, after: Element): void {
  const old = blocksOf(before), now = blocksOf(after);
  let gone: HTMLElement[] = [];
  const came: HTMLElement[] = [];
  const went = (block: HTMLElement) => { const copy = block.cloneNode(true) as HTMLElement; copy.classList.add("publish-went"); return copy; };
  const close = () => {
    while (gone.length && came.length) {
      const was = gone.shift()!, block = came.shift()!;
      if (block.matches("tr") && was.children.length === block.children.length)
        [...block.children].forEach((cell, at) => blockWords(was.children[at]!) !== blockWords(cell) && markWords(blockWords(was.children[at]!), cell as HTMLElement));
      else markWords(blockWords(was), block);
    }
    for (const block of came.splice(0)) block.classList.add("publish-came");
  };
  for (const op of compareParts(old.map(blockWords), now.map(blockWords))) {
    if (op.kind === "delete") gone.push(old[op.before - 1]!);
    else if (op.kind === "insert") came.push(now[op.after - 1]!);
    else {
      const left = (close(), gone);
      gone = [];
      for (const block of left) now[op.after - 1]!.before(went(block));
    }
  }
  close();
  (now.at(-1) ?? after.lastElementChild)?.after(...gone.map(went));
}

/* ───────── Project read-only reference pages ───────── */

export interface ReferencePagesHost extends Pick<PublishingHost, "showToast"> {
  readonly ask: PublishingRequest;
  readonly projectId: string;
  readonly renderFilePreview: typeof import("@molis-ai/molis-work-design-system").renderFilePreviewHtml;
  open(reference: PushReference): void;
  openCopy(open: PlacementOpen, title: string): void;
  /** What the project uses changed: the directory reads it again. */
  changed(): void;
}
interface Opened {
  readonly file: FileContent;
  readonly related?: readonly (PushReference | null)[];
}

const refAct = (label: string, name: string, more: Partial<Parameters<typeof renderButton>[0]> = {}) =>
  renderButton({ variant: "secondary", size: "sm", label, ...more, attrs: { "data-reference": name, ...more.attrs } });
const refStrip = (words: string, controls: string, more = "") => `<div class="publish-strip"><p>${words}${more}</p>${controls}</div>`;
const refFailed = () => `<div class="publish-strip"><p role="alert" data-reference-problem></p>${refAct(globalThis.t.text("common.control.retry"), "again")}</div>`;

function openVersionsPopover(
  anchor: HTMLElement,
  versions: readonly PushReferenceVersion[],
  usedUuid: string,
  shownUuid: string,
  onLook: (uuid: string) => void,
): void {
  const t = globalThis.t;
  const menu = document.createElement("div");
  menu.className = "mw-menu publish-versions";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "menu");
  menu.ariaLabel = t.text("workbench.publishing.versions");
  let picked = false;
  for (const { version, published_at, withdrawn_at } of versions) {
    menu.insertAdjacentHTML(
      "beforeend",
      renderMenuItem({ label: versionHeading({ version }), shortcut: withdrawn_at ? t.text("workbench.publishing.withdrawn") : version.asset_uuid === usedUuid ? t.text("workbench.publishing.in-use") : day(published_at) }),
    );
    const item = menu.lastElementChild as HTMLElement;
    item.role = "menuitemradio";
    item.ariaChecked = String(version.asset_uuid === shownUuid);
    item.onclick = () => { picked = true; menu.hidePopover(); onLook(version.asset_uuid); };
  }
  document.body.append(menu);
  menu.showPopover();
  const box = anchor.getBoundingClientRect();
  menu.style.left = Math.max(10, Math.min(box.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 10)) + "px";
  menu.style.top = Math.min(box.bottom + 5, innerHeight - 120) + "px";
  menu.style.maxHeight = innerHeight - parseFloat(menu.style.top) - 12 + "px";
  anchor.ariaExpanded = "true";
  menu.querySelector("button")?.focus();
  let outside = false;
  const onPointerDown = (event: PointerEvent) => { if (!menu.contains(event.target as Node)) outside = true; };
  document.addEventListener("pointerdown", onPointerDown, true);
  menu.addEventListener("toggle", (event) => {
    if (event.newState !== "closed") return;
    document.removeEventListener("pointerdown", onPointerDown, true);
    const hadFocus = menu.contains(document.activeElement);
    menu.remove();
    anchor.ariaExpanded = "false";
    if (!picked && !outside && (hadFocus || document.activeElement === document.body) && anchor.isConnected) anchor.focus({ preventScroll: true });
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); menu.hidePopover(); if (anchor.isConnected) anchor.focus({ preventScroll: true }); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...menu.querySelectorAll("button")];
    event.preventDefault();
    items[(items.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  });
}

function renderReferenceControls(
  reference: PushReference,
  version: PushReferenceVersion,
  newest: PushReferenceVersion | undefined,
  looking: string,
  marking: boolean,
  hasUsedContent: boolean,
  copyLost: boolean,
  canSwitch: boolean,
): string {
  const t = globalThis.t;
  if (copyLost && !version.withdrawn_at) return refStrip(escapeHtml(t.text("workbench.publishing.copy-unknown")), refAct(t.text("workbench.publishing.try-again"), "copy"));
  if (looking) {
    return refStrip(
      escapeHtml(t.text("workbench.publishing.looking-at", { version: versionName(version), used: versionName({ version: reference.version }) })),
      `${version.withdrawn_at || !hasUsedContent ? "" : renderSwitch({ checked: marking, label: t.text("workbench.publishing.mark-changes"), attrs: { "data-reference-mark": "" } })}${refAct(t.text("workbench.publishing.not-now"), "look", { variant: "ghost" })}${
        version.withdrawn_at ? "" : refAct(t.text("workbench.publishing.switch-to", { version: versionName(version) }), "switch", { variant: "primary", disabled: !canSwitch })
      }`,
    );
  }
  if (reference.state === "newer_available" && newest) {
    return refStrip(
      escapeHtml(t.text("workbench.publishing.newer", { version: versionHeading(newest) })),
      refAct(t.text("workbench.publishing.look"), "look", { attrs: { "data-version": newest.version.asset_uuid } }),
      ` <small>${escapeHtml(day(newest.published_at))}</small>`,
    );
  }
  return "";
}

function renderReferenceBody(
  version: PushReferenceVersion,
  newest: PushReferenceVersion | undefined,
  now: Opened | undefined,
  problem: unknown,
  preview: (file: FileContent) => string,
): string {
  const t = globalThis.t;
  if (version.withdrawn_at) {
    return `<div class="publish-gone"><h2>${escapeHtml(t.text("workbench.publishing.version-withdrawn"))}</h2><p>${escapeHtml(t.text("workbench.publishing.withdrawn-here"))}</p>${
      newest ? refAct(t.text("workbench.publishing.look-at", { version: versionName(newest) }), "look", { variant: "primary", attrs: { "data-version": newest.version.asset_uuid } }) : ""
    }</div>`;
  }
  if (problem) return refFailed();
  if (!now) return `<div aria-busy="true">${renderSkeleton({ className: "publish-sk" }).repeat(4)}</div>`;
  const related = now.related?.length
    ? `<section class="publish-related"><h2>${escapeHtml(t.text("workbench.publishing.related"))}</h2>${now.related.map((one, at) =>
        one ? `<button type="button" class="publish-row" data-reference="related" data-at="${at}">${icon("file")}<span>${escapeHtml(one.version.snapshot.title)}</span></button>`
          : `<p class="publish-note">${escapeHtml(t.text("workbench.publishing.related-not-here"))}</p>`,
      ).join("")}</section>`
    : "";
  return `<div class="file-preview publish-text" data-reference-text>${preview(now.file)}</div>${related}`;
}

function mountReferencePage(root: HTMLElement, id: string, host: ReferencePagesHost) {
  const t = globalThis.t, here = { project_id: host.projectId, reference_id: id }, opened = new Map<string, Opened>(), life = new AbortController();
  let reference: PushReference | null = null, versions: readonly PushReferenceVersion[] = [], looking = "", marking = true, problem: unknown = null, readSeq = 0;
  let choosing = false;
  const parts = new Map<string, string>();
  const copies = new Map<string, { readonly request_id: string; lost?: boolean }>();
  const used = () => reference!.version.asset_uuid;
  const shown = () => versions.find(({ version }) => version.asset_uuid === (looking || used()));
  const newest = () => versions.find(({ withdrawn_at }) => !withdrawn_at);
  const canSwitch = () => Boolean(looking && !choosing && !problem && opened.has(looking));
  const preview = (file: FileContent) => host.renderFilePreview({ ...file, truncated: false }, { escape: escapeHtml, text: t.text });

  const write = (part: "head" | "strip" | "text", html: string, more = "") => {
    if (parts.get(part) === html + more) return null;
    parts.set(part, html + more);
    const place = root.querySelector<HTMLElement>(`[data-part="${part}"]`)!;
    const held = place.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.reference : undefined;
    place.innerHTML = html;
    if (held) (place.querySelector<HTMLElement>(`[data-reference="${held}"]`) ?? root.querySelector<HTMLElement>("[data-reference]"))?.focus({ preventScroll: true });
    return place;
  };
  const draw = () => {
    if (!root.isConnected && !root.parentElement) return;
    if (!parts.size) root.innerHTML = '<div class="publish-page"><header data-part="head"></header><div class="publish-page__body"><article><h1></h1><div data-part="strip"></div><div data-part="text"></div></article></div></div>';
    const version = reference && shown();
    if (!version) write("text", problem ? refFailed() : renderSkeleton({ className: "publish-sk" }).repeat(4));
    else {
      const gone = Boolean(version.withdrawn_at), title = version.version.snapshot.title, before = looking && marking ? opened.get(used()) : undefined;
      const copy = copies.get(version.version.asset_uuid);
      write("head", `<span>${escapeHtml(t.text(gone ? "workbench.publishing.from-personal" : "workbench.publishing.read-only-from-personal"))}</span><button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-reference="versions" aria-haspopup="menu" aria-expanded="false">${escapeHtml(versionHeading(version))}${icon("chevron-down")}</button>${
        gone || !opened.has(version.version.asset_uuid) ? "" : refAct(t.text("workbench.publishing.save-copy"), "copy", { variant: "ghost", icon: "edit", className: "publish-copy", disabled: Boolean(copy && !copy.lost) })
      }`);
      root.querySelector("h1")!.textContent = title;
      write("strip", gone && !looking ? "" : renderReferenceControls(reference!, version, newest(), looking, marking, opened.has(used()), Boolean(copy?.lost), canSwitch()));
      const text = write("text", renderReferenceBody(version, newest(), opened.get(version.version.asset_uuid), problem, preview), before ? used() : "");
      const now = text?.querySelector<HTMLElement>("[data-reference-text]");
      if (now && before) { const old = document.createElement("div"); old.innerHTML = preview(before.file); markChanges(old, now); }
      const own = now?.querySelector<HTMLElement>(":scope > * > h1:first-child, :scope > h1:first-child");
      if (own?.textContent!.trim() === title.trim()) own.hidden = true;
      root.dataset.assistantContext = JSON.stringify({ plugin_id: "system.placement", object: { kind: PUSH_REFERENCE_KIND, id, title } });
    }
    const said = root.querySelector<HTMLElement>("[data-reference-problem]");
    if (said) molisWorkRequest.show(said, problem, t.text("workbench.publishing.could-not-read"));
  };
  const load = async (uuid: string) => {
    if (opened.has(uuid) || versions.find(({ version }) => version.asset_uuid === uuid)?.withdrawn_at) return;
    const content = await host.ask<Opened>("open", { ...here, version_uuid: uuid }, { signal: life.signal, look: true });
    if (!versions.find(({ version }) => version.asset_uuid === uuid)?.withdrawn_at) opened.set(uuid, content);
  };
  const read = async () => {
    const seq = ++readSeq;
    let target = "";
    try {
      const next = await host.ask<{ reference: PushReference; versions: PushReferenceVersion[] }>("reference", here, { signal: life.signal, look: true });
      if (life.signal.aborted || seq !== readSeq) return;
      ({ reference, versions } = next);
      for (const { version, withdrawn_at } of versions) if (withdrawn_at) opened.delete(version.asset_uuid);
      if (looking && (looking === used() || !versions.some(({ version }) => version.asset_uuid === looking))) looking = "";
      problem = null; draw();
      if (looking) {
        try { await load(used()); } catch (error) {
          if (life.signal.aborted) return;
          if (reference && (looking || used()) === used() && !opened.has(used())) { problem = error; draw(); return; }
        }
      }
      target = looking || used();
      await load(target);
    } catch (error) {
      if (life.signal.aborted) return;
      if (target ? !reference || (looking || used()) !== target || opened.has(target) : seq !== readSeq) return;
      problem = error;
    }
    draw();
  };
  const look = async (uuid: string) => {
    const target = uuid || used();
    looking = target === used() ? "" : target; problem = null; draw();
    try { await load(target); } catch (error) {
      if (life.signal.aborted || !reference || (looking || used()) !== target || opened.has(target)) return;
      problem = error;
    }
    draw();
  };
  const use = async (uuid: string, undo = "") => {
    choosing = true; draw();
    try {
      const { reference: chosen } = await host.ask<{ reference: PushReference }>("choose", { ...here, version_uuid: uuid });
      // The write has its own receipt. A failed refresh cannot turn it into a different version.
      reference = chosen;
      if (looking === uuid) looking = "";
      if (!life.signal.aborted) await read();
      host.changed();
      const before = used() === uuid && versions.some(({ version, withdrawn_at }) => version.asset_uuid === undo && !withdrawn_at);
      host.showToast(t.text("workbench.publishing.switched", { version: versionName(chosen) }), before ? {
        undo: () => choosing || used() !== uuid ? host.showToast(t.text("common.error.conflict"), true) : void use(undo),
      } : {});
    } catch (error) { host.showToast(error, true); }
    finally { choosing = false; draw(); }
  };
  const save = async () => {
    const uuid = looking || used();
    const prior = copies.get(uuid);
    if (!opened.has(uuid) || (prior && !prior.lost)) return;
    const asked = { request_id: prior?.request_id ?? crypto.randomUUID(), lost: false };
    copies.set(uuid, asked); draw();
    try {
      const { open, title } = await host.ask<{ open: PlacementOpen; title: string }>("save-copy", { ...here, version_uuid: uuid, request_id: asked.request_id });
      copies.delete(uuid);
      const edit = () => host.openCopy(open, title);
      const hereStill = !life.signal.aborted && root.checkVisibility() && (looking || used()) === uuid;
      host.showToast(t.text("workbench.publishing.copy-saved"), hereStill ? {} : { action: { label: t.text("common.control.open"), onClick: edit } });
      if (hereStill) edit();
    } catch (error) {
      if (stepOf(error) === "check_result") asked.lost = true;
      else {
        // A failed retry says nothing about the first attempt if its answer was lost.
        if (prior?.lost) copies.set(uuid, prior); else copies.delete(uuid);
        host.showToast(error, true);
      }
    }
    draw();
  };
  root.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-reference]");
    if (!button) return;
    switch (button.dataset.reference) {
      case "versions": return openVersionsPopover(button, versions, used(), looking || used(), (uuid) => void look(uuid));
      case "look": return void look(button.dataset.version ?? used());
      case "again": problem = null; draw(); return void read();
      case "related": return host.open(opened.get(looking || used())!.related![Number(button.dataset.at)]!);
      case "switch": if (canSwitch()) void use(looking, used()); return;
      case "copy": return void save();
    }
  }, { signal: life.signal });
  root.addEventListener("change", (event) => {
    if (!(event.target as HTMLElement).matches("[data-reference-mark]")) return;
    marking = (event.target as HTMLInputElement).checked;
    draw(); root.querySelector<HTMLElement>("[data-reference-mark]")?.focus();
  }, { signal: life.signal });
  draw();
  void read();
  return { root, read, dispose: () => life.abort() };
}

/**
 * A version of the person's own material as a project reads it: read-only, on one page, where a newer one is looked at before the project
 * takes it, and where a copy of the project's own is made. One page for each reference open in a tab.
 */
export function mountReferencePages(host: ReferencePagesHost) {
  const pages = new Map<string, ReturnType<typeof mountReferencePage>>();
  return {
    sync(open: readonly { readonly id: string; readonly root: HTMLElement }[]) {
      for (const [id, one] of pages) if (!open.some((tab) => tab.id === id && tab.root === one.root)) { one.dispose(); pages.delete(id); }
      for (const { id, root } of open) if (!pages.has(id)) pages.set(id, mountReferencePage(root, id, host));
    },
    read: () => pages.forEach((one) => void one.read()),
  };
}

/* ───────── Where each version went popover ───────── */

/** Every version of one object that went somewhere: which projects, who uses it, taking it back. Under the words it is opened from. */
export function openSent(anchor: HTMLElement, item: ToPublishItem, host: { readonly ask: PublishingRequest; changed(): Promise<void> } & Pick<PublishingHost, "showToast">): void {
  const t = globalThis.t, subject = { kind: item.kind, id: item.id };
  const menu = document.createElement("div");
  menu.className = "mw-menu publish-sent";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "dialog");
  menu.ariaLabel = t.text("workbench.publishing.where-it-went", { title: item.title });
  menu.innerHTML = renderSkeleton({ className: "publish-sk" }).repeat(3);
  document.body.append(menu);
  const at = anchorRect(anchor);
  menu.style.top = Math.min(at.bottom + 6, innerHeight - 120) + "px";
  menu.style.maxHeight = innerHeight - parseFloat(menu.style.top) - 12 + "px";
  menu.showPopover();
  menu.style.left = Math.max(10, Math.min(at.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 10)) + "px";
  const reads = latestRead();
  menu.addEventListener("toggle", (event) => {
    if (event.newState !== "closed") return;
    reads.abort(); menu.remove();
    if (!anchor.inert && !anchor.closest("[inert]")) anchor.focus({ preventScroll: true });
  });

  let targets: readonly PushTargetView[] = [], projects: PushPreview["projects"] = [], asking = "";
  const act = (label: string, name: string, version: string, more: Partial<Parameters<typeof renderButton>[0]> = {}) =>
    renderButton({ variant: "ghost", size: "sm", label, ...more, attrs: { "data-sent": name, "data-version": version } });
  const titleOf = (id: string) => projects.find(({ project_id }) => project_id === id)?.title ?? t.text("workbench.publishing.project-gone");
  const noteOf = (target: PushTargetView) => {
    if (target.in_use) return t.text("workbench.publishing.in-use");
    const reference = projects.find(({ project_id }) => project_id === target.partition_id)?.references?.[0];
    if (target.in_use === null || !reference || reference.state === "withdrawn") return "";
    return t.text("workbench.publishing.project-uses", { version: versionName(reference) });
  };
  const draw = () => {
    const versions = [...new Set(targets.map(({ publication }) => publication.version.asset_uuid))].map((uuid) => targets.filter(({ publication }) => publication.version.asset_uuid === uuid));
    menu.innerHTML = versions.map((went) => {
      const { publication, state } = went[0]!, uuid = publication.version.asset_uuid, gone = state === "withdrawn";
      const head = `<header${gone ? " data-gone" : ""}><strong>${escapeHtml(versionHeading(publication))}</strong><small>${escapeHtml(gone ? t.text("workbench.publishing.withdrawn") : day(publication.published_at))}</small>${
        gone || asking === uuid ? "" : act(t.text("workbench.publishing.withdraw"), "ask", uuid)
      }</header>`;
      if (asking === uuid) {
        return `<section>${head}<div class="publish-ask" role="alertdialog" aria-labelledby="publish-ask"><p id="publish-ask">${escapeHtml(
          t.text("workbench.publishing.withdraw-means", { projects: listArg(went.map(({ partition_id }) => titleOf(partition_id))) }),
        )}</p><p>${escapeHtml(t.text("workbench.publishing.withdraw-is-final"))}</p>${renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.publishing.keep-it"), attrs: { "data-sent": "keep" } })}${act(
          t.text("workbench.publishing.withdraw-version", { version: versionName(publication) }), "withdraw", uuid, { variant: "danger-outline" },
        )}</div></section>`;
      }
      return `<section>${head}${went.filter(({ settled }) => !gone || !settled).map((target) =>
        `<div class="publish-row">${target.settled ? "" : icon("circle-alert")}<span class="publish-words"><span>${escapeHtml(titleOf(target.partition_id))}</span><small>${escapeHtml(
          target.settled ? noteOf(target) : t.text(gone ? "workbench.publishing.may-still-read" : "workbench.publishing.not-there-yet"),
        )}</small></span>${target.settled ? "" : gone ? act(t.text("workbench.publishing.withdraw-again"), "withdraw", uuid) : act(t.text("workbench.publishing.finish"), "resume", uuid)}</div>`,
      ).join("")}</section>`;
    }).join("");
  };
  const read = async () => {
    const { signal, isCurrent } = reads.begin();
    try {
      const options = { signal, look: true };
      const [went, look] = await Promise.all([host.ask<{ targets: PushTargetView[] }>("targets", { subject }, options), host.ask<PushPreview>("preview", { subjects: [subject] }, options)]);
      if (!isCurrent()) return;
      targets = went.targets; projects = look.projects; draw();
    } catch (error) {
      if (!isCurrent()) return;
      menu.innerHTML = '<p class="publish-note" role="alert"></p>';
      molisWorkRequest.show(menu.querySelector("p")!, error, t.text("workbench.publishing.could-not-read"));
    }
  };
  menu.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-sent]"), uuid = button?.dataset.version ?? "";
    if (!button) return;
    if (button.dataset.sent === "ask" || button.dataset.sent === "keep") {
      const before = asking; asking = uuid; draw();
      return menu.querySelector<HTMLElement>(uuid ? '[data-sent="keep"]' : `[data-sent="ask"][data-version="${CSS.escape(before)}"]`)?.focus();
    }
    button.disabled = true;
    const withdrawing = button.dataset.sent === "withdraw";
    void host.ask<Partial<PushWithdrawResult> & Partial<Pick<PushPublishResult, "targets">>>(withdrawing ? "withdraw" : "resume", { version_uuid: uuid }).then(
      ({ unfinished, targets: resTargets }) => {
        asking = "";
        const n = resTargets?.filter(({ error_code }) => error_code).length;
        if (n) host.showToast(t.text("workbench.publishing.missing-n", { n }), true);
        if (withdrawing) host.showToast(t.text(unfinished?.length ? "workbench.publishing.withdrawn-not-everywhere" : "workbench.publishing.withdrawn-done"));
      },
      (error) => host.showToast(error, true),
    ).then(() => Promise.all([host.changed(), menu.isConnected ? read() : undefined]));
  });
  void read();
}
