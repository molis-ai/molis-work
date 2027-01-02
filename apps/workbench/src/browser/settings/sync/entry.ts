import { renderButton, renderSelect, renderSettingRow, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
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
  displayedPartition?: string;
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
  dirty: boolean;
  listSnapshot: string | null;
  readGeneration: number;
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
  render(data: State): void;
  load(): Promise<void>;
}

const syncMegabytes = (bytes: number, places: number) =>
  globalThis.numberArg(Number((bytes / 1e6).toFixed(places)), "decimal");

function buildConflictRow(ctx: SyncCtx, collection: Collection, item: Conflict) {
  const readText = globalThis.t.text;
  const row = node("div");
  row.innerHTML = renderSettingRow({
    name: collection.title + " · " + (item.title || readText("workbench.settings-sync.object-id", { id: String(item.key).slice(-24) })),
    hint: item.reason, control: '<span data-conflict-action></span>',
  });
  const action = row.querySelector<HTMLElement>("[data-conflict-action]")!;
  const details = node("details", "settings-data-disclosure");
  details.append(node("summary", "", readText("workbench.settings-sync.asset-identity")), node("code", "", item.key));
  row.append(details);
  action.append(item.waiting
    ? ctx.dialogViews.settingButton("workbench.settings-sync.retry-sync", () => ctx.page.act(() => ctx.request("/run", {}, "POST")))
    : ctx.dialogViews.settingButton("workbench.settings-sync.compare-versions", () => ctx.compare(collection, item)));
  return row;
}

function renderCollectionFields(ctx: SyncCtx, data: Available, draft: Map<string, boolean> | null, rebuild: boolean) {
  const readText = globalThis.t.text;
  const selected = new Set(data.policy.selections.map(namespace));
  if (rebuild) ctx.fields.replaceChildren();
  const groups: [string, (item: Collection) => boolean][] = [
    [readText("workbench.settings-sync.group-platform"), (item) => item.group === "platform"],
    [readText("workbench.settings-sync.group-plugins"), (item) => item.group !== "platform"],
  ];
  for (const [groupLabel, match] of groups) {
    const items = data.collections.map((item, index) => [index, item] as const).filter(([, item]) => !item.follows && match(item));
    if (!items.length) continue;
    if (rebuild) ctx.fields.append(node("h3", "mw-settings-subhead", groupLabel));
    for (const [index, item] of items) {
      if (rebuild) {
        const row = node("div");
        row.innerHTML = renderSettingRow({
          name: item.title, label: true,
          control: '<span data-sync-count></span>' + renderSwitch({ attrs: { "data-collection": String(index), "aria-label": item.title } }),
        });
        ctx.fields.append(row);
        ctx.collectionInputs[index] = row.querySelector<HTMLInputElement>("[data-collection]")!;
        ctx.collectionCounts[index] = row.querySelector<HTMLElement>("[data-sync-count]")!;
      }
      const ns = namespace(item.selection);
      const checked = draft?.get(ns) ?? selected.has(ns);
      if (ctx.collectionInputs[index].checked !== checked) ctx.collectionInputs[index].checked = checked;
      const counted = [item, ...data.collections.filter((row) => row.follows && namespace(row.follows) === ns)];
      const total = (key: "pending" | "waitingCount" | "decisionCount") => counted.reduce((sum, row) => sum + row[key], 0);
      const pending = total("pending"), decisions = total("decisionCount"), waiting = total("waitingCount");
      const countText = [
        pending && countWords("workbench.settings-sync.pending-upload", pending),
        decisions && countWords("workbench.settings-sync.conflict", decisions),
        waiting && countWords("workbench.settings-sync.waiting-linked-assets", waiting),
      ].filter(Boolean).join(" · ");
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
  let body: HTMLElement | undefined, partition = "", pageRead = 0;
  const live = (token: number, generation: number) =>
    ctx.root.isConnected && ctx.conflictGroups.get(ns) === group && token === pageRead &&
    ctx.readGeneration === generation && ctx.state?.policy?.spaceId === space;
  const queryPage = (cursor?: Cursor | null) => {
    const query = new URLSearchParams({ namespace: ns });
    if (partition) query.set("partition", partition);
    if (cursor) { query.set("after", cursor.key); query.set("waiting", String(cursor.waiting)); query.set("snapshot", cursor.snapshot); }
    return ctx.request<ConflictPage | Unavailable>("/conflicts?" + query);
  };
  const pageNodes = (page: ConflictPage): HTMLElement[] => {
    const nodes: HTMLElement[] = page.conflicts.map((item) => buildConflictRow(ctx, collection, item));
    if (!page.nextConflict) return nodes;
    const more = ctx.dialogViews.settingButton("workbench.settings-sync.load-more", async () => {
      if (more.disabled || ctx.busy) return;
      more.disabled = true;
      const token = ++pageRead, generation = ctx.readGeneration;
      try {
        const next = await queryPage(page.nextConflict);
        if (!live(token, generation) || !more.isConnected) return;
        if (next.available === false) return ctx.render(next);
        if (next.restarted && !body) {
          const fresh = await ctx.request("");
          if (live(token, generation)) ctx.render(fresh);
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
      } finally { more.disabled = ctx.busy; }
    });
    nodes.push(more);
    return nodes;
  };
  if (partitions.length > 1 && (collection.conflicts.length || collection.nextConflict)) {
    const label = node("label", "mw-check-row", collection.title + " · " + readText("workbench.sessions.filter-projects"));
    const picker = node("span");
    picker.innerHTML = renderSelect();
    const filter = picker.querySelector("select")!;
    for (const option of [{ id: "", title: readText("workbench.authorization.all-projects") }, ...partitions]) {
      const entry = node("option", "", option.title);
      entry.value = option.id;
      filter.append(entry);
    }
    const partitionBody = (body = node("div", ""));
    label.append(filter);
    rows.push(label, body);
    body.append(...pageNodes(collection));
    filter.addEventListener("change", async () => {
      const token = ++pageRead, generation = ++ctx.readGeneration;
      partition = filter.value;
      partitionBody.hidden = true;
      try {
        const page = await queryPage();
        if (!live(token, generation)) return;
        if (page.available === false) return ctx.render(page);
        const items = pageNodes(page);
        partitionBody.replaceChildren(...(items.length ? items : [node("p", "settings-muted", readText("workbench.agent-question-card.no-matches"))]));
        group.displayedPartition = partition;
      } catch (failure) {
        if (live(token, generation)) {
          partition = filter.value = group.displayedPartition || "";
          ctx.error.hidden = false;
          molisWorkRequest.show(ctx.error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
        }
      } finally {
        if (pageRead === token) {
          partitionBody.hidden = false;
          if (!live(token, generation)) partition = filter.value = group.displayedPartition || "";
        }
      }
    });
  } else rows.push(...pageNodes(collection));
  for (const item of collection.failures || []) {
    const row = node("div");
    row.innerHTML = renderSettingRow({ name: readText("workbench.settings-sync.items-needing-attention"),
      hint: item.reason, control: '<span data-conflict-action></span>' });
    row.append(node("code", "", item.key));
    row.querySelector("[data-conflict-action]")!.append(ctx.dialogViews.settingButton("workbench.settings-sync.retry-item", () =>
      ctx.page.act(() => ctx.request("/retry-item", { namespace: ns, key: item.key, direction: item.direction }, "POST")),
    ));
    rows.push(row);
  }
}

function renderRetainedHistory(ctx: SyncCtx, data: Available) {
  const readText = globalThis.t.text;
  const history = ctx.root.querySelector<HTMLElement>("[data-sync-versions]")!;
  history.replaceChildren();
  for (const collection of data.collections) {
    const entry = node("div");
    entry.innerHTML = renderSettingRow({ name: collection.title, control: '<span data-version-actions></span>' });
    entry.querySelector("[data-version-actions]")!.append(
      ctx.dialogViews.settingButton("workbench.settings-sync.cloud-history", () => ctx.cloudHistory(collection)),
      ctx.dialogViews.settingButton("workbench.settings-sync.local-history", async () => {
        try {
          const response = await ctx.request<{ items: SyncRecoveryRecord[] }>(
            "/recoveries?namespace=" + encodeURIComponent(namespace(collection.selection)),
          );
          const body = node("div", "");
          if (!response.items.length) body.append(node("p", "settings-muted", readText("workbench.settings-sync.no-retained-versions")));
          for (const item of response.items) {
            body.append(node("p", "", item.key), ctx.dialogViews.button("workbench.settings-sync.view-restore", () => ctx.compare(collection, item, true)));
          }
          ctx.dialogViews.sheet("workbench.settings-sync.local-history", body, []);
        } catch (failure) {
          ctx.error.hidden = false;
          molisWorkRequest.show(ctx.error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
        }
      }),
    );
    history.append(entry);
  }
}

function renderSyncLists(ctx: SyncCtx, data: Available, draft: Map<string, boolean> | null) {
  const shape = JSON.stringify([data.policy.spaceId, document.documentElement?.lang, data.collections.map((c) => [namespace(c.selection), c.title, c.group])]);
  const rebuild = ctx.structure !== shape;
  ctx.structure = shape;
  const conflicts = ctx.root.querySelector<HTMLElement>("[data-sync-conflicts]")!;
  if (rebuild) {
    ctx.collectionInputs.length = 0;
    ctx.collectionCounts.length = 0;
    ctx.conflictGroups.clear();
    conflicts.replaceChildren();
  }
  const selected = renderCollectionFields(ctx, data, draft, rebuild);
  let previous: HTMLElement | undefined;
  for (const collection of data.collections) {
    const ns = namespace(collection.selection);
    const signature = JSON.stringify([collection.conflicts, collection.nextConflict, collection.partitions, collection.failures, selected.has(ns), data.policy.revision]);
    const old = ctx.conflictGroups.get(ns);
    if (old?.signature === signature) { previous = old.nodes.at(-1) || previous; continue; }
    for (const element of old?.nodes || []) element.remove();
    const group: ConflictGroup = { signature, nodes: [] };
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
  ctx.dirty = draft !== null;
  ctx.root.querySelector<HTMLElement>("[data-sync-draft]")!.hidden = !ctx.dirty;
  ctx.root.querySelector<HTMLElement>("[data-sync-actions]")!.hidden = !data.available;
  ctx.root.querySelector<HTMLElement>("[data-sync-copy-row]")!.hidden = data.copyAvailable !== true;
  const identity = ctx.root.querySelector<HTMLElement>("[data-sync-identity]")!;
  identity.textContent = data.available
    ? readText("workbench.settings-sync.space-space-device-device", {
        space: [document.querySelector<HTMLElement>("[data-personal-name]")?.textContent?.trim(), data.policy.spaceId].filter(Boolean).join(" · "),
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
    ctx.conflictGroups.clear();
    ctx.fields.replaceChildren();
    ctx.error.hidden = true;
    ctx.status.dataset.syncComplete = "false";
    ctx.status.dataset.attention = "false";
    ctx.status.textContent = data.reason;
    if (data.localAction || data.expired) {
      const switchSpace = data.localAction === "switch-space";
      ctx.account.innerHTML = renderButton({
        label: data.expired ? readText("workbench.account.sign-in-again") : switchSpace
          ? readText("workbench.spaces.switch") : readText("workbench.account.sign-in-register"),
        variant: "secondary",
        attrs: data.expired || switchSpace ? { "data-personal-action": data.expired ? "login" : "spaces" } : { "data-unified-account-link": true },
      });
    } else {
      // A service outage can follow a write. Retry only the status read.
      ctx.retryAction = () => void ctx.load();
      ctx.retry.hidden = false;
    }
    ctx.root.querySelector<HTMLElement>("[data-sync-conflicts]")!.replaceChildren();
    ctx.root.querySelector<HTMLElement>("[data-sync-versions]")!.replaceChildren();
    ctx.root.querySelector<HTMLDetailsElement>("[data-sync-history]")!.open = false;
    return;
  }
  const quota = ctx.root.querySelector<HTMLElement>("[data-sync-quota]")!;
  quota.textContent = data.quota
    ? readText("workbench.settings-sync.cloud-storage", { used: syncMegabytes(data.quota.usedBytes, 2), limit: syncMegabytes(data.quota.limitBytes, 0) })
    : readText("workbench.settings-sync.quota-details");
  const fraction = data.quota && data.quota.limitBytes > 0 ? Math.min(1, data.quota.usedBytes / data.quota.limitBytes) : null;
  if (fraction === null) quota.style.removeProperty("--sync-used");
  else quota.style.setProperty("--sync-used", fraction * 100 + "%");
  ctx.root.querySelector<HTMLInputElement>("[data-sync-automatic]")!.checked = data.device.automatic === true;
  const progress = data.progress, tx = data.transfer;
  ctx.status.dataset.syncComplete = String(progress.complete);
  ctx.status.dataset.attention = String(Boolean(data.error || progress.conflicts || progress.waiting || progress.failures || progress.unavailable));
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

function bindSyncStream(ctx: SyncCtx) {
  const refreshIfIdle = () => {
    if (!ctx.root.isConnected) return stopStream();
    if (!document.hidden && ctx.root.getClientRects().length && !ctx.busy && !ctx.dirty && (ctx.retry.hidden || ctx.error.hidden) && !ctx.root.contains(document.activeElement))
      void ctx.load();
  };
  let lost = false;
  const stream = globalThis.molisWorkSubscribeShellEvents?.({
    frame(frame) { if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "sync")) refreshIfIdle(); },
    status(state) { if (state === "lost") lost = true; else if (state === "open" && lost) { lost = false; refreshIfIdle(); } },
  });
  const onVisible = () => { if (!ctx.root.isConnected) return stopStream(); if (!document.hidden) refreshIfIdle(); };
  const stopStream = () => { stream?.close(); document.removeEventListener?.("visibilitychange", onVisible); };
  document.addEventListener("visibilitychange", onVisible);
  globalThis.addEventListener?.("pagehide", stopStream, { once: true });
}

export function mount(root: HTMLElement) {
  const refresh = mounted.get(root);
  if (refresh) { void refresh(); return; }
  const readText = globalThis.t.text;
  const form = root.querySelector<HTMLFormElement>("[data-sync-form]")!,
    fields = root.querySelector<HTMLElement>("[data-sync-fields]")!;
  const status = root.querySelector<HTMLElement>("[data-sync-status]")!,
    account = root.querySelector<HTMLElement>("[data-sync-account]")!,
    error = root.querySelector<HTMLElement>("[data-sync-error]")!,
    retry = root.querySelector<HTMLElement>("[data-sync-retry]")!;
  const showUnavailable = () => {
    account.replaceChildren();
    status.dataset.syncComplete = "false";
    status.dataset.attention = "false";
    status.textContent = readText("workbench.settings-sync.sync-temporarily-unavailable");
    status.classList.remove("mw-loading");
  };
  const request: Request = (path, body, method, base = "/api/sync") =>
    molisWorkRequest(base + path, {
      method: method || "GET",
      headers: ctx.state?.policy?.spaceId ? { "x-molis-sync-space": ctx.state.policy.spaceId } : {},
      ...(body === undefined ? {} : { body }),
      fallback: readText("workbench.settings-sync.sync-temporarily-unavailable"),
    });
  const space = () => ctx.state?.policy?.spaceId;
  const act: SyncPage["act"] = async (work, deviceOnly = false, propagate = false, onRetry = () => (ctx.dirty ? form.requestSubmit() : ctx.load())) => {
    if (ctx.busy) { if (propagate) throw new Error(readText("workbench.settings-sync.syncing")); return; }
    ctx.busy = true; ctx.retryAction = onRetry; ctx.readGeneration++;
    error.hidden = true; retry.hidden = true;
    const disabled: Array<HTMLInputElement | HTMLButtonElement> = [];
    root.querySelectorAll<HTMLInputElement | HTMLButtonElement>("button,input").forEach((el) => { if (!el.disabled) { el.disabled = true; disabled.push(el); } });
    try {
      const data = await work();
      if (!root.isConnected) return;
      if (deviceOnly && ctx.state?.available && data.available) {
        ctx.state.device = data.device;
        root.querySelector<HTMLInputElement>("[data-sync-automatic]")!.checked = data.device.automatic === true;
      } else ctx.render(data);
    } catch (failure) {
      if (root.isConnected) {
        molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
        error.hidden = false; retry.hidden = Boolean(stepOf(failure));
        showUnavailable();
      }
      if (propagate) throw failure;
    } finally { ctx.busy = false; for (const el of disabled) if (el.isConnected) el.disabled = false; }
  };
  const page: SyncPage = { root, error, space, request, act };
  const dialogViews = dialogs(root, error, space);
  const { cloudHistory, historyKey } = historyViews(page, dialogViews);
  const ctx: SyncCtx = {
    root, form, fields, status, account, error, retry, state: null, busy: false, dirty: false, listSnapshot: null,
    readGeneration: 0, loading: false, structure: null, collectionInputs: [], collectionCounts: [], conflictGroups: new Map(),
    request, page, dialogViews, cloudHistory, compare: compareVersions(page, dialogViews), resetQuota: () => {},
    render: (data) => renderSyncState(ctx, data),
    async load() {
      if (ctx.loading || ctx.busy || ctx.dirty) return;
      ctx.loading = true;
      const generation = ctx.readGeneration;
      try {
        const data = await request("");
        if (!root.isConnected || generation !== ctx.readGeneration) return;
        ctx.render(data);
      } catch (failure) {
        if (!root.isConnected || generation !== ctx.readGeneration) return;
        ctx.retryAction = () => void ctx.load();
        molisWorkRequest.show(error, failure, readText("workbench.settings-sync.sync-temporarily-unavailable"), { retry: () => void ctx.load() });
        error.hidden = false; retry.hidden = Boolean(stepOf(failure));
        showUnavailable();
      } finally { ctx.loading = false; }
    },
  };
  bindProjects(page, dialogViews);
  ctx.resetQuota = bindStorage(page, dialogViews, historyKey, syncMegabytes, () => ctx.load());
  mounted.set(root, () => ctx.load());
  fields.addEventListener("change", () => {
    const current = ctx.state;
    if (!current?.available) return;
    const selected = new Set(current.policy.selections.map(namespace));
    ctx.dirty = ctx.collectionInputs.some((input, index) => input.checked !== selected.has(namespace(current.collections[index].selection)));
    root.querySelector<HTMLElement>("[data-sync-draft]")!.hidden = !ctx.dirty;
    ctx.readGeneration++;
  });
  root.querySelector<HTMLInputElement>("[data-sync-automatic]")!.addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement, automatic = input.checked, previous = (ctx.state as Available).device.automatic === true;
    void act(async () => { try { return await request("/device", { automatic }, "PUT"); } catch (err) { input.checked = previous; throw err; } }, true);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!ctx.state?.available) return;
    const current = ctx.state;
    const selections = [...current.unavailable, ...[...fields.querySelectorAll<HTMLInputElement>("input:checked")].map((input) => current.collections[Number(input.dataset.collection)].selection)];
    void act(async () => {
      const saved = await request("/policy", { ...current.policy, selections }, "PUT");
      ctx.dirty = false;
      ctx.listSnapshot = null;
      return saved;
    }, false, false, () => form.requestSubmit());
  });
  const runNow = () => {
    if (ctx.dirty) { error.textContent = readText("workbench.settings-sync.save-before-syncing"); error.hidden = false; return; }
    if (!ctx.busy) { status.dataset.syncComplete = "false"; status.dataset.attention = "false"; status.textContent = readText("workbench.settings-sync.syncing"); }
    void act(() => request("/run", {}, "POST"), false, false, runNow);
  };
  root.querySelector<HTMLElement>("[data-sync-run]")!.addEventListener("click", runNow);
  const reload = (): Promise<void> => act(() => request(""), false, false, reload);
  root.querySelector<HTMLElement>("[data-sync-reload]")!.addEventListener("click", reload);
  retry.addEventListener("click", () => ctx.retryAction?.());
  void ctx.load();
  bindSyncStream(ctx);
}
