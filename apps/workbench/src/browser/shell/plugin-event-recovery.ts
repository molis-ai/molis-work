import type {
  PluginEventRecoveryView,
  PluginEventResolutionRecord,
} from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { isAbortError, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { readRefusedResponse } from "@molis-ai/molis-work-ui-host";
import { toastFailure } from "../browser-utils.js";
import type { FrameScope } from "../plugin-frame/types.js";
import type { MarketHost, Route } from "./ports.js";

interface EventRecoveryCtx {
  root: HTMLElement;
  dlg: HTMLDialogElement;
  form: HTMLElement;
  stat: HTMLElement;
  err: HTMLElement;
  skip: HTMLButtonElement | null;
  retry: HTMLButtonElement | null;
  host: MarketHost;
  life: FrameScope;
  rows: PluginEventRecoveryView[];
  sel: PluginEventRecoveryView | null;
  fresh: boolean;
  busy: boolean;
  act: string;
  sig: AbortSignal | undefined;
  seq: number;
  until: number;
}

const eventRowKey = (row: PluginEventRecoveryView) =>
  JSON.stringify([
    row.cursor.subscriber_plugin_id,
    row.cursor.subscriber_install_id,
    row.cursor.subscriber_generation,
    row.cursor.source_plugin_id,
    row.cursor.event_type_id,
    row.cursor.type_version,
  ]);

function textNode<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className?: string) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  return item;
}

function eventTimeNode(at: string) {
  const item = textNode(
    "time",
    globalThis.t.text("common.generated.formatted", { value: { kind: "date", at, style: "datetime-with-seconds" } }),
  );
  item.dateTime = at;
  return item;
}

const eventSourceNodes = (row: PluginEventRecoveryView) => [
  globalThis.t.text("workbench.plugin-event-recovery.label") + " " + row.source_name + " · ",
  row.event?.occurred_at ? eventTimeNode(row.event.occurred_at) : "",
];

function paintEventRecoveryLists(
  root: HTMLElement,
  rows: PluginEventRecoveryView[],
  history: PluginEventResolutionRecord[] = [],
) {
  root.querySelector<HTMLElement>("[data-plugin-events-list]")!.replaceChildren(
    ...rows.map((row, index) => {
      const item = textNode("div", "", "plugin-event-row");
      const copy = textNode("div", "");
      const details = textNode("p", "");
      details.append(...eventSourceNodes(row));
      copy.append(textNode("strong", row.subscriber_name), details);
      if (row.unavailable_reason) copy.append(textNode("small", row.unavailable_reason));
      const button = textNode(
        "button",
        globalThis.t.text("workbench.plugin-event-recovery.review"),
        "mw-btn mw-btn--secondary",
      );
      button.type = "button";
      button.dataset.pluginEventOpen = String(index);
      item.append(copy, button);
      return item;
    }),
  );
  root.querySelector<HTMLElement>("[data-plugin-events-history]")!.hidden = !history.length;
  root.querySelector<HTMLElement>("[data-plugin-events-history-list]")!.replaceChildren(
    ...history.map((record) => {
      const row = textNode("p", "");
      row.append(
        eventTimeNode(record.resolved_at),
        " · " + record.actor_id + " · ",
        globalThis.t.text(
          record.decision === "skip"
            ? "workbench.plugin-event-recovery.skipped"
            : "workbench.plugin-event-recovery.retry-requested",
        ),
        " · " + record.event_id + (record.reason ? " · " + record.reason : ""),
      );
      return row;
    }),
  );
}

function showRecoveryMessage(c: EventRecoveryCtx, text: unknown) {
  if (typeof text === "string") c.err.textContent = text;
  else molisWorkRequest.show(c.err, text);
  c.err.hidden = !text;
}

function syncRecoveryControls(c: EventRecoveryCtx) {
  const { form, skip, retry, root, busy, fresh, sel, act } = c;
  form.querySelectorAll("button").forEach((item) => {
    item.disabled = busy;
  });
  const actionable = !busy && fresh && Boolean(sel?.can_recover);
  if (skip) {
    skip.disabled = !actionable;
    skip.textContent = globalThis.t.text(
      busy && act === "skip"
        ? "workbench.plugin-event-recovery.saving"
        : "workbench.plugin-event-recovery.skip-notification",
    );
  }
  if (retry) {
    retry.disabled = !actionable;
    retry.textContent = globalThis.t.text(
      busy && act === "retry"
        ? "workbench.plugin-event-recovery.saving"
        : "workbench.plugin-event-recovery.retry-action",
    );
  }
  root.querySelector<HTMLButtonElement>("[data-plugin-events-refresh]")!.disabled = busy;
}

function describeSelectedEvent(c: EventRecoveryCtx) {
  c.root
    .querySelector<HTMLElement>("[data-plugin-event-description]")!
    .replaceChildren(
      ...(c.sel
        ? [c.sel.subscriber_name + " · ", ...eventSourceNodes(c.sel)]
        : [
            globalThis.t.text(
              "workbench.plugin-event-recovery.notification-has-been-handled-no-longer-available-close",
            ),
          ]),
    );
  if (c.sel && !c.sel.can_recover) showRecoveryMessage(c, c.sel.unavailable_reason);
  syncRecoveryControls(c);
}

function revealRecoveryList(c: EventRecoveryCtx) {
  if (Date.now() > c.until) return;
  c.until = 0;
  c.root.scrollIntoView({
    block: "nearest",
    behavior: isCraftStill() ? "auto" : "smooth",
  });
  c.root.querySelector<HTMLElement>("[data-plugin-events-heading]")!.focus({ preventScroll: true });
}

async function loadRecoveryEvents(c: EventRecoveryCtx, reselect = false) {
  if (c.busy || !c.life.visible) return;
  const epoch = ++c.seq,
    oldKey = c.sel && eventRowKey(c.sel),
    signal = c.sig;
  c.fresh = false;
  syncRecoveryControls(c);
  c.stat.textContent = globalThis.t.text("workbench.plugin-event-recovery.loading-plugin-notifications");
  c.stat.classList.add("mw-loading");
  try {
    const body = await molisWorkRequest<{
      pending: PluginEventRecoveryView[];
      history: PluginEventResolutionRecord[];
    }>(c.host.route("/api/plugins/runtime/events"), {
      scope: c.life,
      signal,
      fallback: globalThis.t.text("workbench.plugin-event-recovery.could-not-load-plugin-notifications-please-refresh"),
    });
    if (epoch !== c.seq) return;
    const before = c.rows.length;
    c.rows = body.pending || [];
    paintEventRecoveryLists(c.root, c.rows, body.history || []);
    c.root.toggleAttribute("data-empty", !c.rows.length && !body.history?.length && !c.dlg.open && Date.now() > c.until);
    c.stat.classList.remove("mw-loading");
    c.stat.textContent = c.rows.length
      ? globalThis.t.text("workbench.plugin-event-recovery.some-notifications-need-review-other-plugins-can-continue")
      : globalThis.t.text("workbench.plugin-event-recovery.no-notifications-need-review");
    if (reselect && oldKey) {
      c.sel = c.rows.find((row) => eventRowKey(row) === oldKey) || null;
      showRecoveryMessage(c, "");
      describeSelectedEvent(c);
    }
    c.fresh = true;
    syncRecoveryControls(c);
    // What is said about them is over, or says something else, once the page looks at what waits again.
    if (c.rows.length !== before) document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
    revealRecoveryList(c);
  } catch (cause) {
    if (epoch === c.seq && !signal?.aborted && c.life.alive) {
      c.stat.classList.remove("mw-loading");
      molisWorkRequest.show(c.stat, cause);
      if (c.dlg.open) showRecoveryMessage(c, cause);
      c.root.removeAttribute("data-empty");
      c.fresh = false;
      syncRecoveryControls(c);
      revealRecoveryList(c);
    }
  }
}

async function submitRecoveryDecision(c: EventRecoveryCtx, decision: string) {
  if (c.busy || !c.fresh || !c.sel?.can_recover || (decision !== "skip" && decision !== "retry")) return;
  const cursor = c.sel.cursor,
    signal = c.sig;
  const input = {
    subscriber_plugin_id: cursor.subscriber_plugin_id,
    source_plugin_id: cursor.source_plugin_id,
    event_type_id: cursor.event_type_id,
    type_version: cursor.type_version,
    expected_install_id: cursor.subscriber_install_id,
    expected_generation: cursor.subscriber_generation,
    expected_manifest_digest: c.sel.subscriber_manifest_digest,
    event_id: c.sel.event!.event_id,
    decision,
  };
  c.busy = true;
  c.act = decision;
  syncRecoveryControls(c);
  showRecoveryMessage(c, "");
  try {
    await molisWorkRequest(c.host.route("/api/plugins/runtime/events/recover"), {
      body: input,
      scope: c.life,
      signal,
      fallback: globalThis.t.text(
        "workbench.plugin-event-recovery.outcome-could-not-be-confirmed-refresh-review-before",
      ),
    });
    c.dlg.close();
    c.sel = null;
    c.busy = false;
    c.act = "";
    await loadRecoveryEvents(c);
  } catch (cause) {
    if (!signal?.aborted && c.life.alive) {
      c.fresh = false;
      showRecoveryMessage(c, cause);
    }
  } finally {
    c.busy = false;
    c.act = "";
    if (c.life.alive) syncRecoveryControls(c);
  }
}

export const createEventRecovery = (host: MarketHost, market: HTMLElement) => {
  const root = market.querySelector<HTMLElement>("[data-plugin-events]")!;
  const life = host.mountPluginClient(root);
  if (!life) return { scope: () => {} };
  const q = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  const form = q("[data-plugin-event-form]");
  const c: EventRecoveryCtx = {
    root,
    dlg: root.querySelector<HTMLDialogElement>("[data-plugin-event-dialog]")!,
    form,
    stat: q("[data-plugin-events-status]"),
    err: q("[data-plugin-event-error]"),
    skip: form.querySelector<HTMLButtonElement>('[data-plugin-event-decision="skip"]'),
    retry: form.querySelector<HTMLButtonElement>('[data-plugin-event-decision="retry"]'),
    host,
    life,
    rows: [],
    sel: null,
    fresh: false,
    busy: false,
    act: "",
    sig: undefined,
    seq: 0,
    until: 0,
  };
  life.whenVisible((signal) => {
    c.sig = signal;
    void loadRecoveryEvents(c);
    return () => {
      c.seq++;
      c.fresh = false;
      if (c.dlg.open) c.dlg.close();
    };
  });
  life.listen(root, "click", (event) => {
    const target = event.target as HTMLElement;
    const open = target.closest<HTMLElement>("[data-plugin-event-open]");
    if (open && !c.busy) {
      c.sel = c.rows[Number(open.dataset.pluginEventOpen)];
      showRecoveryMessage(c, "");
      describeSelectedEvent(c);
      c.dlg.showModal();
      root.querySelector<HTMLElement>("[data-plugin-event-cancel]")?.focus();
      return;
    }
    if (target.closest<HTMLElement>("[data-plugin-event-cancel]") && !c.busy) {
      c.dlg.close();
      return;
    }
    if (target.closest<HTMLElement>("[data-plugin-events-refresh], [data-plugin-event-reload]")) {
      void loadRecoveryEvents(c, c.dlg.open);
      return;
    }
    const action = target.closest<HTMLElement>("[data-plugin-event-decision]");
    if (action) void submitRecoveryDecision(c, action.dataset.pluginEventDecision!);
  });
  life.listen(document, "molis-work:plugin-events-reveal", () => {
    c.root.removeAttribute("data-empty");
    c.until = Date.now() + 10000;
    if (life.visible) void loadRecoveryEvents(c);
  });
  life.listen(c.dlg, "cancel", (event) => {
    if (c.busy) event.preventDefault();
  });
  return {
    scope: (enabled: boolean) => {
      root.hidden = !enabled;
    },
  };
};

export function bindPortInput(route: Route, refreshArtifactAfterWrite: (source: HTMLElement) => () => void) {
  document.addEventListener("click", async (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLInputElement>("[data-artifact-port-input]")!;
    const row = button?.closest<HTMLElement>("[data-artifact-port]")!,
      section = row?.closest<HTMLElement>("[data-artifact-port-inputs]");
    if (!section || button.disabled) return;
    const status = section.querySelector<HTMLElement>("[data-artifact-port-inputs-status]")!;
    const refresh = refreshArtifactAfterWrite(section);
    button.disabled = true;
    status.textContent = "";
    try {
      await molisWorkRequest(route("/api/artifacts/plugin-inputs"), {
        body: {
          reference: JSON.parse(section.dataset.artifactReference!),
          plugin_id: row.dataset.pluginId,
          port: row.dataset.port,
          restore: button.dataset.artifactPortInput === "restore",
        },
        fallback: globalThis.t.text("workbench.port-input-ui.could-not-change-plugin-s-input"),
      });
      refresh();
    } catch (error) {
      molisWorkRequest.show(
        status,
        error,
        globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"),
      );
      button.disabled = false;
    }
  });
}

function artifactFileTargetOf(node: HTMLElement) {
  if (!node) return null;
  const name = (node.dataset.artifactFileName || "").trim();
  const path = (node.dataset.artifactFileUrl || "").trim();
  const mime = (node.dataset.artifactFileMime || "").trim();
  if (!name && !path && !mime) return null;
  return { ...(name ? { name } : {}), ...(path ? { path } : {}), ...(mime ? { mime_type: mime } : {}) };
}

export function renderArtifactFileHandlers(detail: HTMLElement | null | undefined) {
  const hostNode = detail?.querySelector<HTMLElement>("[data-artifact-file-name]");
  const slot = hostNode?.querySelector<HTMLElement>("[data-artifact-file-handlers]");
  if (!hostNode || !slot) return;
  const target: (ReturnType<typeof artifactFileTargetOf> & { content_base64?: string; size_bytes?: number }) | null =
    artifactFileTargetOf(hostNode);
  const matches = target ? globalThis.molisFileHandlers?.match?.(target, "any") || [] : [];
  const seen = new Set<string>();
  const nodes: HTMLButtonElement[] = [];
  for (const entry of matches) {
    const plugin = entry.plugin_name || entry.surface_id;
    const modes = [
      ...(entry.handler.preview_view ? ["preview"] : []),
      ...(entry.handler.import_action ? ["import"] : []),
      ...(entry.handler.export_action ? ["export"] : []),
    ];
    for (const mode of modes) {
      const key = entry.surface_id + "\x00" + mode;
      if (seen.has(key)) continue;
      seen.add(key);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-btn mw-btn--secondary";
      button.dataset.artifactFileOpen = "";
      button.dataset.handlerSurface = entry.surface_id;
      button.dataset.handlerMode = mode;
      button.textContent = globalThis.t.text(
        mode === "import"
          ? "workbench.file-handlers.import-with-plugin"
          : mode === "export"
            ? "workbench.file-handlers.export-with-plugin"
            : "workbench.file-handlers.open-in-plugin",
        { plugin },
      );
      nodes.push(button);
    }
  }
  slot.replaceChildren(...nodes);
  slot.hidden = !nodes.length;
}

// 「从这一版继续」 (A4b): the chosen plugin starts a new object from this version and it opens here.
export async function continueFromArtifact(button: HTMLButtonElement, host: MarketHost) {
  if (button.disabled) return;
  button.disabled = true;
  const { artifactReference, artifactContinue } = button.dataset;
  const current = () => button.isConnected && button.checkVisibility({ visibilityProperty: true }) &&
    button.dataset.artifactReference === artifactReference && button.dataset.artifactContinue === artifactContinue;
  let status = button.parentElement!.querySelector<HTMLElement>("[data-artifact-continue-status]");
  if (!status) {
    status = document.createElement("span");
    status.dataset.artifactContinueStatus = "";
    status.role = "status";
    button.parentElement!.append(status);
  }
  status.textContent = "";
  try {
    const payload = await molisWorkRequest<{ open?: { surface: string; id: string; title: string } }>(
      host.route("/api/artifacts/continue"),
      {
        body: { reference: JSON.parse(artifactReference!), plugin_id: artifactContinue },
        fallback: globalThis.t.text("workbench.plugin-workbench.could-not-continue-version"),
      },
    );
    if (!payload?.open?.id) throw new Error(globalThis.t.text("workbench.plugin-workbench.could-not-continue-version"));
    const { surface, id, title } = payload.open;
    const open = () => host.openTabItem(surface, id, title);
    if (current()) open();
    else window.molisToast?.(globalThis.t.text("workbench.home.created"), {
      action: { label: globalThis.t.text("common.control.open"), onClick: open },
    });
  } catch (error) {
    if (current()) molisWorkRequest.show(status, error);
    else toastFailure(error, globalThis.t.text("workbench.plugin-workbench.could-not-continue-version"));
  } finally {
    button.disabled = false;
  }
}

export async function openArtifactFileWithHandler(button: HTMLElement) {
  const hostNode = button.closest<HTMLElement>("[data-artifact-file-name]")!;
  const target: (ReturnType<typeof artifactFileTargetOf> & { content_base64?: string; size_bytes?: number }) | null =
    artifactFileTargetOf(hostNode);
  if (!target) return;
  const mode = button.dataset.handlerMode || "any";
  const surfaceId = button.dataset.handlerSurface || undefined;
  const fileUrl = hostNode?.dataset.artifactFileUrl;
  if ((mode === "import" || mode === "export") && fileUrl) {
    try {
      const response = await molisWorkRequest<Response>(fileUrl, { as: "response" });
      if (!response.ok) throw await readRefusedResponse(response, molisWorkRequest.text(null));
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = "";
      for (let index = 0; index < bytes.length; index += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      target.content_base64 = btoa(binary);
      target.size_bytes = bytes.length;
    } catch (error) {
      if (!isAbortError(error)) {
        toastFailure(error, undefined, { retry: () => void openArtifactFileWithHandler(button) });
      }
      return;
    }
  }
  document.dispatchEvent(new CustomEvent("molis-work:open-file", { detail: { file: target, mode, surfaceId } }));
}

interface ShownObject {
  readonly surface: string;
  readonly id: string;
}
interface RecordedSubject {
  readonly kind: string;
  readonly id: string;
  readonly version?: string;
}
interface UiFact {
  readonly fact: string;
  readonly stage?: string;
  readonly outcome?: string;
  readonly occurred_at?: string;
  readonly work?: { readonly work_ref: string };
  readonly subjects?: readonly RecordedSubject[];
  readonly detail?: Readonly<Record<string, string | number | boolean>>;
}
interface Minute {
  readonly at: string;
  readonly key: string;
  readonly surface: string;
  readonly id: string;
  seconds: number;
  scrolled: number;
}

const recordSubject = (kind: string, id: string, version?: string | number): RecordedSubject => ({
  kind: String(kind),
  id: String(id),
  ...(version !== undefined && version !== null && version !== "" ? { version: String(version) } : {}),
});

function createFactQueue(route: (path: string) => string) {
  const queue: { path: string; fact: UiFact }[] = [];
  const gaps = new Map<string, Map<string, number>>();
  const missed = (path: string, facts: UiFact[]) => {
    const batch = gaps.get(path) ?? new Map<string, number>();
    for (const item of facts) {
      const n = item.stage === "delivery_unknown" ? Number(item.detail?.count) : 1;
      batch.set(item.fact, (batch.get(item.fact) ?? 0) + n);
    }
    gaps.set(path, batch);
  };
  let timer: ReturnType<typeof setTimeout> | undefined,
    lastSent = 0;
  const schedule = () => {
    timer ??= setTimeout(send, Math.max(0, 2000 - (Date.now() - lastSent)));
  };
  const send = (leaving?: boolean) => {
    clearTimeout(timer);
    timer = undefined;
    if (!queue.length && !gaps.size) return;
    lastSent = Date.now();
    const batches = new Map<string, UiFact[]>();
    for (const [path, counts] of gaps) {
      batches.set(
        path,
        [...counts].map(([fact, count]) => ({ fact, stage: "delivery_unknown", outcome: "failed", detail: { count } })),
      );
    }
    gaps.clear();
    for (const { path, fact } of queue.splice(0, leaving === true ? queue.length : 100)) {
      const batch = batches.get(path) ?? [];
      batch.push(fact);
      batches.set(path, batch);
    }
    for (const [path, batch] of batches) {
      while (batch.length) {
        const facts = batch.splice(0, 100);
        void molisWorkRequest(path, { body: { facts }, keepalive: leaving === true, waitOnQuit: false }).catch(() => missed(path, facts));
      }
    }
    if (queue.length) schedule();
  };
  const record = (fact: UiFact) => {
    queue.push({
      path: route("/api/observation/ui"),
      fact: { outcome: "succeeded", occurred_at: new Date().toISOString(), ...fact },
    });
    schedule();
  };
  addEventListener("online", () => {
    if (gaps.size) schedule();
  });
  return { record, send };
}

function createCardObserver(record: (fact: UiFact) => void, send: (leaving?: boolean) => void) {
  const observed = new Map<Element, { workId: string; cardId: string; revision: number; option: string }>();
  const seenOptions = new WeakMap<Element, string>();
  const cardFact = (stage: "presented" | "chosen", workId: string, cardId: string, revision: number, option: string) =>
    record({
      fact: "ui.candidates",
      stage,
      work: { work_ref: workId },
      subjects: [recordSubject("automation_candidate", option, revision)],
      detail: { list: "automation", receipt_id: cardId + ":" + revision },
    });
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const candidate = observed.get(entry.target);
      if (!candidate || !entry.isIntersecting || document.hidden || !entry.target.isConnected) continue;
      cardFact("presented", candidate.workId, candidate.cardId, candidate.revision, candidate.option);
      observer.unobserve(entry.target);
      observed.delete(entry.target);
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    for (const button of observed.keys()) {
      observer.unobserve(button);
      observer.observe(button);
    }
  });
  return {
    watchCard(node: Element, workId: string, cardId: string, revision: number) {
      for (const previous of observed.keys()) {
        if (previous.isConnected) continue;
        observer.unobserve(previous);
        observed.delete(previous);
      }
      for (const button of Array.from(node.querySelectorAll<HTMLElement>("[data-ix-field=adopt] [data-ix-option]"))) {
        const option = button.dataset.ixOption,
          key = JSON.stringify([workId, cardId, revision, option]);
        if (!option || seenOptions.get(button) === key) continue;
        seenOptions.set(button, key);
        observed.set(button, { workId, cardId, revision, option });
        observer.observe(button);
      }
    },
    cardChoice(workId: string, cardId: string, revision: number, options: readonly string[]) {
      for (const option of options) cardFact("chosen", workId, cardId, revision, option);
      send();
    },
  };
}

/** The shell's UI stages, as work records (specs/observation-collection/design.md §4; OCL-07, OCL-10). */
export function workRecordsFactory(host: {
  readonly route: (path: string) => string;
  readonly current: () => ShownObject | null;
}) {
  const { record, send } = createFactQueue(host.route);
  const { watchCard, cardChoice } = createCardObserver(record, send);
  const shownKey = (shown: ShownObject | null) => (shown ? shown.surface + "\u0000" + shown.id : "");
  let shown: ShownObject | null = null,
    minute: Minute | null = null,
    scrolled = false;
  let located: {
    readonly work: { readonly work_ref: string };
    readonly item: RecordedSubject;
    readonly list: string;
  } | null = null;
  const closeMinute = () => {
    if (minute) {
      record({
        fact: "ui.dwell",
        stage: "minute",
        occurred_at: minute.at,
        subjects: [recordSubject(minute.surface, minute.id)],
        detail: { seconds: minute.seconds, scrolled_seconds: minute.scrolled },
      });
    }
    minute = null;
  };
  const tick = () => {
    const now = host.current(),
      at = new Date().toISOString().slice(0, 16) + ":00.000Z";
    if (minute && (minute.at !== at || minute.key !== shownKey(now))) closeMinute();
    if (shownKey(now) !== shownKey(shown)) {
      if (now)
        record({
          fact: "ui.open",
          stage: "shown",
          subjects: [recordSubject(now.surface, now.id)],
          detail: { surface: now.surface },
        });
      shown = now;
    }
    if (now && document.visibilityState === "visible" && document.hasFocus()) {
      minute ??= { at, key: shownKey(now), surface: now.surface, id: now.id, seconds: 0, scrolled: 0 };
      minute.seconds += 1;
      if (scrolled) minute.scrolled += 1;
    }
    scrolled = false;
  };
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  const startTimer = () => {
    if (tickTimer === undefined && document.visibilityState === "visible") tickTimer = setInterval(tick, 1000);
  };
  const stopTimer = () => {
    if (tickTimer !== undefined) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
  };
  startTimer();
  document.addEventListener(
    "scroll",
    () => {
      scrolled = true;
    },
    { capture: true, passive: true },
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      stopTimer();
      closeMinute();
      send(true);
    } else {
      tick();
      startTimer();
    }
  });
  addEventListener("pagehide", () => {
    stopTimer();
    closeMinute();
    send(true);
  });
  addEventListener("pageshow", () => {
    if (document.visibilityState === "visible") {
      tick();
      startTimer();
    }
  });
  const interaction = (list: string, ref?: string) => {
    const work = {
      work_ref: ref && ref.startsWith("ui:" + list + ":") ? ref : "ui:" + list + ":" + crypto.randomUUID(),
    };
    return {
      ref: work.work_ref,
      presented: (
        items: readonly RecordedSubject[],
        detail: Readonly<Record<string, string | number | boolean>> = {},
      ) =>
        record({
          fact: "ui.candidates",
          stage: "presented",
          work,
          subjects: items,
          detail: { list, count: items.length, ...detail },
        }),
      /** Really in sight, not only in the list. */
      viewed: (items: readonly RecordedSubject[]) =>
        record({ fact: "ui.candidates", stage: "viewed", work, subjects: items, detail: { list, count: items.length } }),
      chosen: (item: RecordedSubject, index: number, detail: Readonly<Record<string, string | number | boolean>> = {}) =>
        record({ fact: "ui.candidates", stage: "chosen", work, subjects: [item], detail: { list, index, ...detail } }),
      dismissed: () =>
        record({ fact: "ui.candidates", stage: "dismissed", outcome: "no_action", work, detail: { list } }),
      locate: (
        stage: string,
        item: RecordedSubject,
        outcome?: string,
        detail: Readonly<Record<string, string | number | boolean>> = {},
      ) => {
        if (stage === "requested") located = { work, item, list };
        return record({
          fact: "ui.locate",
          stage,
          work,
          subjects: [item],
          ...(outcome ? { outcome } : {}),
          detail: { list, ...detail },
        });
      },
    };
  };
  const returned = () => {
    if (!located) return;
    record({
      fact: "ui.locate",
      stage: "returned",
      work: located.work,
      subjects: [located.item],
      detail: { list: located.list },
    });
    located = null;
  };
  return { record, subject: recordSubject, interaction, returned, watchCard, cardChoice };
}
