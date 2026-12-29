import type { SettingsEmbed } from "../elements.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { SyncRecoveryRecord } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import {
  bindProjects,
  compareVersions,
  countWords,
  dialogs,
  namespace,
  node,
  type Available,
  type Collection,
  type Conflict,
  type ConflictPage,
  type Cursor,
  type Request,
  type State,
  type SyncPage,
  type Unavailable,
} from "./dialogs.js";
import { bindStorage, historyViews } from "./storage.js";

interface ConflictGroup {
  signature: string;
  nodes: HTMLElement[];
  space: string;
  partition?: string;
  pending?: { generation: number; reload: () => Promise<void> };
}
const mounted = new WeakMap<HTMLElement, () => Promise<void>>();
interface SyncCtx {
  root: HTMLElement;
  form: HTMLFormElement;
  fields: HTMLElement;
  status: HTMLElement;
  account: HTMLElement;
  error: HTMLElement;
  retry: HTMLElement;
  state: State | null;
  busy: boolean;
  disabled: Array<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>;
  dirty: boolean;
  listSnapshot: string | null;
  readGeneration: number;
  actionGeneration: number;
  loading: boolean;
  retryAction?: () => void;
  structure: string | null;
  collectionInputs: HTMLInputElement[];
  collectionCounts: HTMLElement[];
  conflictGroups: Map<string, ConflictGroup>;
  request: Request;
  page: SyncPage;
  dialogViews: ReturnType<typeof dialogs>;
  cloudHistory: ReturnType<typeof historyViews>["cloudHistory"];
  compare: ReturnType<typeof compareVersions>;
  resetQuota(): void;
  runNow(): void;
  render(data: State): void;
  load(): Promise<void>;
}

const syncMegabytes = (bytes: number, places: number) =>
  globalThis.numberArg(Number((bytes / 1e6).toFixed(places)), "decimal");

function buildConflictRow(ctx: SyncCtx, collection: Collection, item: Conflict) {
  const readText = globalThis.t.text;
  const row = node("section", "settings-section");
  row.append(
    node("h2", "", collection.title + " · " + (item.title || readText("workbench.settings-sync.object-id", { id: cutTail(item.key, 24) }))),
    node("p", "", item.reason),
  );
  const details = node("details", "settings-data-disclosure");
  details.append(node("summary", "", readText("workbench.settings-sync.asset-identity")), node("code", "", item.key));
  row.append(details);
  if (item.waiting) {
    const b = node("button", "mw-btn mw-btn--secondary", readText("workbench.settings-sync.retry-sync"));
    b.type = "button";
    b.addEventListener("click", () => ctx.runNow());
    row.append(b);
    return row;
  }
  row.append(ctx.dialogViews.button("workbench.settings-sync.compare-versions", () => ctx.compare(collection, item, row)));
  return row;
}

function renderCollectionFields(ctx: SyncCtx, data: Available, draft: Map<string, boolean> | null, rebuild: boolean) {
  const readText = globalThis.t.text;
  const selected = new Set(data.policy.selections.map(namespace));
  if (rebuild) ctx.fields.replaceChildren(node("legend", "", readText("workbench.settings-sync.content-sync")));
  const groups: [string, (item: Collection) => boolean][] = [
    [readText("workbench.settings-sync.group-platform"), (item) => item.group === "platform"],
    [readText("workbench.settings-sync.group-plugins"), (item) => item.group !== "platform"],
  ];
  for (const [groupLabel, match] of groups) {
    const items = data.collections.map((item, index) => [index, item] as const).filter(([, item]) => !item.follows && match(item));
    if (!items.length) continue;
    if (rebuild) ctx.fields.append(node("p", "settings-muted", groupLabel));
    for (const [index, item] of items) {
      if (rebuild) {
        const row = node("div", "sync-row"), label = node("label", "mw-check-row");
        const input = node("input", "mw-check");
        input.type = "checkbox";
        input.dataset.slot = "checkbox";
        input.dataset.collection = String(index);
        const count = node("span", "settings-muted");
        label.append(input, node("span", "", item.title));
        row.append(label, count);
        ctx.fields.append(row);
        ctx.collectionInputs[index] = input;
        ctx.collectionCounts[index] = count;
      }
      const ns = namespace(item.selection);
      const checked = draft?.get(ns) ?? selected.has(ns);
      if (ctx.collectionInputs[index].checked !== checked) ctx.collectionInputs[index].checked = checked;
      const counted = [item, ...data.collections.filter((row) => row.follows && namespace(row.follows) === ns)];
      const total = (key: "pending" | "waitingCount" | "decisionCount") => counted.reduce((sum, row) => sum + row[key], 0);
      const waiting = total("waitingCount");
      const countText =
        countWords("workbench.settings-sync.pending-upload", total("pending")) +
        " · " +
        countWords("workbench.settings-sync.conflict", total("decisionCount")) +
        (waiting ? " · " + countWords("workbench.settings-sync.waiting-linked-assets", waiting) : "");
      if (ctx.collectionCounts[index].textContent !== countText) ctx.collectionCounts[index].textContent = countText;
    }
  }
  return selected;
}

function buildConflictGroup(ctx: SyncCtx, data: Available, collection: Collection, group: ConflictGroup) {
  const readText = globalThis.t.text;
  const ns = namespace(collection.selection);
  const rows = group.nodes;
  const partitions = collection.partitions || [], space = data.policy.spaceId;
  let body: HTMLElement | undefined, pageRead = 0;
  const live = (token: number, generation: number) =>
    ctx.root.isConnected && ctx.conflictGroups.get(ns) === group && token === pageRead &&
    ctx.actionGeneration === generation && ctx.state?.policy?.spaceId === space;
  const queryPage = (current: () => boolean, cursor?: Cursor | null) => {
    const query = new URLSearchParams({ namespace: ns });
    if (group.partition) query.set("partition", group.partition);
    if (cursor) { query.set("after", cursor.key); query.set("waiting", String(cursor.waiting)); query.set("snapshot", cursor.snapshot); }
    return ctx.page.read<ConflictPage>("/conflicts?" + query, current);
  };
  const pageNodes = (page: ConflictPage): HTMLElement[] => {
    const nodes = page.conflicts.map((item) => buildConflictRow(ctx, collection, item));
    if (!page.nextConflict) return nodes;
    const more = ctx.dialogViews.button("workbench.settings-sync.load-more", async () => {
      if (more.disabled || ctx.busy) return;
      more.disabled = true;
      const token = ++pageRead, generation = ctx.actionGeneration;
      try {
        const current = () => live(token, generation) && more.isConnected;
        const next = await queryPage(current, page.nextConflict);
        if (!current()) return;
        if (next.restarted && !body) {
          const read = ctx.readGeneration;
          const fresh = await ctx.request("");
          if (live(token, generation) && read === ctx.readGeneration) ctx.render(fresh);
          return;
        }
        const extra = pageNodes(next);
        if (next.restarted) body!.replaceChildren(...extra);
        else { more.before(...extra); if (!body) rows.splice(rows.indexOf(more), 1, ...extra); more.remove(); }
      } catch (failure) {
        if (live(token, generation)) {
          ctx.error.hidden = false;
          molisWorkRequest.show(ctx.error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
        }
      } finally {
        // An action started during paging skipped this already disabled button.
        if (ctx.busy) ctx.disabled.push(more);
        else more.disabled = false;
      }
    });
    nodes.push(more);
    return nodes;
  };
  if (partitions.length > 1) {
    const label = node("label", "mw-check-row", collection.title + " · " + readText("workbench.sessions.filter-projects"));
    const filter = node("select", "");
    for (const option of [{ id: "", title: readText("workbench.authorization.all-projects") }, ...partitions]) {
      const entry = node("option", "", option.title);
      entry.value = option.id;
      filter.append(entry);
    }
    const partitionBody = (body = node("div", ""));
    label.append(filter);
    rows.push(label, body);
    const loadPartition = async () => {
      if (ctx.conflictGroups.get(ns) !== group || !ctx.root.isConnected) return;
      // Discard an older full-page read, but leave other collections independent.
      ctx.readGeneration++;
      const token = ++pageRead, generation = ctx.actionGeneration;
      group.pending = { generation, reload: loadPartition };
      group.partition = filter.value;
      partitionBody.replaceChildren(node("p", "settings-muted mw-loading", readText("workbench.settings-sync.loading")));
      try {
        const page = await queryPage(() => live(token, generation));
        if (!live(token, generation)) return;
        const items = pageNodes(page);
        partitionBody.replaceChildren(...(items.length ? items : [node("p", "settings-muted", readText("workbench.agent-question-card.no-matches"))]));
      } catch (failure) {
        if (live(token, generation)) {
          const error = node("p", "settings-form-error", null, { role: "alert" });
          molisWorkRequest.show(error, failure, readText("workbench.settings-sync.sync-temporarily-unavailable"), { retry: loadPartition });
          partitionBody.replaceChildren(error);
          if (!stepOf(failure)) partitionBody.append(ctx.dialogViews.button("common.control.retry", loadPartition));
        }
      } finally {
        if (live(token, generation)) group.pending = undefined;
      }
    };
    filter.addEventListener("change", loadPartition);
    if (group.partition) {
      filter.value = group.partition;
      void loadPartition();
    } else body.append(...pageNodes(collection));
  } else rows.push(...pageNodes(collection));
  for (const item of collection.failures || []) {
    const row = node("section", "settings-section");
    row.append(
      node("h2", "", readText("workbench.settings-sync.items-needing-attention")),
      node("p", "", item.reason),
      node("code", "", item.key),
      ctx.dialogViews.button("workbench.settings-sync.retry-item", () =>
        ctx.page.act(() => ctx.request("/retry-item", { namespace: ns, key: item.key, direction: item.direction }, "POST")),
      ),
    );
    rows.push(row);
  }
}

function renderRetainedHistory(ctx: SyncCtx, data: Available) {
  const readText = globalThis.t.text;
  const history = ctx.root.querySelector<HTMLElement>("[data-sync-history]")!;
  history.replaceChildren();
  const retained = node("details", "settings-data-disclosure");
  retained.append(node("summary", "", readText("workbench.settings-sync.retained-versions")));
  history.append(retained);
  for (const collection of data.collections) {
    const entry = node("div", "sync-row");
    entry.append(
      node("span", "", collection.title),
      ctx.dialogViews.button("workbench.settings-sync.cloud-history", () => ctx.cloudHistory(collection)),
      ctx.dialogViews.button("workbench.settings-sync.local-history", async () => {
        const current = ctx.dialogViews.beginRead(entry);
        try {
          const response = await ctx.page.read<{ items: SyncRecoveryRecord[] }>(
            "/recoveries?namespace=" + encodeURIComponent(namespace(collection.selection)), current,
          );
          if (!current()) return;
          const body = node("div", "");
          const problem = node("p", "settings-form-error", null, { role: "alert", hidden: true });
          body.append(problem);
          if (!response.items.length) body.append(node("p", "settings-muted", readText("workbench.settings-sync.no-retained-versions")));
          for (const item of response.items) {
            body.append(node("p", "", item.key), ctx.dialogViews.button("workbench.settings-sync.view-restore", () => ctx.compare(collection, item, body, true, problem)));
          }
          ctx.dialogViews.sheet("workbench.settings-sync.local-history", body, []);
        } catch (failure) {
          if (!current()) return;
          ctx.error.hidden = false;
          molisWorkRequest.show(ctx.error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
        }
      }),
    );
    retained.append(entry);
  }
}

function renderSyncLists(ctx: SyncCtx, data: Available, draft: Map<string, boolean> | null) {
  const shape = JSON.stringify([data.policy.spaceId, document.documentElement?.lang, data.collections.map((c) => [namespace(c.selection), c.title, c.group])]);
  const rebuild = ctx.structure !== shape;
  ctx.structure = shape;
  const conflicts = ctx.root.querySelector<HTMLElement>("[data-sync-conflicts]")!;
  const previousGroups = ctx.conflictGroups;
  if (rebuild) {
    ctx.collectionInputs.length = 0;
    ctx.collectionCounts.length = 0;
    ctx.conflictGroups = new Map();
    conflicts.replaceChildren();
  }
  const selected = renderCollectionFields(ctx, data, draft, rebuild);
  let previous: HTMLElement | undefined;
  for (const collection of data.collections) {
    const ns = namespace(collection.selection);
    const signature = JSON.stringify([collection.conflicts, collection.nextConflict, collection.partitions, collection.failures, selected.has(ns), data.policy.revision]);
    const old = previousGroups.get(ns);
    if (!rebuild && old?.signature === signature) { previous = old.nodes.at(-1) || previous; continue; }
    if (!rebuild) for (const element of old?.nodes || []) element.remove();
    const group: ConflictGroup = { signature, nodes: [], space: data.policy.spaceId };
    const partitions = collection.partitions || [];
    if (old?.space === group.space && old.partition && partitions.length > 1 && partitions.some(p => p.id === old.partition))
      group.partition = old.partition;
    ctx.conflictGroups.set(ns, group);
    buildConflictGroup(ctx, data, collection, group);
    if (group.nodes.length) {
      if (rebuild || !conflicts.firstChild) conflicts.append(...group.nodes);
      else if (previous) previous.after(...group.nodes);
      else conflicts.firstChild.before(...group.nodes);
      previous = group.nodes.at(-1);
    }
  }
  if (rebuild) renderRetainedHistory(ctx, data);
}

function renderSyncState(ctx: SyncCtx, data: State) {
  const readText = globalThis.t.text;
  const previous = ctx.state;
  const draft =
    ctx.dirty && ctx.state?.policy?.spaceId === data.policy?.spaceId && ctx.state?.policy?.revision === data.policy?.revision
      ? new Map(
          [...ctx.fields.querySelectorAll<HTMLInputElement>("[data-collection]")].map((input) => [
            namespace((previous as Available).collections[Number(input.dataset.collection)].selection),
            input.checked,
          ]),
        )
      : null;
  if (ctx.state?.policy?.spaceId && data.policy?.spaceId !== ctx.state.policy.spaceId) {
    document.querySelectorAll<HTMLDialogElement>("[data-sync-dialog]").forEach((dialog) => dialog.close());
    ctx.resetQuota();
  }
  const identity = ctx.root.querySelector<HTMLElement>("[data-sync-identity]")!;
  identity.style.overflowWrap = "anywhere";
  identity.textContent = data.available
    ? readText("workbench.settings-sync.space-space-device-device", {
        space: [readText(data.space_kind === "team" ? "workbench.spaces.team" : "workbench.account-menu.personal-space"),
          document.querySelector<HTMLElement>('[data-personal-name][translate="no"]')?.textContent?.trim()].filter(Boolean).join(" · "),
        device: data.device_label || readText("workbench.settings-sections.this-device"),
      })
    : "";
  ctx.root.querySelector<HTMLElement>("[data-sync-copy-local]")!.hidden = data.copyAvailable !== true;
  ctx.state = data;
  ctx.form.hidden = !data.available;
  ctx.status.classList.remove("mw-loading");
  ctx.account.replaceChildren();
  ctx.retry.hidden = true;
  ctx.root.querySelector<HTMLElement>("[data-sync-tools]")!.hidden = !data.available;
  ctx.root.querySelector<HTMLElement>("[data-sync-projects]")!.hidden = !data.available;
  if (!data.available) {
    ctx.listSnapshot = null;
    ctx.structure = null;
    ctx.dirty = false;
    ctx.retryAction = undefined;
    ctx.error.hidden = true;
    ctx.error.textContent = "";
    ctx.status.dataset.syncComplete = "false";
    ctx.conflictGroups.clear();
    ctx.fields.replaceChildren();
    ctx.status.textContent = data.reason;
    if (data.localAction || data.expired) {
      const action = document.createElement("button");
      action.type = "button";
      action.className = "mw-btn mw-btn--secondary mw-btn--sm";
      if (data.expired) {
        action.dataset.personalAction = "login";
        action.textContent = readText("workbench.account.sign-in-again");
      } else if (data.localAction === "switch-space") {
        action.dataset.personalAction = "spaces";
        action.textContent = readText("workbench.spaces.switch");
      } else {
        action.setAttribute("data-unified-account-link", "");
        action.textContent = readText("workbench.account.sign-in-register");
      }
      ctx.account.append(" ", action);
    } else {
      // A service outage can follow a write. Retry only the status read.
      ctx.retryAction = () => void ctx.load();
      ctx.retry.textContent = readText("common.control.retry");
      ctx.retry.hidden = false;
    }
    ctx.root.querySelector<HTMLElement>("[data-sync-conflicts]")!.replaceChildren();
    ctx.root.querySelector<HTMLElement>("[data-sync-history]")!.replaceChildren();
    return;
  }
  ctx.root.querySelector<HTMLElement>("[data-sync-quota]")!.textContent = data.quota
    ? readText("workbench.settings-sync.cloud-storage", { used: syncMegabytes(data.quota.usedBytes, 2), limit: syncMegabytes(data.quota.limitBytes, 0) })
    : "";
  ctx.root.querySelector<HTMLInputElement>("[data-sync-automatic]")!.checked = data.device.automatic === true;
  ctx.root.querySelector<HTMLElement>("[data-sync-reload]")!.textContent = readText(ctx.dirty
    ? "workbench.settings-sync.discard-draft" : "workbench.settings-sync.reload");
  const progress = data.progress, tx = data.transfer;
  ctx.status.dataset.syncComplete = String(progress.complete);
  ctx.status.textContent = data.running
    ? tx && tx.total > 0
      ? readText("workbench.settings-sync.syncing-progress", { done: syncMegabytes(tx.done, 1), total: syncMegabytes(tx.total, 1) })
      : readText("workbench.settings-sync.syncing")
    : !progress.selected
      ? readText("workbench.settings-sync.choose-content-sync")
      : progress.complete
        ? readText("workbench.settings-sync.selected-content-synced-last-check")
        : data.error || progress.conflicts || progress.waiting || progress.failures || progress.unavailable
          ? readText("workbench.settings-sync.sync-not-complete")
          : progress.pending
            ? readText("workbench.settings-sync.waiting-sync")
            : readText("workbench.settings-sync.sync-has-not-started");
  const counts = [
    progress.pending && countWords("workbench.settings-sync.pending-upload", progress.pending),
    progress.conflicts && countWords("workbench.settings-sync.conflict", progress.conflicts),
    progress.waiting && countWords("workbench.settings-sync.waiting-linked-assets", progress.waiting),
    progress.failures && countWords("workbench.settings-sync.items-needing-attention-count", progress.failures),
    progress.unavailable && countWords("workbench.settings-sync.unavailable-collections", progress.unavailable),
  ].filter(Boolean);
  if (counts.length) ctx.status.textContent += " · " + counts.join(" · ");
  if (data.lastSuccess)
    ctx.status.textContent += " · " + readText("workbench.settings-sync.last-completed", { time: { kind: "date", at: data.lastSuccess, style: "datetime-with-seconds" } });
  const snapshot = JSON.stringify([document.documentElement?.lang, data.policy, data.collections]);
  if (snapshot !== ctx.listSnapshot || draft) { renderSyncLists(ctx, data, draft); ctx.listSnapshot = snapshot; }
  ctx.error.hidden = !data.error;
  ctx.error.textContent = data.error ? data.error : "";
}

function bindSyncStream(ctx: SyncCtx, retain?: SettingsEmbed["retain"]) {
  const refreshIfIdle = () => {
    if (!ctx.root.isConnected) { if (!retain) stopStream(); return; }
    if (!document.hidden && ctx.root.getClientRects().length && !ctx.busy && !ctx.dirty && (ctx.retry.hidden || ctx.error.hidden) && !ctx.root.contains(document.activeElement))
      void ctx.load();
  };
  let lost = false;
  const stream = globalThis.molisWorkSubscribeShellEvents?.({
    frame(frame) { if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "sync")) refreshIfIdle(); },
    status(state) { if (state === "lost") lost = true; else if (state === "open" && lost) { lost = false; refreshIfIdle(); } },
  });
  const stopStream = () => { stream?.close(); document.removeEventListener?.("visibilitychange", refreshIfIdle); };
  document.addEventListener("visibilitychange", refreshIfIdle);
  if (retain) retain({ dispose() { mounted.delete(ctx.root); stopStream(); } });
  else globalThis.addEventListener?.("pagehide", stopStream, { once: true });
}

export function mount(root: HTMLElement, retain?: SettingsEmbed["retain"]) {
  const refresh = mounted.get(root);
  if (refresh) { void refresh(); return; }
  // A cached form still owns its receipts while another settings section is visible.
  const currentPage = () => retain ? mounted.has(root) : root.isConnected;
  const readText = globalThis.t.text;
  const form = root.querySelector<HTMLFormElement>("[data-sync-form]")!,
    fields = root.querySelector<HTMLElement>("[data-sync-fields]")!;
  const status = root.querySelector<HTMLElement>("[data-sync-status]")!,
    account = root.querySelector<HTMLElement>("[data-sync-account]")!,
    error = root.querySelector<HTMLElement>("[data-sync-error]")!,
    retry = root.querySelector<HTMLElement>("[data-sync-retry]")!;
  const showUnavailable = (message = readText("workbench.settings-sync.sync-temporarily-unavailable")) => {
    account.replaceChildren();
    status.dataset.syncComplete = "false";
    status.textContent = message;
    status.classList.remove("mw-loading");
  };
  const request = async <T = State>(path: string, body?: object, method?: Parameters<Request>[2], base = "/api/sync", current?: () => boolean) => {
    const before = space();
    const value = await molisWorkRequest<T | Unavailable>(base + path, {
      method: method || "GET",
      headers: before ? { "x-molis-sync-space": before } : {},
      ...(body === undefined ? {} : { body }),
      fallback: readText("workbench.settings-sync.sync-temporarily-unavailable"),
    });
    // The Host can report a paused service on every sync route, including a write.
    if (path && base === "/api/sync" && value && typeof value === "object" && "available" in value && value.available === false) {
      const paused = value as Unavailable;
      if (currentPage() && space() === before && (!current || current())) ctx.render(paused);
      throw new Error(paused.reason);
    }
    return value as T;
  };
  const space = () => ctx.state?.policy?.spaceId;
  let retryReplacesDraft = false;
  const act: SyncPage["act"] = async (work, { automatic, propagate, retry: onRetry, replaceDraft } = {}) => {
    if (ctx.busy) { if (propagate) throw new Error(readText("workbench.settings-sync.syncing")); return; }
    // Retrying one item, resolving a conflict or restoring a version also triggers
    // a round for the saved scope. Do not run it under a different draft.
    if (ctx.dirty && !replaceDraft && automatic === undefined) {
      const message = readText("workbench.settings-sync.save-before-syncing");
      if (propagate) throw new Error(message);
      error.textContent = message;
      error.hidden = false;
      return;
    }
    const target = space();
    ctx.busy = true; ctx.retryAction = undefined; ctx.readGeneration++; ctx.actionGeneration++;
    retryReplacesDraft = Boolean(replaceDraft);
    error.hidden = true; retry.hidden = true;
    const disabled = ctx.disabled;
    root.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("button,input,select").forEach((el) => { if (!el.disabled) { el.disabled = true; disabled.push(el); } });
    try {
      const data = await work();
      if (!currentPage()) return;
      if (!data.available || target !== data.policy.spaceId || replaceDraft) {
        if (ctx.dirty) ctx.listSnapshot = null;
        ctx.dirty = false;
      }
      // A device setting never saves the shared selection. Even if another device
      // changed it, keep this draft based on the revision the person actually saw.
      if (ctx.dirty && ctx.state?.available && data.available && ctx.state.policy.revision !== data.policy.revision) {
        ctx.render({ ...ctx.state, device: data.device });
      } else ctx.render(data);
    } catch (failure) {
      if (currentPage() && target === space()) {
        const again = () => { if (ctx.retryAction === again && root.isConnected && target === space()) onRetry?.(); };
        ctx.retryAction = onRetry ? again : undefined;
        molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"), onRetry ? { retry: again } : undefined);
        error.hidden = false; retry.hidden = !onRetry || Boolean(stepOf(failure));
        retry.textContent = automatic === undefined ? readText("common.control.retry")
          : automatic ? readText("workbench.settings-sync.retry-enable") : readText("workbench.settings-sync.retry-disable");
        showUnavailable(automatic === undefined ? undefined
          : automatic ? readText("workbench.settings-sync.enable-unconfirmed") : readText("workbench.settings-sync.disable-unconfirmed"));
      }
      if (propagate) throw failure;
    } finally {
      ctx.busy = false;
      for (const el of disabled) el.disabled = false;
      disabled.length = 0;
      // A write invalidated an in-flight project filter. Only re-read if the group survived.
      for (const { pending } of ctx.conflictGroups.values())
        if (pending && pending.generation !== ctx.actionGeneration) void pending.reload();
    }
  };
  const page: SyncPage = {
    root, error, space, request, act,
    read: <T>(path: string, current: () => boolean) => request<T>(path, undefined, "GET", "/api/sync", current),
  };
  const dialogViews = dialogs(root, error, space);
  const { cloudHistory, openTrash } = historyViews(page, dialogViews);
  const ctx: SyncCtx = {
    root, form, fields, status, account, error, retry, state: null, busy: false, dirty: false, listSnapshot: null,
    readGeneration: 0, actionGeneration: 0, disabled: [], loading: false, structure: null, collectionInputs: [], collectionCounts: [], conflictGroups: new Map(),
    request, page, dialogViews, cloudHistory, compare: compareVersions(page, dialogViews), resetQuota: () => {}, runNow,
    render: (data) => renderSyncState(ctx, data),
    async load() {
      if (ctx.loading || ctx.busy || ctx.dirty) return;
      ctx.loading = true;
      const generation = ctx.readGeneration;
      try {
        const data = await request("");
        if (!currentPage() || generation !== ctx.readGeneration) return;
        ctx.render(data);
      } catch (failure) {
        if (!currentPage() || generation !== ctx.readGeneration) return;
        ctx.retryAction = () => void ctx.load();
        retry.textContent = readText("common.control.retry");
        molisWorkRequest.show(error, failure, readText("workbench.settings-sync.sync-temporarily-unavailable"), { retry: () => void ctx.load() });
        error.hidden = false; retry.hidden = Boolean(stepOf(failure));
        showUnavailable();
      } finally { ctx.loading = false; }
    },
  };
  bindProjects(page, dialogViews, () => ctx.load());
  ctx.resetQuota = bindStorage(page, dialogViews, openTrash, syncMegabytes, () => ctx.load());
  mounted.set(root, async () => { if (!ctx.retryAction) await ctx.load(); });
  form.addEventListener("change", (event) => {
    if ((event.target as Element).matches("[data-sync-automatic]")) return;
    ctx.dirty = true; ctx.readGeneration++;
    root.querySelector<HTMLElement>("[data-sync-reload]")!.textContent = readText("workbench.settings-sync.discard-draft");
    if (retryReplacesDraft && ctx.retryAction) {
      ctx.retryAction = undefined;
      retry.hidden = true;
      error.textContent = readText("workbench.settings-sync.selection-changed");
    }
  });
  root.querySelector<HTMLInputElement>("[data-sync-automatic]")!.addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement, automatic = input.checked, target = space();
    const update = () => {
      if (!ctx.state?.available || target !== space() || !root.isConnected) return;
      const previous = ctx.state.device.automatic === true;
      input.checked = automatic;
      void act(async () => {
        try { return await request("/device", { automatic }, "PUT"); }
        catch (err) { input.checked = previous; throw err; }
      }, { automatic, retry: update });
    };
    update();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!ctx.state?.available) return;
    const current = ctx.state;
    const selections = [...current.unavailable, ...[...fields.querySelectorAll<HTMLInputElement>("input:checked")].map((input) => current.collections[Number(input.dataset.collection)].selection)];
    void act(() => request("/policy", { ...current.policy, selections }, "PUT"), { replaceDraft: true, retry: () => form.requestSubmit() });
  });
  function runNow() {
    void act(() => {
      status.dataset.syncComplete = "false";
      status.textContent = readText("workbench.settings-sync.syncing");
      return request("/run", {}, "POST");
    }, { retry: runNow });
  }
  root.querySelector<HTMLElement>("[data-sync-run]")!.addEventListener("click", runNow);
  const reload = (): Promise<void> => act(() => request(""), { replaceDraft: true, retry: reload });
  root.querySelector<HTMLElement>("[data-sync-reload]")!.addEventListener("click", reload);
  retry.addEventListener("click", () => ctx.retryAction?.());
  void ctx.load();
  bindSyncStream(ctx, retain);
}
