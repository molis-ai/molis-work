import { type MwSubtaskAction, type MwSubtaskConversationView, renderSubtaskConversation, subtaskAction, subtaskChildren, subtaskContext, subtaskHeader, subtaskIntroduction, type MwSubtaskContent, type MwSubtaskConversationLabels, type MwSubtaskDetail, type MwSubtaskMessage } from "../ui/boards.js";
import type { SubtaskActionOutcome, SubtaskConversationSource, SubtaskComposerOptions, SubtaskConversationOptions, SubtaskConversationRead, SubtaskConversationHandle } from "./subtask-state.js";
import { renderComposer } from "../ui/composer.js";
import type { ComposerDraftAdapter, ComposerHandle, ComposerOptions, ComposerOutcome, ComposerSubmission, ScrollFollower } from "../page-globals.js";
import { contentHtml } from "./content-and-dom.js";
import { escapeHtml } from "../ui/html.js";
import { renderButton } from "../ui/state-ring.js";

interface SubtaskOperation {
  readonly target: string;
  readonly requestId: string;
  state: "working" | "unknown" | "failed" | "settled";
  reason?: string;
  check?: () => Promise<SubtaskActionOutcome>;
  recovered?: MwSubtaskConversationView["pending"];
}

/** Operations belong to their clicked target, even when another target is being read by the time they settle. */
export function subtaskActions(source: SubtaskConversationSource, changed: (target: string) => void, reloadDraft: (target: string) => Promise<void>) {
  const operations = new Map<string, SubtaskOperation>(), shown = new Map<string, string>();
  const get = (target: string) => operations.get(shown.get(target) ?? "");
  function observe(view: MwSubtaskConversationView, localInput: boolean) {
    const pending = view.pending, current = get(view.target);
    if (!pending || pending.kind === "input" && localInput || current?.state === "working") return;
    if (current?.state === "unknown" && current.requestId !== pending.requestId && pending.blocking !== false) return;
    const old = operations.get(pending.requestId);
    if (old) { old.recovered = pending; shown.set(view.target, old.requestId); return; }
    operations.set(pending.requestId, { target: view.target, requestId: pending.requestId, state: "unknown", recovered: pending, check: async () => {
      try { return await source.act(view, pending.check, crypto.randomUUID(), new AbortController().signal); }
      catch { return reconcile(view.target, pending.requestId); }
    } });
    shown.set(view.target, pending.requestId);
  }

  async function reconcile(target: string, requestId: string): Promise<SubtaskActionOutcome> {
    const check = () => reconcile(target, requestId);
    try {
      return await source.check(target, requestId, new AbortController().signal);
    } catch { return { state: "unknown", check }; }
  }
  async function run(view: MwSubtaskConversationView, action: MwSubtaskAction | undefined, signal: AbortSignal) {
    const old = get(view.target);
    if (old?.state === "working" || action?.disabled || (action && old?.state === "unknown" && view.pending?.blocking !== false && !action.pendingSafe)) return;
    const operation: SubtaskOperation = action ? { target: view.target, requestId: crypto.randomUUID(), state: "working" } : old!;
    if (!operation || (!action && !operation.check)) return;
    const check = operation.check;
    operation.state = "working"; operations.set(operation.requestId, operation); shown.set(view.target, operation.requestId); changed(view.target);
    let outcome: SubtaskActionOutcome;
    try {
      outcome = action ? await source.act(view, action, operation.requestId, signal) : await check!();
      // A vanished pending is not a receipt. Only a confirmed terminal query allows the recovered input to reload and unlock.
      if (outcome.state !== "unknown" && operation.recovered?.kind === "input" && operations.get(operation.requestId) === operation) await reloadDraft(view.target);
    }
    catch { outcome = { state: "unknown", check: check ?? (() => reconcile(view.target, operation.requestId)) }; }
    // Revocation / destroy may have discarded this operation while the owner was replying.
    if (operations.get(operation.requestId) !== operation) return;
    if (outcome.state === "applied") operation.state = "settled";
    else if (outcome.state === "not-applied") { operation.state = "failed"; operation.reason = outcome.reason; }
    else { operation.state = "unknown"; operation.check = outcome.check; }
    changed(view.target);
    return outcome;
  }
  return { run, observe, get, forget: (target: string) => { shown.delete(target); for (const [id, operation] of operations) if (operation.target === target) operations.delete(id); }, destroy: () => { operations.clear(); shown.clear(); } };
}

interface Mounted {
  view: MwSubtaskConversationView;
  options: SubtaskComposerOptions;
  handle?: ComposerHandle;
  readonly words: SubtaskComposerOptions["labels"];
  readonly loaded: Promise<void>;
  readonly ready: () => void;
}

interface PendingInput { requestId: string; settled: boolean }

/** Same root + same owner adapter keeps the unified composer's pending request and selections across navigation. */
export function subtaskComposer(root: HTMLElement, source: SubtaskConversationSource, changed: (target: string) => void, laidOut: () => void, bar = false) {
  const pending = new Map<string, PendingInput>();
  const drafts = new WeakMap<ComposerDraftAdapter, ComposerDraftAdapter>();
  let current: Mounted | undefined;
  function draft(original: ComposerDraftAdapter) {
    let adapter = drafts.get(original);
    if (!adapter) {
      adapter = { serializesWrites: original.serializesWrites, read(signal) {
        const mounted = current, reading = Promise.resolve().then(() => original.read(signal));
        if (mounted?.options.draft.adapter === original) void reading.then(mounted.ready, mounted.ready);
        return reading;
      }, write: text => original.write(text), ...(original.sent ? { sent: () => original.sent!() } : {}) };
      drafts.set(original, adapter);
    }
    return adapter;
  }
  const local = (view: MwSubtaskConversationView) => view.pending?.kind === "input" && pending.get(view.target)?.requestId === view.pending.requestId;
  function settled(target: string, request: PendingInput) {
    if (pending.get(target) !== request || request.settled) return;
    request.settled = true;
    changed(target);
  }
  // An unexpected adapter rejection is not evidence of rejection by its owner. Reconcile its original persisted request.
  function restoreCheck(target: string, requestId: string) {
    let check = () => source.check(target, requestId, new AbortController().signal);
    return async (): Promise<"sent" | "not-sent" | "unknown"> => {
      let outcome: SubtaskActionOutcome;
      try { outcome = await check(); } catch { return "unknown"; }
      if (outcome.state === "unknown") { check = outcome.check; return "unknown"; }
      return outcome.state === "applied" ? "sent" : "not-sent";
    };
  }
  async function submit(mounted: Mounted, input: ComposerSubmission, signal: AbortSignal, acknowledge: () => void): Promise<ComposerOutcome> {
    const { view, options } = mounted; // Never consult the later selected task or execution after this point.
    const request = { requestId: input.request_id, settled: false };
    pending.set(view.target, request);
    let acknowledged = false;
    let outcome: ComposerOutcome;
    try { outcome = await options.submit(input, signal, () => {
      if (acknowledged) return;
      acknowledged = true; settled(view.target, request); acknowledge();
    }); }
    catch { outcome = { state: "unknown", check: restoreCheck(view.target, input.request_id) }; }
    if (acknowledged) return { state: "sent" };
    if (outcome.state !== "unknown") { settled(view.target, request); return outcome; }
    const check = outcome.check;
    return { state: "unknown", check: async () => {
      const result = await check();
      if (result !== "unknown") settled(view.target, request);
      return result;
    } };
  }
  function close() { current?.handle?.destroy(); current?.ready(); current = undefined; }
  function show(view: MwSubtaskConversationView, hold: string | null): boolean {
    const options = source.composer(view);
    const { labels } = options;
    const request = pending.get(view.target);
    // A receipt can settle before the refreshed view arrives; that stale pending is still the local composer's request.
    if (request?.settled && request.requestId !== view.pending?.requestId) pending.delete(view.target);
    if (current?.view.target !== view.target) {
      close();
      root.innerHTML = renderComposer({ kind: "ai", labels, placeholder: labels.input, add: Boolean(options.attachments || options.sources !== false || options.commands?.length),
        receiver: { label: view.title }, controls: options.controls });
      let ready!: () => void;
      const loaded = new Promise<void>(resolve => { ready = resolve; });
      const mounted: Mounted = { view, options, words: labels, loaded, ready }; current = mounted;
      // The composer re-reads its option fields. Delegate them to the latest read while submit captures that read before awaiting.
      const live = new Proxy({ ...options }, { get(_initial, key) {
        if (key === "placement") return bar ? undefined : "local";
        if (key === "stop" || key === "pause") return undefined;
        if (key === "labels") return labels;
        if (key === "draft") return { adapter: draft(mounted.options.draft.adapter) };
        if (key === "submit") return (input: ComposerSubmission, signal: AbortSignal, acknowledge: () => void) => submit(mounted, input, signal, acknowledge);
        if (key === "receiver") return () => {
          const receiver = mounted.options.receiver?.();
          return { label: receiver?.label ?? mounted.view.title, ...(receiver?.icon ? { icon: receiver.icon } : {}) };
        };
        return Reflect.get(mounted.options, key);
      } }) as ComposerOptions;
      mounted.handle = window.molisComposer?.(root, live);
      // The initial draft may resize the input after paint. Restore the saved outer position only for this live mount.
      void mounted.handle?.ready().then(() => mounted.loaded).then(() => { if (current === mounted) laidOut(); }).catch(() => { /* Original composer owns load failure and cancellation. */ });
      // Keep the object the original composer captured; a language refresh updates its words without remounting an active send.
    } else {
      current.view = view; current.options = options;
      Object.assign(current.words, labels);
    }
    const handle = current?.handle;
    if (!handle) return false;
    const field = root.querySelector("textarea");
    if (field) { field.setAttribute("aria-label", options.labels.input); field.placeholder = options.labels.input; }
    handle.setRunning(view.running); handle.hold(hold); handle.refresh();
    return true;
  }
  async function reload(target: string) {
    const mounted = current;
    const assertMounted = () => { if (!mounted || mounted.view.target !== target || current !== mounted) throw new DOMException("Input mount changed", "AbortError"); };
    assertMounted();
    // Let the initial Composer restore finish first, so it cannot refill an old draft after the receipt has cleared it.
    await mounted!.handle!.ready();
    assertMounted();
    await mounted!.loaded;
    assertMounted();
    // The bar's own box is not in this page: mounted again, it reads the settled draft.
    if (bar) { close(); show(mounted!.view, null); return; }
    const text = await mounted!.options.draft.adapter.read(new AbortController().signal);
    assertMounted();
    const field = root.querySelector("textarea");
    // The recovered input is held throughout this read. Its owner already settled the persistent draft; this is only its display.
    if (field) { field.value = text; window.molisFit?.(field); mounted!.handle?.refresh(); }
  }
  return { show, close, local, reload, destroy() { close(); pending.clear(); } };
}

const htmlOf = (content: MwSubtaskContent, document: Document) => "text" in content
  ? `<p class="mw-subtask__plain">${escapeHtml(content.text)}</p>` : contentHtml(content.html, document);

/** Keep unchanged controls and text nodes; rich content gets the existing content filter before the stream patcher. */
export function patch(node: HTMLElement, html: string, reveal?: boolean) {
  const template = node.ownerDocument.createElement("template"); template.innerHTML = html;
  if (node.innerHTML === template.innerHTML) return;
  if (reveal !== undefined && window.molisStreamText) { window.molisStreamText(node, html, { reveal }); return; }
  // Compare parsed nodes: DOM serialization adds empty values to the renderer's boolean attributes.
  // Keep equal siblings too, so a new task title does not replace its unchanged Back and Close buttons.
  const current = Array.from(node.childNodes), incoming = Array.from(template.content.childNodes);
  incoming.forEach((next, index) => {
    const old = current[index];
    if (!old) node.append(next); else if (!old.isEqualNode(next)) old.replaceWith(next);
  });
  for (const old of current.slice(incoming.length)) old.remove();
}

function textChild(parent: HTMLElement, className: string, text: string | undefined, before?: Element) {
  let child = parent.querySelector<HTMLElement>(`:scope > .${className}`);
  if (!text) { child?.remove(); return; }
  if (!child) { child = parent.ownerDocument.createElement("div"); child.className = className; parent.insertBefore(child, before ?? null); }
  if (child.textContent !== text) child.textContent = text;
}

function messageNode(document: Document, message: MwSubtaskMessage, reveal: boolean, existing?: HTMLElement): HTMLElement {
  const node = existing ?? document.createElement("article"); node.className = "mw-subtask__message";
  node.dataset.subtaskMessage = message.id; node.dataset.role = message.role;
  let words = node.querySelector<HTMLElement>(".mw-subtask__words");
  if (!words) { words = document.createElement("div"); words.className = "mw-subtask__words"; words.translate = false; node.append(words); }
  textChild(node, "mw-subtask__who", message.name, words);
  patch(words, htmlOf(message.content, document), reveal);
  textChild(node, "mw-subtask__receipt", message.receipt);
  return node;
}

function detailNode(document: Document, detail: MwSubtaskDetail, open: boolean, existing?: HTMLElement): HTMLElement {
  const tag = detail.title === undefined ? "div" : "details";
  const node = existing?.localName === tag ? existing : document.createElement(tag);
  node.className = "mw-subtask__detail"; node.dataset.subtaskDetail = detail.id;
  if (node !== existing) node.innerHTML = '<div class="mw-subtask__detail-body" translate="no"></div><div class="mw-subtask__answers"></div>';
  if (detail.title !== undefined && "open" in node) {
    if (node !== existing) node.prepend(document.createElement("summary"));
    const summary = node.querySelector("summary")!;
    if (summary.textContent !== detail.title) summary.textContent = detail.title;
    if (node.open !== open) node.open = open;
  }
  const body = node.querySelector<HTMLElement>(".mw-subtask__detail-body")!;
  if (!body.hasAttribute("data-subtask-owner-mounted")) patch(body, htmlOf(detail.content, document), false);
  patch(node.querySelector<HTMLElement>(".mw-subtask__answers")!, (detail.actions ?? []).map(subtaskAction).join(""));
  return node;
}

function keyed<T extends { readonly id: string }>(root: HTMLElement, rows: readonly T[], key: string, render: (row: T, old?: HTMLElement) => HTMLElement) {
  const existing = new Map(Array.from(root.children).map(node => [(node as HTMLElement).getAttribute(key)!, node as HTMLElement]));
  let cursor = root.firstElementChild;
  for (const row of rows) {
    const old = existing.get(row.id), node = render(row, old);
    if (node === old) existing.delete(row.id);
    if (node !== cursor) root.insertBefore(node, cursor);
    cursor = node.nextElementSibling;
  }
  for (const node of existing.values()) node.remove();
}

interface Place { readonly outerTop: number; readonly top: number; readonly following: boolean; readonly unread: boolean; readonly expanded: Map<string, boolean> }

export function subtaskDom(root: HTMLElement, labels: () => MwSubtaskConversationLabels, mount?: (root: HTMLElement, view: MwSubtaskConversationView, detail: MwSubtaskDetail) => ReturnType<NonNullable<SubtaskConversationOptions["mountDetail"]>>) {
  const mounts = new Map<HTMLElement, { key: string; handle: NonNullable<ReturnType<NonNullable<SubtaskConversationOptions["mountDetail"]>>> }>();
  const release = (body: HTMLElement) => { const mounted = mounts.get(body); mounts.delete(body); mounted?.handle.destroy(); body.removeAttribute("data-subtask-owner-mounted"); body.replaceChildren(); };
  const releaseAll = () => { for (const body of mounts.keys()) release(body); };
  root.innerHTML = renderSubtaskConversation({ labels: labels() });
  const find = (name: string) => root.querySelector<HTMLElement>(`[data-subtask-${name}]`)!;
  const thread = find("thread"), messages = find("messages"), details = find("details"), latest = find("latest");
  const places = new Map<string, Place>(), surface = root.querySelector<HTMLElement>(".mw-subtask")!;
  let restoreOuter: number | undefined;
  // A delayed draft may resize this surface, but must not undo navigation made after opening it.
  const intervene = (event: Event) => {
    // Leaving before layout finishes preserves the saved place; choosing another reading position cancels it.
    const key = event instanceof KeyboardEvent ? event.key : undefined;
    if (key === "Escape" || (event.type === "pointerdown" || key === "Enter" || key === " ")
      && event.target instanceof Element && event.target.closest("[data-subtask-close],[data-subtask-back],[data-subtask-open]")) return;
    restoreOuter = undefined;
  }, inputEvents = ["wheel", "pointerdown", "keydown"];
  for (const type of inputEvents) root.addEventListener(type, intervene, { capture: true, passive: true });
  let target: string | undefined, expanded = new Map<string, boolean>(), follower: ScrollFollower | undefined, first = true;
  const remember = () => { if (target && !first && !root.hidden) places.set(target, { outerTop: restoreOuter ?? surface.scrollTop, top: thread.scrollTop, following: follower?.state !== "detached", unread: !latest.hidden, expanded }); };
  function show(next: string) {
    remember(); follower?.dispose();
    first = true;
    if (target !== next) clear();
    target = next; root.hidden = false; expanded = places.get(next)?.expanded ?? new Map();
    latest.hidden = !places.get(next)?.unread;
    follower = window.molisFollow?.(thread, { onChange: state => { if (state === "following") latest.hidden = true; } });
  }
  function clear() {
    releaseAll();
    for (const name of ["context", "intro", "messages", "details", "children", "feedback"]) find(name).replaceChildren();
    latest.hidden = true;
  }
  function draw(view: MwSubtaskConversationView) {
    const words = labels(), before = messages.textContent, following = follower?.state !== "detached";
    const anchor = Array.from(messages.children).find(node => node.getBoundingClientRect().bottom >= thread.getBoundingClientRect().top);
    const offset = anchor?.getBoundingClientRect().top;
    patch(find("head"), subtaskHeader(view, words)); patch(find("context"), subtaskContext(view));
    patch(find("intro"), subtaskIntroduction(view));
    const live = !first && view.running && view.status.state === "running" ? view.messages.at(-1) : undefined;
    keyed(messages, view.messages, "data-subtask-message", (message, old) =>
      messageNode(root.ownerDocument, message, message === live && message.role === "assistant", old));
    keyed(details, view.details ?? [], "data-subtask-detail", (detail, old) => detailNode(root.ownerDocument, detail, expanded.get(detail.id) ?? Boolean(detail.expanded), old));
    for (const body of mounts.keys()) if (!details.contains(body)) release(body);
    for (const node of Array.from(details.querySelectorAll<HTMLElement>("[data-subtask-detail]"))) {
      const detail = view.details?.find(one => one.id === node.dataset.subtaskDetail), body = node.querySelector<HTMLElement>(".mw-subtask__detail-body")!;
      if (!detail) continue;
      const key = JSON.stringify([view.target, view.binding, detail.id]); let mounted = mounts.get(body);
      if (mounted && mounted.key !== key) { release(body); mounted = undefined; }
      if (!mounted && mount) {
        const handle = mount(body, view, detail);
        if (handle) { mounted = { key, handle }; mounts.set(body, mounted); body.setAttribute("data-subtask-owner-mounted", ""); }
        else patch(body, htmlOf(detail.content, root.ownerDocument), false);
      }
      mounted?.handle.update?.(view, detail);
    }
    patch(find("children"), subtaskChildren(view, words));
    root.querySelector(".mw-subtask")!.setAttribute("aria-label", view.title);
    thread.setAttribute("aria-label", words.messages); find("follow").setAttribute("title", words.latest);
    const latestLabel = find("follow").querySelector('[data-slot="button-label"]'); if (latestLabel) latestLabel.textContent = words.latest;
    if (first) {
      const place = places.get(view.target);
      restoreOuter = place?.outerTop ?? 0;
      if (place && !place.following) follower?.restore(place.top); else { follower?.resume(); thread.scrollTop = thread.scrollHeight; follower?.toLatest(); follower?.pin(); }
      first = false;
    } else if (following) follower?.pin();
    else {
      if (anchor?.isConnected && offset !== undefined) thread.scrollTop += anchor.getBoundingClientRect().top - offset;
      if (before !== messages.textContent) latest.hidden = false;
    }
  }
  const toggled = (event: Event) => {
    const node = event.target as HTMLDetailsElement;
    if (node.matches("[data-subtask-detail]")) expanded.set(node.dataset.subtaskDetail!, node.open);
  };
  details.addEventListener("toggle", toggled, true);
  return {
    holdDetails: (held: boolean) => { for (const body of mounts.keys()) body.inert = held; },
    find, draw, show,
    laidOut() { if (restoreOuter !== undefined) { surface.scrollTop = restoreOuter; restoreOuter = undefined; } },
    composer: find("composer"),
    forget() { if (target) places.delete(target); restoreOuter = undefined; expanded.clear(); first = true; follower?.resume(); clear(); },
    idle() {
      surface.setAttribute("aria-label", labels().messages);
      patch(find("head"), subtaskHeader(undefined, labels()));
    },
    latest() { latest.hidden = true; follower?.toLatest(); },
    hide() {
      remember(); first = true; follower?.dispose(); follower = undefined; root.hidden = true;
      target = undefined; restoreOuter = undefined;
      clear(); find("head").replaceChildren();
      surface.setAttribute("aria-label", labels().messages);
    },
    destroy() { follower?.dispose(); details.removeEventListener("toggle", toggled, true); for (const type of inputEvents) root.removeEventListener(type, intervene, true); places.clear(); root.replaceChildren(); },
  };
}

interface Reading {
  readonly target: string;
  readonly life: AbortController;
  ready: boolean;
  dirty: boolean;
  cleanup?: () => void;
  pending?: Promise<void>;
}

/** One visible subscription and a coalesced read, guarded by the lifetime rather than by target equality. */
export function subtaskReader(source: SubtaskConversationSource, accept: (result: SubtaskConversationRead) => void, failed: () => void) {
  let current: Reading | undefined;
  const alive = (reading: Reading) => current === reading && !reading.life.signal.aborted;
  function stop() {
    const old = current; current = undefined;
    if (old) { old.life.abort(); old.cleanup?.(); }
  }
  async function drain(reading: Reading): Promise<void> {
    if (!alive(reading) || !reading.ready) return;
    if (reading.pending) return reading.pending;
    reading.pending = (async () => {
      while (reading.dirty && alive(reading)) {
        reading.dirty = false;
        try {
          const result = await source.read(reading.target, reading.life.signal);
          if (!alive(reading)) return;
          // An adapter returning another task is a failed read, never content or a write binding for this target.
          if (result.state === "available" && result.view.target !== reading.target) failed(); else accept(result);
        } catch { if (alive(reading)) failed(); }
      }
    })();
    try { await reading.pending; } finally {
      reading.pending = undefined;
      if (reading.dirty && alive(reading)) await drain(reading);
    }
  }
  async function open(target: string) {
    stop();
    const reading: Reading = { target, life: new AbortController(), ready: false, dirty: true }; current = reading;
    const invalidate = () => { if (alive(reading)) { reading.dirty = true; void drain(reading).catch(() => { if (alive(reading)) failed(); }); } };
    try {
      const cleanup = await source.subscribe?.(target, invalidate, reading.life.signal);
      if (!alive(reading)) { cleanup?.(); return; }
      reading.cleanup = cleanup; reading.ready = true;
      await drain(reading);
    } catch { if (alive(reading)) failed(); }
  }
  return {
    open, stop,
    signal: () => current?.life.signal,
    async refresh() {
      const reading = current; if (!reading) return;
      if (!reading.ready) return open(reading.target);
      reading.dirty = true; await drain(reading);
    },
  };
}

/** The caller owns placement. Only the active target may render or accept an action. */
export function createSubtaskConversation(root: HTMLElement, options: SubtaskConversationOptions): SubtaskConversationHandle {
  const dom = subtaskDom(root, () => options.labels, (body, original, detail) => options.mountDetail?.(body, original, detail, async action => {
    const signal = reader.signal();
    if (!dead && signal && !signal.aborted && target === original.target && view?.binding === original.binding) return actions.run(original, action, signal);
  }));
  let target: string | undefined, view: MwSubtaskConversationView | undefined, readFailed = false, dead = false;
  let backFocus: { parent: string; child: string; from: HTMLElement } | undefined;
  const changed = (key: string) => { if (target === key && !dead) { paint(); void reader.refresh(); } };
  const composer = subtaskComposer(dom.composer, options.source, changed, dom.laidOut, options.input === "bar");
  const actions = subtaskActions(options.source, changed, composer.reload);
  const reader = subtaskReader(options.source, accept, () => { readFailed = true; paint(); });
  function feedback(message: string, control?: "retry" | "check", label?: string) {
    const html = escapeHtml(message) + (control ? ` ${renderButton({ label: label ?? options.labels[control], variant: "link", attrs: { [`data-subtask-${control}`]: true } })}` : "");
    patch(dom.find("feedback"), html);
  }
  function paint() {
    if (!target) return;
    const labels = options.labels;
    if (!view) { feedback(readFailed ? labels.readFailed : labels.loading, readFailed ? "retry" : undefined); return; }
    actions.observe(view, composer.local(view));
    const operation = actions.get(view.target);
    const hold = readFailed ? labels.readFailed : operation?.state === "working" ? labels.working : operation?.state === "unknown" && view.pending?.blocking !== false ? operation.recovered?.message ?? labels.unknown : undefined;
    const blocked = (action: NonNullable<MwSubtaskConversationView["actions"]>[number]) => hold && !(operation?.state === "unknown" && action.pendingSafe) ? { ...action, disabled: action.disabled ?? hold } : action;
    const focused = root.ownerDocument.activeElement;
    const onControl = focused && root.contains(focused) && focused.closest("[data-subtask-details], [data-subtask-context], [data-subtask-feedback]");
    dom.draw({ ...view, actions: view.actions?.map(blocked), details: view.details?.map(detail => ({ ...detail, actions: detail.actions?.map(blocked) })) });
    dom.holdDetails(Boolean(hold));
    dom.composer.hidden = false;
    if (!composer.show(view, view.inputUnavailable ?? hold ?? null)) { dom.composer.hidden = true; feedback(labels.readFailed, "retry"); dom.laidOut(); return; }
    if (operation?.state === "working") feedback(labels.working);
    else if (operation?.state === "unknown") feedback(operation.recovered?.message ?? labels.unknown, "check", operation.recovered?.check.label);
    else if (readFailed) feedback(labels.readFailed, "retry");
    else feedback(operation?.state === "failed" ? operation.reason ?? labels.actionFailed : "");
    // A submitted form becomes inert before it disappears. Keep Escape and reading in
    // this thread without moving someone who has already focused another control.
    const now = root.ownerDocument.activeElement;
    if (onControl && (now === root.ownerDocument.body || (now === focused && focused.closest("[inert], :disabled")))) {
      dom.find("thread").focus({ preventScroll: true });
    }
  }
  function accept(result: SubtaskConversationRead) {
    readFailed = false;
    if (result.state === "denied") {
      if (target) actions.forget(target);
      view = undefined; composer.close(); dom.composer.replaceChildren(); dom.composer.hidden = true;
      dom.forget(); dom.idle(); feedback(result.reason, "retry");
    } else { view = result.view; paint(); }
  }
  function close() {
    reader.stop(); dom.hide(); composer.close();
    dom.composer.replaceChildren(); dom.composer.hidden = true;
    target = undefined; view = undefined;
  }
  async function open(next: string) {
    if (dead) return;
    const returning = backFocus?.parent === next ? backFocus : undefined;
    reader.stop();
    if (view?.target !== next) view = undefined;
    target = next; readFailed = false; dom.show(next); composer.close(); dom.composer.hidden = !view;
    if (!view) dom.idle(); paint();
    const opening = reader.open(next), life = reader.signal(); await opening;
    const active = root.ownerDocument.activeElement;
    if (returning && life === reader.signal() && !root.hidden && (active === returning.from || active === root.ownerDocument.body)) {
      const entry = Array.from(dom.find("children").querySelectorAll<HTMLElement>("button")).find(button => button.dataset.subtaskOpen === returning.child);
      (entry ?? dom.find("head").querySelector<HTMLElement>("button"))?.focus();
    }
  }
  async function clicked(event: MouseEvent) {
    const button = (event.target as Element).closest<HTMLButtonElement>("button");
    if (!button || !root.contains(button) || button.disabled || button.closest(".mw-subtask__words, .mw-subtask__detail-body")) return;
    const startedHere = root.ownerDocument.activeElement === button;
    const enter = () => {
      if (startedHere && !root.hidden && root.ownerDocument.activeElement === root.ownerDocument.body) dom.find("head").querySelector<HTMLElement>("button")?.focus();
    };
    if (button.hasAttribute("data-subtask-back")) {
      const parent = view?.parent, child = target; close();
      if (startedHere && parent && child) backFocus = { parent: parent.target, child, from: button };
      try { options.onBack(parent); } finally { backFocus = undefined; }
    }
    else if (button.hasAttribute("data-subtask-close")) { close(); options.onClose(); }
    else if (button.hasAttribute("data-subtask-follow")) dom.latest();
    else if (button.hasAttribute("data-subtask-retry")) await reader.refresh();
    else if (view) {
      const child = view.children?.find(item => item.target === button.dataset.subtaskOpen);
      if (child && button.closest("[data-subtask-children]")) { await open(child.target); if (target === child.target) enter(); return; }
      const action = button.hasAttribute("data-subtask-check") ? undefined
        : [...(view.actions ?? []), ...(view.details ?? []).flatMap(detail => detail.actions ?? [])].find(item => item.id === button.dataset.subtaskAction && item.ref === button.dataset.subtaskActionRef);
      if (!action && !button.hasAttribute("data-subtask-check")) return;
      if (!button.closest("[data-subtask-context], .mw-subtask__answers, [data-subtask-feedback]")) return;
      await actions.run(view, action, reader.signal()!);
    }
  }
  const listener = (event: MouseEvent) => { void clicked(event).catch(() => { readFailed = true; paint(); }); };
  root.addEventListener("click", listener); root.hidden = true;
  return { open, close, refresh: () => reader.refresh(), destroy() { if (dead) return; close(); dead = true; actions.destroy(); composer.destroy(); root.removeEventListener("click", listener); dom.destroy(); } };
}
