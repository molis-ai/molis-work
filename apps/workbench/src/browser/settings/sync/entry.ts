import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { SyncRecoveryRecord } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type {
  Available,
  State,
  SyncPage,
  Conflict,
  ConflictPage,
  Cursor,
  Collection,
  Request,
  Unavailable,
} from "./types.js";
import { dialogs, node, namespace, countWords } from "./dialogs.js";
import { historyViews } from "./history.js";
import { bindProjects } from "./projects.js";
import { compareVersions } from "./compare.js";
import { bindStorage } from "./storage.js";

interface ConflictGroup {
  signature: string;
  nodes: HTMLElement[];
  displayedPartition?: string;
}
const mounted = new WeakMap<HTMLElement, () => Promise<void>>();
export function mount(root: HTMLElement) {
  const refresh = mounted.get(root);
  if (refresh) {
    void refresh();
    return;
  }
  const readText = globalThis.t.text;
  const form = root.querySelector<HTMLFormElement>("[data-sync-form]")!,
    fields = root.querySelector<HTMLElement>("[data-sync-fields]")!;
  const status = root.querySelector<HTMLElement>("[data-sync-status]")!,
    error = root.querySelector<HTMLElement>("[data-sync-error]")!,
    retry = root.querySelector<HTMLElement>("[data-sync-retry]")!;
  let state: State | null = null,
    busy = false,
    dirty = false,
    listSnapshot: string | null = null,
    readGeneration = 0,
    loading = false,
    retryAction: (() => void) | undefined;
  const megabytes = (bytes: number, places: number) =>
    globalThis.numberArg(Number((bytes / 1e6).toFixed(places)), "decimal");
  const request: Request = (path, body, method, base = "/api/sync") =>
    molisWorkRequest(base + path, {
      method: method || "GET",
      headers: state?.policy?.spaceId ? { "x-molis-sync-space": state.policy.spaceId } : {},
      ...(body === undefined ? {} : { body }),
      fallback: readText("workbench.settings-sync.sync-temporarily-unavailable"),
    });

  const space = () => state?.policy?.spaceId;
  const page: SyncPage = { root, error, space, request, act: (...args) => act(...args) };
  const dialogViews = dialogs(root, error, space);
  const { button, sheet } = dialogViews;
  const { cloudHistory, historyKey } = historyViews(page, dialogViews);
  const compare = compareVersions(page, dialogViews);
  bindProjects(page, dialogViews);
  let structure: string | null = null;
  const collectionInputs: HTMLInputElement[] = [],
    collectionCounts: HTMLElement[] = [],
    conflictGroups = new Map<string, ConflictGroup>();
  const renderLists = (data: Available, draft: Map<string, boolean> | null) => {
    const shape = JSON.stringify([
      data.policy.spaceId,
      document.documentElement?.lang,
      data.collections.map((c) => [namespace(c.selection), c.title, c.group]),
    ]);
    const rebuild = structure !== shape;
    structure = shape;
    const conflicts = root.querySelector<HTMLElement>("[data-sync-conflicts]")!;
    if (rebuild) {
      collectionInputs.length = 0;
      collectionCounts.length = 0;
      conflictGroups.clear();
      conflicts.replaceChildren();
    }
    const selected = new Set(data.policy.selections.map(namespace));
    if (rebuild) fields.replaceChildren(node("legend", "", readText("workbench.settings-sync.content-sync")));
    const groups: [string, (item: Collection) => boolean][] = [
      [readText("workbench.settings-sync.group-platform"), (item) => item.group === "platform"],
      [readText("workbench.settings-sync.group-plugins"), (item) => item.group !== "platform"],
    ];
    for (const [groupLabel, match] of groups) {
      // A collection that follows another choice (a plugin's fixed versions follow 成果及固定版本) is counted there and chosen there.
      const items = data.collections
        .map((item, index) => [index, item] as const)
        .filter(([, item]) => !item.follows && match(item));
      if (!items.length) continue;
      if (rebuild) fields.append(node("p", "settings-muted", groupLabel));
      for (const [index, item] of items) {
        if (rebuild) {
          const row = node("div", "sync-row"),
            label = node("label", "mw-check-row");
          const input = node("input", "mw-check");
          input.type = "checkbox";
          input.dataset.slot = "checkbox";
          input.dataset.collection = String(index);
          const count = node("span", "settings-muted");
          label.append(input, node("span", "", item.title));
          row.append(label, count);
          fields.append(row);
          collectionInputs[index] = input;
          collectionCounts[index] = count;
        }
        const ns = namespace(item.selection);
        const checked = draft?.get(ns) ?? selected.has(ns);
        if (collectionInputs[index].checked !== checked) collectionInputs[index].checked = checked;
        const counted = [item, ...data.collections.filter((row) => row.follows && namespace(row.follows) === ns)],
          total = (key: "pending" | "waitingCount" | "decisionCount") =>
            counted.reduce((sum, row) => sum + row[key], 0);
        const waiting = total("waitingCount");
        const countText =
          countWords("workbench.settings-sync.pending-upload", total("pending")) +
          " · " +
          countWords("workbench.settings-sync.conflict", total("decisionCount")) +
          (waiting ? " · " + countWords("workbench.settings-sync.waiting-linked-assets", waiting) : "");
        if (collectionCounts[index].textContent !== countText) collectionCounts[index].textContent = countText;
      }
    }
    const conflictRow = (collection: Collection, item: Conflict) => {
      const row = node("section", "settings-section");
      row.append(
        node(
          "h2",
          "",
          collection.title +
            " · " +
            (item.title || readText("workbench.settings-sync.object-id", { id: String(item.key).slice(-24) })),
        ),
        node("p", "", item.reason),
      );
      const details = node("details", "settings-data-disclosure");
      details.append(
        node("summary", "", readText("workbench.settings-sync.asset-identity")),
        node("code", "", item.key),
      );
      row.append(details);
      if (item.waiting) {
        const b = node("button", "mw-btn mw-btn--secondary", readText("workbench.settings-sync.retry-sync"));
        b.type = "button";
        b.addEventListener("click", () => act(() => request("/run", {}, "POST")));
        row.append(b);
        return row;
      }
      row.append(button("workbench.settings-sync.compare-versions", () => compare(collection, item)));
      return row;
    };
    let previous: HTMLElement | undefined;
    for (const collection of data.collections) {
      const ns = namespace(collection.selection);
      const signature = JSON.stringify([
        collection.conflicts,
        collection.nextConflict,
        collection.partitions,
        collection.failures,
        selected.has(ns),
        data.policy.revision,
      ]);
      const old = conflictGroups.get(ns);
      if (old?.signature === signature) {
        previous = old.nodes.at(-1) || previous;
        continue;
      }
      for (const element of old?.nodes || []) element.remove();
      const group: ConflictGroup = { signature, nodes: [] };
      conflictGroups.set(ns, group);
      const rows = group.nodes;
      const partitions = collection.partitions || [],
        space = data.policy.spaceId;
      let body: HTMLElement | undefined,
        partition = "",
        pageRead = 0;
      const live = (token: number, generation: number) =>
        root.isConnected &&
        conflictGroups.get(ns) === group &&
        token === pageRead &&
        readGeneration === generation &&
        state?.policy?.spaceId === space;
      const queryPage = (cursor?: Cursor | null) => {
        const query = new URLSearchParams({ namespace: ns });
        if (partition) query.set("partition", partition);
        if (cursor) {
          query.set("after", cursor.key);
          query.set("waiting", String(cursor.waiting));
          query.set("snapshot", cursor.snapshot);
        }
        return request<ConflictPage | Unavailable>("/conflicts?" + query);
      };
      const pageNodes = (page: ConflictPage): HTMLElement[] => {
        const nodes = page.conflicts.map((item) => conflictRow(collection, item));
        if (!page.nextConflict) return nodes;
        const more = button("workbench.settings-sync.load-more", async () => {
          if (more.disabled || busy) return;
          more.disabled = true;
          const token = ++pageRead,
            generation = readGeneration;
          try {
            const next = await queryPage(page.nextConflict);
            if (!live(token, generation) || !more.isConnected) return;
            if (next.available === false) {
              render(next);
              return;
            }
            if (next.restarted && !body) {
              const fresh = await request("");
              if (live(token, generation)) render(fresh);
              return;
            }
            const extra = pageNodes(next);
            if (next.restarted) body!.replaceChildren(...extra);
            else {
              more.before(...extra);
              if (!body) rows.splice(rows.indexOf(more), 1, ...extra);
              more.remove();
            }
          } catch (failure) {
            if (live(token, generation)) {
              error.hidden = false;
              molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
            }
          } finally {
            more.disabled = busy;
          }
        });
        nodes.push(more);
        return nodes;
      };
      if (partitions.length > 1) {
        const label = node(
          "label",
          "mw-check-row",
          collection.title + " · " + readText("workbench.sessions.filter-projects"),
        );
        const filter = node("select", "");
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
          const token = ++pageRead,
            generation = ++readGeneration;
          partition = filter.value;
          partitionBody.hidden = true;
          try {
            const page = await queryPage();
            if (!live(token, generation)) return;
            if (page.available === false) {
              render(page);
              return;
            }
            const items = pageNodes(page);
            partitionBody.replaceChildren(
              ...(items.length
                ? items
                : [node("p", "settings-muted", readText("workbench.agent-question-card.no-matches"))]),
            );
            group.displayedPartition = partition;
          } catch (failure) {
            if (live(token, generation)) {
              partition = filter.value = group.displayedPartition || "";
              error.hidden = false;
              molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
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
        const row = node("section", "settings-section");
        row.append(
          node("h2", "", readText("workbench.settings-sync.items-needing-attention")),
          node("p", "", item.reason),
          node("code", "", item.key),
          button("workbench.settings-sync.retry-item", () =>
            act(() => request("/retry-item", { namespace: ns, key: item.key, direction: item.direction }, "POST")),
          ),
        );
        rows.push(row);
      }
      if (rows.length) {
        if (rebuild || !conflicts.firstChild) conflicts.append(...rows);
        else if (previous) previous.after(...rows);
        else conflicts.firstChild.before(...rows);
        previous = rows.at(-1);
      }
    }
    if (!rebuild) return;
    const history = root.querySelector<HTMLElement>("[data-sync-history]")!;
    history.replaceChildren();
    const retained = node("details", "settings-data-disclosure");
    retained.append(node("summary", "", readText("workbench.settings-sync.retained-versions")));
    history.append(retained);
    for (const collection of data.collections) {
      const entry = node("div", "sync-row");
      entry.append(
        node("span", "", collection.title),
        button("workbench.settings-sync.cloud-history", () => cloudHistory(collection)),
        button("workbench.settings-sync.local-history", async () => {
          try {
            const response = await request<{ items: SyncRecoveryRecord[] }>(
              "/recoveries?namespace=" + encodeURIComponent(namespace(collection.selection)),
            );
            const body = node("div", "");
            if (!response.items.length)
              body.append(node("p", "settings-muted", readText("workbench.settings-sync.no-retained-versions")));
            for (const item of response.items)
              body.append(
                node("p", "", item.key),
                button("workbench.settings-sync.view-restore", () => compare(collection, item, true)),
              );
            sheet("workbench.settings-sync.local-history", body, []);
          } catch (failure) {
            error.hidden = false;
            molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
          }
        }),
      );
      retained.append(entry);
    }
  };
  function render(data: State) {
    const previous = state;
    const draft =
      dirty && state?.policy?.spaceId === data.policy?.spaceId && state?.policy?.revision === data.policy?.revision
        ? new Map(
            [...fields.querySelectorAll<HTMLInputElement>("[data-collection]")].map((input) => [
              namespace((previous as Available).collections[Number(input.dataset.collection)].selection),
              input.checked,
            ]),
          )
        : null;
    if (state?.policy?.spaceId && data.policy?.spaceId !== state.policy.spaceId) {
      document.querySelectorAll<HTMLDialogElement>("[data-sync-dialog]").forEach((dialog) => dialog.close());
      resetQuota();
    }
    const identity = root.querySelector<HTMLElement>("[data-sync-identity]")!;
    identity.style.overflowWrap = "anywhere";
    identity.textContent = data.available
      ? readText("workbench.settings-sync.space-space-device-device", {
          space: [
            document.querySelector<HTMLElement>("[data-personal-name]")!?.textContent?.trim(),
            data.policy.spaceId,
          ]
            .filter(Boolean)
            .join(" · "),
          device: data.device_label || readText("workbench.settings-sections.this-device"),
        })
      : "";
    root.querySelector<HTMLElement>("[data-sync-copy-local]")!.hidden = data.copyAvailable !== true;
    state = data;
    form.hidden = !data.available;
    status.classList.remove("mw-loading");
    root.querySelector<HTMLElement>("[data-sync-tools]")!.hidden = !data.available;
    root.querySelector<HTMLElement>("[data-sync-projects]")!.hidden = !data.available;
    if (!data.available) {
      listSnapshot = null;
      structure = null;
      conflictGroups.clear();
      fields.replaceChildren();
      status.textContent = data.reason;
      root.querySelector<HTMLElement>("[data-sync-conflicts]")!.replaceChildren();
      root.querySelector<HTMLElement>("[data-sync-history]")!.replaceChildren();
      return;
    }
    root.querySelector<HTMLElement>("[data-sync-quota]")!.textContent = data.quota
      ? readText("workbench.settings-sync.cloud-storage", {
          used: megabytes(data.quota.usedBytes, 2),
          limit: megabytes(data.quota.limitBytes, 0),
        })
      : "";
    root.querySelector<HTMLInputElement>("[data-sync-automatic]")!.checked = data.device.automatic === true;
    const progress = data.progress,
      tx = data.transfer;
    status.dataset.syncComplete = String(progress.complete);
    status.textContent = data.running
      ? tx && tx.total > 0
        ? readText("workbench.settings-sync.syncing-progress", {
            done: megabytes(tx.done, 1),
            total: megabytes(tx.total, 1),
          })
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
    if (counts.length) status.textContent += " · " + counts.join(" · ");
    if (data.lastSuccess)
      status.textContent +=
        " · " +
        readText("workbench.settings-sync.last-completed", {
          time: { kind: "date", at: data.lastSuccess, style: "datetime-with-seconds" },
        });
    const snapshot = JSON.stringify([document.documentElement?.lang, data.policy, data.collections]);
    if (snapshot !== listSnapshot || draft) {
      renderLists(data, draft);
      listSnapshot = snapshot;
    }
    error.hidden = !data.error;
    error.textContent = data.error ? data.error : "";
  }
  const act: SyncPage["act"] = async (
    work,
    deviceOnly = false,
    propagate = false,
    onRetry = () => (dirty ? form.requestSubmit() : load()),
  ) => {
    if (busy) {
      if (propagate) throw new Error(readText("workbench.settings-sync.syncing"));
      return;
    }
    busy = true;
    retryAction = onRetry;
    readGeneration++;
    error.hidden = true;
    retry.hidden = true;
    const disabled: Array<HTMLInputElement | HTMLButtonElement> = [];
    root.querySelectorAll<HTMLInputElement | HTMLButtonElement>("button,input").forEach((el) => {
      if (!el.disabled) {
        el.disabled = true;
        disabled.push(el);
      }
    });
    try {
      const data = await work();
      if (!root.isConnected) return;
      if (deviceOnly && state?.available && data.available) {
        state.device = data.device;
        root.querySelector<HTMLInputElement>("[data-sync-automatic]")!.checked = data.device.automatic === true;
      } else {
        if (dirty) listSnapshot = null;
        dirty = false;
        render(data);
      }
    } catch (failure) {
      if (root.isConnected) {
        molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
        error.hidden = false;
        retry.hidden = Boolean(stepOf(failure));
        status.dataset.syncComplete = "false";
        status.textContent = readText("workbench.settings-sync.sync-temporarily-unavailable");
        status.classList.remove("mw-loading");
      }
      if (propagate) throw failure;
    } finally {
      busy = false;
      for (const el of disabled) {
        if (el.isConnected) el.disabled = false;
      }
    }
  };
  const load = async () => {
    if (loading || busy || dirty) return;
    loading = true;
    const generation = readGeneration;
    try {
      const data = await request("");
      if (!root.isConnected || generation !== readGeneration) return;
      render(data);
      retry.hidden = true;
    } catch (failure) {
      if (!root.isConnected || generation !== readGeneration) return;
      retryAction = load;
      molisWorkRequest.show(error, failure, readText("workbench.settings-sync.sync-temporarily-unavailable"), { retry: () => void load() });
      error.hidden = false;
      retry.hidden = Boolean(stepOf(failure));
      status.dataset.syncComplete = "false";
      status.textContent = readText("workbench.settings-sync.sync-temporarily-unavailable");
      status.classList.remove("mw-loading");
    } finally {
      loading = false;
    }
  };
  mounted.set(root, load);
  form.addEventListener("change", (event) => {
    if ((event.target as Element).matches("[data-sync-automatic]")) return;
    dirty = true;
    readGeneration++;
  });
  root.querySelector<HTMLInputElement>("[data-sync-automatic]")!.addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement,
      automatic = input.checked,
      previous = (state as Available).device.automatic === true;
    void act(async () => {
      try {
        return await request("/device", { automatic }, "PUT");
      } catch (error) {
        input.checked = previous;
        throw error;
      }
    }, true);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!state?.available) return;
    const current = state;
    const selections = [
      ...current.unavailable,
      ...[...fields.querySelectorAll<HTMLInputElement>("input:checked")].map(
        (input) => current.collections[Number(input.dataset.collection)].selection,
      ),
    ];
    void act(
      () => request("/policy", { ...current.policy, selections }, "PUT"),
      false,
      false,
      () => form.requestSubmit(),
    );
  });
  const runNow = () => {
    if (dirty) {
      error.textContent = readText("workbench.settings-sync.save-before-syncing");
      error.hidden = false;
      return;
    }
    if (!busy) {
      status.dataset.syncComplete = "false";
      status.textContent = readText("workbench.settings-sync.syncing");
    }
    void act(() => request("/run", {}, "POST"), false, false, runNow);
  };
  root.querySelector<HTMLElement>("[data-sync-run]")!.addEventListener("click", runNow);
  const reload = (): Promise<void> => act(() => request(""), false, false, reload);
  root.querySelector<HTMLElement>("[data-sync-reload]")!.addEventListener("click", reload);
  const resetQuota = bindStorage(page, dialogViews, historyKey, megabytes, load);
  retry.addEventListener("click", () => retryAction?.());
  void load();
  const refreshIfIdle = () => {
    if (!root.isConnected) {
      stopStream();
      return;
    }
    if (
      !document.hidden &&
      root.getClientRects().length &&
      !busy &&
      !dirty &&
      retry.hidden &&
      !root.contains(document.activeElement)
    )
      void load();
  };
  let lost = false;
  const stream = globalThis.molisWorkSubscribeShellEvents?.({
    frame(frame) {
      if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "sync")) refreshIfIdle();
    },
    status(state) {
      if (state === "lost") lost = true;
      else if (state === "open" && lost) {
        lost = false;
        refreshIfIdle();
      }
    },
  });
  const onVisible = () => {
    if (!root.isConnected) {
      stopStream();
      return;
    }
    if (!document.hidden) refreshIfIdle();
  };
  const stopStream = () => {
    stream?.close();
    document.removeEventListener?.("visibilitychange", onVisible);
  };
  document.addEventListener("visibilitychange", onVisible);
  globalThis.addEventListener?.("pagehide", stopStream, { once: true });
}
