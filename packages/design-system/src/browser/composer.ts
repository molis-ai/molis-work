import { composerComposition } from "../composer-rules.js";
import type { ComposerHandle } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { renderComposer, sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composerKey, composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderDialog } from "../primitives/index.js";
import { attached, composerBasics, composerDrafts, composerFileEvents, composerSender, composerState, itemKey, letGo, putReferences, referenceKey, retainComposer, takeOff, type Composer, type ComposerDrafts, type ComposerMount, type ComposerSender, type Item } from "./composer-state.js";
import { composerVoice } from "./composer-voice.js";
import { voiceStrip } from "./voice-strip.js";
import { chosenSuggestion, clearRequirement, composerMenus, firstScreen, paint, watchComposerWidth, type ComposerMenus } from "./composer-view.js";

let pictures = 0;
/**
 * One picture larger (`window.molisPicture`): the board's Dialog, named by the picture's title, with the page's zoom on the picture
 * when the page has it (`window.molisMediaZoom`). The composer's thumbnails and a conversation's sent pictures open the same way;
 * closing gives focus back to what opened it. It ships with the composer's program, which every page that shows such pictures loads,
 * and shares its board parts, so the frame's own script does not carry the Dialog's renderers.
 */
export function molisPicture(opener: HTMLElement, picture: { src: string; title: string; close?: string }): void {
  const shell = document.createElement("template");
  shell.innerHTML = renderDialog({ labelledBy: `mw-picture-${++pictures}`, title: picture.title, body: `<div class="mw-picture__view"><img class="mw-picture__image" alt=""></div>`, footer: "", className: "mw-picture", ...(picture.close ? { closeLabel: picture.close } : {}) });
  const dialog = shell.content.firstElementChild as HTMLDialogElement;
  const view = dialog.querySelector<HTMLElement>(".mw-picture__view")!, image = dialog.querySelector("img")!;
  image.src = picture.src; image.alt = picture.title;
  const zoom = window.molisMediaZoom?.(view, image);
  dialog.addEventListener("click", (event) => { if (event.target === dialog || (event.target as Element).closest("[data-dialog-close]")) dialog.close(); });
  dialog.addEventListener("close", () => { zoom?.dispose(); dialog.remove(); if (opener.isConnected) opener.focus({ preventScroll: true }); }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

/**
 * The unified input's one program per document (specs/unified-input-voice/implementation-plan.md §3.1–3.5, slice K2), served
 * once as `/assets/molis-work-composer.js`: `window.molisComposer(root, options)` (composer-loader.ts, in every page's own
 * script) fetches it on a document's first mount and hands each mount to it; it mounts one composer in `root` and gives its
 * handle. The first screen is the SDK's `renderComposer()` (a page may have drawn it already; it is kept, so the text area and its caret are never replaced); after that
 * composer-view.ts swaps only the parts that change, and puts in what only it knows: the attachment strip and the restored-draft
 * line. The menus are composer-menus.ts's, drafts composer-drafts.ts's, sending and uploads composer-send.ts's; the rules they
 * follow are composer-rules.ts's, shared with the node tests.
 *
 * - Keys and the input method: Enter sends (a supplement while a turn runs), Shift+Enter breaks the line, ⌘/Ctrl+Enter sends too,
 *   ⌘/Ctrl+Shift+Enter is for the next turn; nothing happens while a composition is open. Esc closes this composer's own menu
 *   only. While a menu opened by typing (`/`, `@`) is open, ↑ ↓ choose in it and Enter or Tab takes the row (composer-menus.ts).
 * - Every mount is a generation: mounting the same root again or `destroy` aborts the last one's signal, and whatever comes back
 *   for it later (an outcome, an upload, a pick, a draft read) is dropped. A page that takes the root away calls `destroy` first.
 * - Top-level and framed (`srcdoc`) composers share the same `offersSources` semantics (`SLIM-17` / `A-12`); inside a `srcdoc` plugin
 *   frame, `+` sources and `@` search open a trusted parent-hosted picker overlay (`molisComposerSourcePicker`) so all source/pick/search
 *   menus and unpicked results remain strictly in the parent document and only the single human-picked reference crosses back (`S-composer-source-call`).
 * - Drafts a deleted project or a removed plugin leaves are swept by composer-sweep.ts, in the Workbench document's own script.
 */

const instances = new WeakMap<HTMLElement, () => void>();
let count = 0;

interface Parts { drafts: ComposerDrafts; menus: ComposerMenus; sender: ComposerSender; voice: ReturnType<typeof composerVoice> }

const mount: ComposerMount = (root, options, { state, edits, onRemoval }, composition) => {
  instances.get(root)?.();
  const life = new AbortController(), basics = composerBasics(options, root.hasAttribute("data-composer-tools-in-add"));
  if (!root.querySelector(".mw-composer")) root.innerHTML = renderComposer(firstScreen(basics, ""));
  const shell = root.querySelector<HTMLElement>(".mw-composer")!;
  const c = composerState(basics, root, life.signal, shell.id ||= `mw-composer-${++count}`);
  const previews = c.labels.previewClose ? sourcePreviews(c.box, {
    close: c.labels.previewClose, open: c.labels.previewOpen ?? "", loading: c.labels.searching,
    failed: () => c.labels.blocked,
  }) : undefined;
  if (previews) life.signal.addEventListener("abort", () => previews.dispose(), { once: true });
  // What the strip carries, as last told to the page (`onMaterials`): told again only when it changed.
  let carried: readonly unknown[] = [];
  c.paint = (controls) => {
    const previous = c.paintedStrip;
    paint(c, controls);
    if (previews && c.items.length && previous !== c.paintedStrip) {
      const rows = c.box.querySelectorAll<HTMLElement>("[data-composer-file] .mw-composer__name");
      rows.forEach((trigger, index) => {
        const item = c.items[index];
        if (!item) return;
        previews.bind(trigger, { title: item.title, read() {
          const position = c.labels.previewPosition && c.fill(c.labels.previewPosition, { n: String(index + 1) });
          const location = [position, item.meta ?? item.from].filter(Boolean).join(" · ");
          if (item.state === "failed") return { location, problem: item.reason };
          if (item.state === "reading") return { location, excerpt: c.fill(c.labels.reading, { name: item.title }) };
          const excerpt = item.material?.kind === "material" ? item.material.search?.snippet : item.excerpt;
          const open = item.thumb && c.labels.previewOpen ? () => openPicture(item, trigger, c.labels.previewClose) : undefined;
          return { location, excerpt, open };
        } });
      });
    }
    // The read rows' materials, then every row's file: a refused row going is a change too, for a page whose note named it.
    const now = [...attached(c), ...c.items.flatMap((item) => item.file ? [item.file] : [])];
    if (now.length !== carried.length || now.some((one, index) => one !== carried[index])) { carried = now; options.onMaterials?.(); }
  };
  const retained = retainComposer(c, state), drafts = composerDrafts(c, retained, edits), menus = composerMenus(c), sender = composerSender(c, drafts, retained);
  state.save = () => drafts.save();
  if (retained.recovered) drafts.save();
  drafts.load();
  root.addEventListener("molis-work:composer-check", () => { void sender.confirm(); }, { signal: c.signal });

  const files = Object.assign(document.createElement("input"), { type: "file", multiple: true, hidden: true });
  if (options.attachments?.accept) files.accept = options.attachments.accept;
  shell.append(files);
  files.addEventListener("change", () => { void sender.upload([...files.files ?? []]); files.value = ""; }, { signal: c.signal });
  if (options.attachments) {
    window.molisDropZone?.(c.box, (on) => c.box.toggleAttribute("data-dropping", on), undefined, c.labels.dropRefused);
    composerFileEvents(c.box, c.field, c.signal, given => { void sender.upload(given); });
    if (state.waitingFiles) {
      const given = state.waitingFiles; delete state.waitingFiles;
      void sender.upload(given);
    }
  }
  wire(c, { drafts, menus, sender, voice: composerVoice(c) }, files, composerComposition(c.field, c.signal, composition));

  /** Saves the last edit before letting go; the next conversation gets an empty, open field and none of this mount's late results. */
  function release() {
    if (c.signal.aborted) return;
    size.disconnect(); drafts.stop(); c.close(); life.abort(); retained.release(); c.queries.end(); files.remove(); c.field.value = "";
    clearRequirement(c);
    // A hold is this mount's: the next mount starts open and holds again if its page says so.
    c.field.disabled = false;
    if (carried.length) { carried = []; options.onMaterials?.(); }
    if (instances.get(root) === release) instances.delete(root);
  }
  const size = watchComposerWidth(c);
  onRemoval(life.signal, release);
  instances.set(root, release);
  c.paint(true);

  const handle: ComposerHandle = {
    ready: () => c.signal.aborted ? Promise.reject(c.signal.reason) : Promise.resolve(),
    setRunning(next) { if (c.running !== next) { c.running = next; if (!next) c.note = undefined; c.paint(); } },
    // The bar's start is drawn again; a / menu the person is typing in is drawn again with it, from the page's commands now.
    refresh(what) { if (what === "lines") return c.paint(); const typing = Boolean(c.typed && c.open); c.paint(true); if (typing && c.typed) menus.openAdd(false); },
    focus() { c.field.focus(); },
    insert(text) {
      c.field.setRangeText(text, c.field.selectionStart, c.field.selectionEnd, "end"); c.field.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
    },
    attach(given, replacing = []) {
      takeOff(state, replacing);
      if (given.length) void sender.upload(given);
    },
    hold(reason) {
      const now = reason ?? "";
      if (c.held === now || c.signal.aborted) return;
      c.held = now; c.field.disabled = Boolean(now);
      c.paint(true);
    },
    // A hold is this mount's own; the draft outlives it, unless nobody keeps it.
    ...(c.offersSources ? { put: (references) => putReferences(state, references, !c.signal.aborted ? c.held : options.draft ? "" : c.fill(c.labels.unavailable, { name: c.labels.input })) } satisfies Pick<ComposerHandle, "put"> : {}),
    materials: () => attached(c),
    files: () => c.items.flatMap((item) => item.file ? [item.file] : []),
    landed(id) {
      const found = c.heldDrafts.find((one) => one.kept === id);
      if (!found) return;
      c.heldDrafts = c.heldDrafts.filter((one) => one !== found); drafts.drop(found); c.paint();
    },
    destroy: release,
  };
  return { handle, send: sender.send };
};

/** The composer's listeners, all let go with its signal. */
function wire(c: Composer, { drafts, menus, sender, voice }: Parts, files: HTMLInputElement, tail: ReturnType<typeof composerComposition>) {
  const { shell, field, options, signal } = c;
  // A pointer or Space press can span a run boundary. Keep the button and
  // focus in place but only activate the action the person pressed.
  let pressed: { running: boolean; delivery: AgentSteerMode } | undefined;
  const press = (event: Event) => {
    pressed = (event.target as Element).closest("[data-composer-send]") ? { running: c.running, delivery: c.delivery } : undefined;
  };
  // An empty running composer has Stop in Send's place. A mouse still aimed at Send
  // must not stop a turn that arrived under it. Touch and keyboard target the visible action.
  let aimedAtSend = false, lastPointerType = "";
  shell.addEventListener("pointermove", event => {
    aimedAtSend = event.pointerType === "mouse" && !!(event.target as Element).closest("[data-composer-send]");
  }, { signal });
  shell.addEventListener("pointerleave", () => { aimedAtSend = false; }, { signal });
  shell.addEventListener("pointerdown", event => { lastPointerType = event.pointerType; press(event); }, { signal });
  shell.addEventListener("pointercancel", () => { pressed = undefined; lastPointerType = ""; }, { signal });
  shell.addEventListener("click", (event) => {
    const down = pressed; pressed = undefined;
    const pointerType = event.pointerType || lastPointerType; lastPointerType = "";
    const target = (event.target as Element).closest<HTMLElement>("button, [role^=menuitem]");
    if (!target || !shell.contains(target) || target.matches(":disabled")) return;
    const data = target.dataset;
    if (data.composerAdd !== undefined) { c.typed = ""; return menus.openAdd(true, true, target); }
    if (data.composerVoice !== undefined) { if (!event.isTrusted) return; c.close(); return voice.press(); }
    if (data.composeMenuToggle !== undefined) return menus.toggleDelivery(target);
    if (data.composerDelivery) { c.delivery = data.composerDelivery as AgentSteerMode; c.close(); field.focus(); return c.paint(); }
    if (data.composerStatusAction === "restore") return sender.restore();
    const row = data.ixStepId !== undefined && target.closest<HTMLElement>(".mw-composer__next");
    if (row) {
      const words = chosenSuggestion(c, row, Number(data.ixStepId));
      if (!words) return c.paint();
      field.value = words; window.molisFit?.(field); drafts.save();
      return void sender.send();
    }
    if (data.composerSend !== undefined && down && (down.running !== c.running || down.delivery !== c.delivery)) return;
    if (data.composerSend !== undefined || data.composerStatusAction === "retry") return void sender.send();
    if (data.composerStatusAction === "check") return void sender.confirm();
    if (data.composerStop !== undefined && c.ai?.stop) {
      if (aimedAtSend && event.detail && pointerType === "mouse") { aimedAtSend = false; return; }
      c.stopping = true; c.paint();
      return void c.ai.stop(signal).catch(() => undefined).finally(() => { if (!signal.aborted) { c.stopping = false; c.paint(); } });
    }
    const pause = data.composerPause !== undefined ? c.ai?.pause?.() : null;
    if (pause) {
      c.pausing = true; c.paint();
      return void pause.run(signal).catch(() => undefined).finally(() => { if (!signal.aborted) { c.pausing = false; c.paint(); } });
    }
    if (data.composerClear !== undefined) { field.value = ""; window.molisFit?.(field); drafts.clear(); field.focus(); return c.paint(); }
    if (data.composerRemove) {
      const index = c.items.findIndex(item => item.key === data.composerRemove);
      if (index < 0) return;
      letGo(c.items.splice(index, 1));
      c.requestId = ""; c.paint();
      const rows = c.box.querySelectorAll<HTMLElement>("[data-composer-file]");
      const next = rows[index] ?? rows[index - 1];
      return (next?.querySelector<HTMLElement>("button[data-mw-source], [data-composer-open], [data-composer-remove]") ?? field).focus();
    }
    if (data.composerRetry) return void sender.retry(data.composerRetry);
    if (data.composerOpen) { const item = c.items.find((one) => one.key === data.composerOpen); return void (item?.thumb && openPicture(item, target as HTMLElement, c.options.attachments?.pictures?.close)); }
    if (data.composerFiles !== undefined) { c.close(); menus.untype(); return files.click(); }
    if (data.composerParentSources !== undefined) return menus.openParentSources(target);
    if (data.composerSource && Array.isArray(c.sources)) return menus.pick(c.sources[Number(data.composerSource)]!);
    if (data.composerPick && c.picking && Array.isArray(c.picking.found)) {
      const chosen = c.picking.found[Number(data.composerPick)]!, source = c.picking.source;
      c.items = [...c.items, { key: itemKey(), title: chosen.title, state: "attached", from: `${source.provider} · ${source.title}`,
        material: { kind: "material", ref: chosen.ref, title: chosen.title, source: { capability_id: source.capability_id, provider_id: source.provider_id } } }];
      menus.untype(); c.requestId = ""; c.close(); field.focus(); return c.paint();
    }
    if (data.composerMention) {
      // The page's own row is the page's to take (Coding's file, folder or definition): once it is, its label goes in place of the `@words`
      // as plain text, never read back, and its reference onto the strip, handed back to the page with the send.
      if (menus.takeMention(Number(data.composerMention), (pick, at) => {
        field.setRangeText(`${pick.label} `, at, at, "end"); window.molisFit?.(field);
        const key = referenceKey(pick.ref);
        if (!c.items.some(item => item.state === "attached" && item.material?.kind === "mention" && referenceKey(item.material.ref) === key)) {
          c.items = [...c.items, { key: itemKey(), title: pick.title, state: "attached", ...(pick.hint ? { from: pick.hint } : {}),
            material: { kind: "mention", ref: pick.ref, title: pick.title } }];
        }
        c.requestId = ""; drafts.save(); field.focus(); c.paint();
      })) return;
      const hit = menus.mentioned(Number(data.composerMention));
      // A search hit goes onto the strip, as a pick from ＋ does.
      if (hit && "pick" in hit) { hit.pick(); if (hit.label) { field.setRangeText(`${hit.label} `, field.selectionStart, field.selectionStart, "end"); window.molisFit?.(field); } }
      else if (hit) c.items = [...c.items, { key: itemKey(), title: hit.title, state: "attached", from: hit.plugin_title,
        material: { kind: "material", ref: { subject: hit.subject, pin: { mode: "current", read_revision: hit.revision } }, title: hit.title, source: hit.source, search: { hit_id: hit.hit_id, snippet: hit.snippet, plugin_id: hit.plugin_id, plugin_title: hit.plugin_title } } }];
      c.requestId = ""; drafts.save(); field.focus(); return c.paint();
    }
    // A command may put its chip on the box (Coding A2): drawn at once.
    if (data.composerCommand) {
      const command = c.shownCommands?.[Number(data.composerCommand)];
      if (!command) return;
      menus.untype(); c.close(); field.focus(); command.run(); return c.paint();
    }
    if (data.commandRemove !== undefined && target.closest("[data-composer-chip]")) { options.chip?.()?.remove.run(); c.paint(); return field.focus({ preventScroll: true }); }
    if (data.composerMore !== undefined) return void target.setAttribute("aria-expanded", String(target.getAttribute("aria-expanded") !== "true"));
    if (data.composerControl) {
      const control = options.controls?.find((one) => one.id === data.composerControl);
      if (c.toolsInAdd) {
        c.close(true);
        if (!control || control.disabled) return;
        if (control.kind === "select") {
          const option = control.options.find(one => one.value === data.composerOption);
          if (option && !option.disabled && option.value !== control.value) control.change?.(option.value);
          return;
        }
        if (control.kind === "toggle") return control.change?.(!control.on);
      }
      if (control?.kind === "toggle") { const on = target.getAttribute("aria-pressed") !== "true"; target.setAttribute("aria-pressed", String(on)); control.change?.(on); }
      if (control?.kind === "button") { control.run(); shell.querySelector("[data-composer-more]")?.setAttribute("aria-expanded", "false"); }
    }
    if (data.composerNotice !== undefined) { const now = options.notice?.(); return (data.composerNotice === "also" ? now?.also : now?.action)?.run(); }
    if (data.composerReceiver !== undefined) c.ai?.receiver?.()?.open?.();
    if (data.tagRemove !== undefined) c.ai?.receiver?.()?.reset?.();
  }, { signal });
  shell.addEventListener("change", (event) => {
    const select = (event.target as Element).closest<HTMLSelectElement>("select[data-composer-control]");
    const control = options.controls?.find((one) => one.id === select?.dataset.composerControl);
    if (select && control?.kind === "select") control.change?.(select.value);
  }, { signal });
  shell.addEventListener("keydown", (event) => {
    if (!event.repeat && (event.key === " " || event.key === "Enter")) press(event);
    if (composing(event)) return;
    if (event.target === field && tail.enter(event)) { event.preventDefault(); return; }
    if (event.key === "Escape" && !c.open && voice.escape()) { event.preventDefault(); event.stopPropagation(); return; }
    if (event.key === "Escape" && c.open) { event.preventDefault(); event.stopPropagation(); return c.close(true); }
    if (event.target !== field) return;
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
    if (plain && (event.key === "ArrowDown" || event.key === "ArrowUp") && menus.step(event.key === "ArrowDown" ? 1 : -1)) return event.preventDefault();
    if (plain && !event.shiftKey && (event.key === "Enter" || event.key === "Tab") && menus.take()) return event.preventDefault();
    // ⌫ in an empty box takes the command chip off, as × does.
    if (plain && event.key === "Backspace" && !field.value) { const chip = options.chip?.(); if (chip) { event.preventDefault(); chip.remove.run(); return c.paint(); } }
    const key = composerKey(event, options.submitKeys !== false);
    if (key) { event.preventDefault(); return void sender.send(key === "after-run" ? "after-run" : undefined); }
  }, { signal });
  field.addEventListener("input", (event) => {
    const data = (event as InputEvent).data;
    if (c.phase === "failed") { c.phase = ""; c.requestId = ""; } else if (c.phase !== "unknown") c.requestId = "";
    c.note = undefined;
    c.restored = "";
    drafts.save();
    const before = field.value.slice(0, field.selectionStart);
    // Chinese punctuation mode types `、` for `/` and may type `＠` for `@`: both open the same menus.
    if ((data === "/" || data === "、") && before === data && options.commands?.length) { c.typed = before; menus.openAdd(false); }
    // `@`, unless it stands in an address, looks up the words that follow it: the system search (§3.3) in every page that offers sources, or the page's own references.
    else if ((data === "@" || data === "＠") && /(^|[^\w.+-])[@＠]$/u.test(before) && (options.mentions || options.mentionChoices || c.offersSources)) menus.mention(before.length - 1);
    else if (c.mention) menus.mention();
    // The words after a `/` that opened the menu narrow its commands, until the line is left or the menu closed.
    else if (c.typed && c.open && /^[/、][^\n]*$/u.test(before)) { c.typed = before; menus.narrow(); }
    else if (c.typed) { c.close(); c.typed = ""; }
    c.paint();
  }, { signal });
  document.addEventListener("pointerdown", (event) => {
    if (c.open && (!shell.contains(event.target as Node) || (c.toolsInAdd && event.target === field && !c.typed && !c.mention))) c.close();
  }, { capture: true, signal });
}

globalThis.molisComposerProgram ??= mount;
globalThis.molisPictureProgram ??= molisPicture;
globalThis.molisVoiceStripProgram ??= voiceStrip;

/**
 * A picture on the strip, at its own size, in the board's dialog: named by its file, the picture's alt is that name, and closing it
 * (Esc, ×, or a press outside) gives the focus back to the preview that opened it.
 */
function openPicture(item: Item, opener: HTMLElement, closeLabel = "") {
  molisPicture(opener, { src: item.thumb!, title: item.title, ...(closeLabel ? { close: closeLabel } : {}) });
}
