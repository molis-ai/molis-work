import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type {
  SpaceSyncPolicy,
  SpaceSyncProgress,
  SyncDevicePreference,
  SyncQuotaStatus,
  SyncSelectionIdentity,
} from "@molis-ai/molis-work-contracts/modules/sync-replication";
import type { SyncConflictPosition, SyncConflictInspection, SyncRecoveryInspection } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { element as node } from "../elements.js";

declare global {
  var molisWorkSubscribeShellEvents: typeof import("../../shell-event-stream.js").subscribeShellEvents | undefined;
  var numberArg: typeof import("@molis-ai/molis-work-plugin-sdk/ui").numberArg;
  var molisBusy: NonNullable<Window["molisBusy"]>;
}
export { node };
export interface Indicator {
  spaceId?: string;
  available: boolean;
  expired?: boolean;
  running?: boolean;
  transfer?: { done: number; total: number };
  progress: SpaceSyncProgress;
  lastSuccess?: string;
  error?: string;
}
export interface Conflict {
  key: string;
  title?: string;
  reason: string;
  waiting?: boolean;
}
export type Cursor = SyncConflictPosition & { snapshot: string };
export interface ConflictPage {
  available?: true;
  conflicts: Conflict[];
  nextConflict: Cursor | null;
  restarted?: boolean;
}
export interface Collection extends ConflictPage {
  selection: SyncSelectionIdentity;
  title: string;
  group: string;
  follows?: SyncSelectionIdentity;
  pending: number;
  decisionCount: number;
  waitingCount: number;
  partitions?: { id: string; title: string }[];
  failures?: { key: string; direction: string; reason: string }[];
}
export interface Available extends Indicator {
  available: true;
  device: SyncDevicePreference;
  space_kind: "personal" | "team";
  device_label?: string;
  copyAvailable?: boolean;
  policy: SpaceSyncPolicy;
  quota?: SyncQuotaStatus;
  unavailable: SyncSelectionIdentity[];
  collections: Collection[];
}
export interface Unavailable {
  available: false;
  reason: string;
  localAction?: "switch-space" | "sign-in";
  expired?: true;
  copyAvailable?: boolean;
  policy?: never;
}
export type State = Available | Unavailable;
export type Request = <T = State>(path: string, body?: object, method?: UiRequestInit["method"], base?: string) => Promise<T>;
export type Action = [string, () => unknown];
export interface SyncPage {
  root: HTMLElement;
  error: HTMLElement;
  space: () => string | undefined;
  request: Request;
  read<T>(path: string, current: () => boolean): Promise<T>;
  act: (work: () => Promise<State>, options?: {
    retry?: () => void;
    propagate?: boolean;
    replaceDraft?: boolean;
    automatic?: boolean;
  }) => Promise<void>;
}
type Comparison = (SyncConflictInspection | SyncRecoveryInspection) & { location?: string };

const readText = globalThis.t.text;
export const namespace = (s: Collection["selection"]) => JSON.stringify([s.plugin_uuid, s.collection_id]);
// Only the Host registers the project catalog with child records. A plugin can also have a collection named "projects".
export const isProjectCatalog = ({ selection }: Collection) => selection.collection_id === "projects" && selection.cascade_children === true;
export const countWords = (key: string, count: number) => readText(key, { count: globalThis.numberArg(count, "decimal") });
export const showSyncError = (error: HTMLElement, failure: unknown) => {
  error.hidden = false;
  molisWorkRequest.show(error, failure, readText("workbench.settings-sync.sync-temporarily-unavailable"));
};

export function dialogs(root: HTMLElement, error: HTMLElement, space: () => string | undefined) {
  // Only a person's latest request to open a sheet may still put one in front of them.
  let latest = 0;
  const beginRead = (source: HTMLElement) => {
    const reading = ++latest;
    const spaceId = space();
    return () => reading === latest && space() === spaceId && root.isConnected && source.isConnected && source.getClientRects().length > 0;
  };
  const actionButton = (label: string, run: () => unknown) => {
    const el = node("button", "mw-btn mw-btn--secondary", label, { type: "button" });
    el.addEventListener("click", () => {
      if (!root.isConnected) return;
      try {
        Promise.resolve(run()).catch((failure) => { if (root.isConnected) showSyncError(error, failure); });
      } catch (failure) {
        showSyncError(error, failure);
      }
    });
    return el;
  };
  const button = (key: string, run: () => unknown) => actionButton(readText(key), run);
  const sheet = (title: string, body: HTMLElement, actions: Action[], progress?: HTMLElement | null) => {
    latest++;
    const spaceId = space();
    const dialog = node("dialog", "mw-dialog mw-dialog--form");
    const shell = node("div", "mw-form mw-dialog__shell");
    const header = node("header", "mw-form__header");
    dialog.dataset.syncDialog = "";
    const heading = node("h2", "", readText(title));
    if (progress) {
      const group = node("div");
      group.append(heading, progress);
      header.append(group);
    } else header.append(heading);
    const main = node("div", "mw-form__body");
    main.append(body);
    const footer = node("footer", "mw-form__footer mw-toolbar");
    const problem = node("p", "settings-form-error", null, { role: "alert", hidden: true });
    main.append(problem);
    for (const [label, run] of actions) {
      const action = actionButton(label, async () => {
        const otherButtons = [...footer.querySelectorAll("button")].filter((el) => el !== action);
        otherButtons.forEach((el) => (el.disabled = true));
        problem.hidden = true;
        try {
          await globalThis.molisBusy(action, async () => {
            if (space() !== spaceId) throw new Error(readText("workbench.settings-sync.account-has-changed-please-reopen-view"));
            if ((await run()) !== false) dialog.close();
          });
        } catch (err) {
          showSyncError(problem, err);
        } finally {
          otherButtons.forEach((el) => (el.disabled = false));
        }
      });
      footer.append(action);
    }
    const cancel = node("button", "mw-btn mw-btn--secondary", readText("common.control.cancel"), { type: "button" });
    cancel.addEventListener("click", () => dialog.close());
    footer.append(cancel);
    shell.append(header, main, footer);
    dialog.append(shell);
    document.body.append(dialog);
    const observer = new MutationObserver(() => { if (!root.isConnected) dialog.close(); });
    for (let ancestor = root.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, { childList: true });
      if (ancestor.matches("[data-settings-stage-body],main")) break;
    }
    dialog.addEventListener("close", () => { observer.disconnect(); dialog.remove(); }, { once: true });
    dialog.showModal();
    cancel.focus();
    return dialog;
  };
  const confirmPermanent = (target: string, warning: string, run: () => Promise<void>) =>
    new Promise<boolean>((resolve) => {
      let confirmed = false;
      const body = node("div");
      const subject = node("code", "", target);
      subject.style.cssText = "overflow-wrap:anywhere;white-space:pre-wrap";
      body.append(subject, node("p", "", warning));
      const dialog = sheet("workbench.settings-sync.permanent-cleanup", body, [
        [readText("workbench.settings-sync.confirm-cleanup"), async () => { await run(); confirmed = true; }],
      ]);
      dialog.addEventListener("close", () => resolve(confirmed), { once: true });
    });
  const appendVersion = (body: HTMLElement, text: string, previewLabel: string) => {
    const limit = 20000;
    const pre = node("pre", "settings-connection-output", text.length > limit ? cutHead(text, limit) + "\n… " + readText(previewLabel) : text);
    body.append(pre);
    if (text.length > limit) {
      const expand = button("workbench.settings-sync-comparison.expand-full-content", () => { pre.textContent = text; expand.remove(); });
      body.append(expand);
    }
  };
  return { sheet, button, beginRead, appendVersion, confirmPermanent };
}
export type Dialogs = ReturnType<typeof dialogs>;

interface Project {
  project_id: string;
  display_name: string;
  recycled: boolean;
  canChange: boolean;
}
export function bindProjects({ root, space, request, error }: SyncPage, { sheet, button, beginRead }: Dialogs, refresh: () => Promise<void>) {
  root.querySelector<HTMLElement>("[data-sync-projects]")!.addEventListener("click", async () => {
    const current = beginRead(root);
    const spaceId = space();
    try {
      const response = await request<{ items: Project[] }>("/recycle", undefined, "GET", "/api/settings/projects");
      if (!current()) return;
      const body = node("div");
      if (!response.items.length) body.append(node("p", "settings-muted", readText("workbench.settings-sync-projects.no-projects")));
      const renderRow = (row: HTMLElement, item: Project) => {
        const operationId = crypto.randomUUID();
        const problem = node("p", "settings-form-error", null, { role: "alert", hidden: true });
        row.replaceChildren(
          node("h3", "", item.display_name),
          node("p", "settings-muted", readText(item.recycled ? "workbench.settings-sync-projects.recycled" : "workbench.settings-sync-projects.ok")),
          node(
            "p",
            "settings-muted",
            readText(
              item.recycled
                ? "workbench.settings-sync-projects.restoring-does-not-start-tasks-terminals"
                : "workbench.settings-sync-projects.project-content-retained-deletion-will-propagate-after-synchroni",
            ),
          ),
          button(item.recycled ? "workbench.settings-sync-projects.restore-project" : "workbench.settings-sync-projects.move-trash", async () => {
            if (change.disabled || !row.isConnected) return;
            change.disabled = true;
            problem.hidden = true;
            const path = "/" + encodeURIComponent(item.project_id) + "/recycle";
            try {
              if (space() !== spaceId) throw new Error(readText("workbench.settings-sync-projects.synchronization-state-changed"));
              await request<Project>(path, { recycled: !item.recycled, operation_id: operationId }, "POST", "/api/settings/projects");
            } catch (failure) {
              change.disabled = false;
              showSyncError(problem, failure);
              return;
            }
            if (space() !== spaceId || !root.isConnected) return;
            void refresh();
            if (!row.isConnected) return;
            // A replay returns its original receipt. Only a current read includes permission for the next action.
            try {
              const { items } = await request<{ items: Project[] }>(path, undefined, "GET", "/api/settings/projects");
              if (space() !== spaceId || !root.isConnected || !row.isConnected) return;
              const current = items.find((entry) => entry.project_id === item.project_id);
              if (current) { renderRow(row, current); return; }
            } catch {
              if (space() !== spaceId || !root.isConnected || !row.isConnected) return;
            }
            problem.hidden = false;
            problem.textContent = readText("workbench.settings-sync-projects.status-unknown");
            row.replaceChildren(node("h3", "", item.display_name), problem);
          }),
          problem,
        );
        const change = row.querySelector("button")!;
        change.disabled = !item.canChange;
        if (change.disabled) change.title = readText("common.error.team-policy-denied");
      };
      for (const item of response.items) {
        const row = node("section", "settings-section");
        renderRow(row, item);
        body.append(row);
      }
      sheet("workbench.settings-sync-projects.project-recycle-bin", body, []);
    } catch (failure) {
      if (current()) showSyncError(error, failure);
    }
  });
}

type ImageValue = { id: string; mime_type: string; data_base64?: string };
const FIELD_LABELS: Record<string, string> = {
  title: "workbench.settings-sync-comparison.title",
  name: "workbench.settings-sync-comparison.name",
  body: "workbench.settings-sync-comparison.body",
  markdown: "workbench.settings-sync-comparison.body",
  content: "workbench.settings-sync-comparison.content",
  text: "workbench.settings-sync-comparison.text",
  description: "workbench.settings-sync-comparison.description",
  state: "workbench.settings-sync-comparison.status",
  status: "workbench.settings-sync-comparison.status",
  questions: "workbench.settings-sync-comparison.problem",
  answers: "workbench.settings-sync-comparison.answer",
  submissions: "workbench.settings-sync-comparison.submissions",
  children: "workbench.settings-sync-comparison.child-items",
  record: "workbench.settings-sync-comparison.capture",
  facts: "workbench.settings-sync-comparison.business-content",
  project: "workbench.settings-sync-comparison.project",
  plugins: "workbench.settings-sync-comparison.plugin",
  events: "workbench.settings-sync-comparison.history",
  references: "workbench.settings-sync-comparison.relate",
  images: "workbench.settings-sync-comparison.images",
  created_at: "workbench.settings-sync-comparison.created",
  updated_at: "workbench.settings-sync-comparison.updated",
};
const scalar = (v: unknown): string =>
  v === undefined ? readText("workbench.settings-sync-comparison.not-present") : v === null ? readText("workbench.settings-sync-comparison.empty-value") : typeof v === "string" ? v : JSON.stringify(v);
const isImage = (v: unknown): v is ImageValue =>
  isRecord(v) && typeof v.mime_type === "string" && ["image/png", "image/jpeg", "image/webp"].includes(v.mime_type) && typeof v.id === "string";

function collectComparisonChanges(local: unknown, remote: unknown) {
  const changes: { path: string; a: unknown; b: unknown; images: (string | null)[] }[] = [];
  let visited = 0;
  let limited = false;
  let imageBudget = 4e6;
  const imageSource = (v: unknown) => {
    if (!isImage(v) || typeof v.data_base64 !== "string" || v.data_base64.length > Math.min(14e5, imageBudget) || !/^[a-zA-Z0-9+/]+={0,2}$/.test(v.data_base64))
      return null;
    imageBudget -= v.data_base64.length;
    return "data:" + v.mime_type + ";base64," + v.data_base64;
  };
  const walk = (a: unknown, b: unknown, path: string[]) => {
    if (++visited > 5000) {
      limited = true;
      return;
    }
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const images = [imageSource(a), imageSource(b)];
    if (Array.isArray(a) && Array.isArray(b) && a.length + b.length <= 200 && a.every(isImage) && b.every(isImage)) {
      const l = new Map(a.map((i) => [i.id, i]));
      const r = new Map(b.map((i) => [i.id, i]));
      if (l.size === a.length && r.size === b.length) {
        // Match inserts and deletions by ID, but show each position if the shared images changed order.
        const common = a.filter((image) => r.has(image.id));
        if (b.filter((image) => l.has(image.id)).some((image, index) => image.id !== common[index].id)) {
          for (let index = 0; index < Math.max(a.length, b.length); ++index) {
            const label = readText("workbench.settings-sync-comparison.image-at", { position: globalThis.numberArg(index + 1, "decimal") });
            walk(a[index], b[index], [...path, label]);
          }
        } else {
          for (const id of new Set([...l.keys(), ...r.keys()])) walk(l.get(id), r.get(id), [...path, id]);
        }
        return;
      }
    }
    if (!images.some(Boolean) && isRecord(a) && isRecord(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const label = Object.hasOwn(FIELD_LABELS, k) ? readText(FIELD_LABELS[k]) : k;
        walk(Object.hasOwn(a, k) ? a[k] : undefined, Object.hasOwn(b, k) ? b[k] : undefined, [...path, label]);
      }
      return;
    }
    changes.push({ path: path.join(" › ") || readText("workbench.settings-sync-comparison.entire-item"), a, b, images });
  };
  walk(local, remote, []);
  return { changes, limited };
}

function comparisonTable(body: HTMLElement, view: Comparison, collection: Collection, { button }: Dialogs, localLabel: string, cloudLabel: string) {
  const local = "state" in view && view.local === null && !view.local_deletion ? undefined : view.local;
  const { changes, limited } = collectComparisonChanges(local, view.remote);
  body.append(
    node(
      "p",
      "settings-muted",
      collection.title +
        " · " +
        countWords("workbench.settings-sync-comparison.changed-fields", changes.length) +
        (limited ? " · " + readText("workbench.settings-sync-comparison.some-changes-not-expanded") : ""),
    ),
  );
  const table = node("table");
  const head = node("tr");
  for (const l of [readText("workbench.settings-sync-comparison.field"), localLabel, cloudLabel]) head.append(node("th", "", l));
  table.append(head);
  table.style.cssText = "width:100%;table-layout:fixed";
  let diffBudget = 1e5;
  const comparisonLines = (a: unknown, b: unknown) => {
    if (!((typeof a === "string" && typeof b === "string" && (a.includes("\n") || b.includes("\n"))) || (Array.isArray(a) && Array.isArray(b)))) return null;
    const sides = [a, b].map((v) => (typeof v === "string" ? v.split("\n") : (v as unknown[]).map(scalar)));
    const [l, r] = sides;
    const cost = (l.length + 1) * (r.length + 1) + l.length + r.length;
    if (cost > diffBudget || l.length > 150 || r.length > 150 || l.join("").length + r.join("").length > 12000) return null;
    diffBudget -= cost;
    const lcs = Array.from({ length: l.length + 1 }, () => new Uint16Array(r.length + 1));
    for (let i = l.length - 1; i >= 0; i--)
      for (let j = r.length - 1; j >= 0; j--) lcs[i][j] = l[i] === r[j] ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    const same = [new Set<number>(), new Set<number>()];
    for (let i = 0, j = 0; i < l.length && j < r.length; )
      l[i] === r[j] ? (same[0].add(i++), same[1].add(j++)) : lcs[i + 1][j] >= lcs[i][j + 1] ? i++ : j++;
    return sides.map((s, k) => s.map((t, n) => (same[k].has(n) ? document.createTextNode("  " + t + "\n") : node(k ? "ins" : "del", "", (k ? "+ " : "− ") + t + "\n"))));
  };
  for (const c of changes) {
    const row = node("tr");
    row.append(node("th", "", c.path));
    const diff = comparisonLines(c.a, c.b);
    for (const [side, value] of [c.a, c.b].entries()) {
      const cell = node("td");
      const image = c.images[side];
      if (image) {
        const img = node("img", "", null, { src: image, alt: side ? cloudLabel : localLabel });
        img.style.cssText = "max-width:100%;max-height:240px;object-fit:contain";
        cell.append(img);
      } else {
        const text = value === null && (side ? view.remote : view.local) === null
          ? readText(side || ("local_deletion" in view && view.local_deletion)
            ? isProjectCatalog(collection) ? "workbench.settings-sync-projects.recycled" : "workbench.settings-sync-comparison.deleted"
            : "workbench.settings-sync-comparison.not-present")
          : scalar(value);
        const pre = node("pre", "settings-connection-output", diff ? "" : text.length > 2000 ? cutHead(text, 2000) + "\n…" : text);
        pre.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere";
        if (diff) pre.append(...diff[side]);
        cell.append(pre);
        if (!diff && text.length > 2000) {
          const expand = button("workbench.settings-sync-comparison.expand-full-content", () => { pre.textContent = text; expand.remove(); });
          cell.append(expand);
        }
      }
      row.append(cell);
    }
    table.append(row);
  }
  body.append(table);
}

function comparison(view: Comparison, collection: Collection, views: Dialogs) {
  const { button, appendVersion } = views;
  const body = node("div");
  const localLabel = readText("workbench.settings-sync-comparison.local-version");
  const cloudLabel = readText("workbench.settings-sync-comparison.cloud-version");
  const retained = "hasRemote" in view;
  const localOnly = retained && !view.hasRemote;
  const projects = isProjectCatalog(collection);
  if (localOnly) {
    body.append(node("p", "settings-muted", collection.title + " · " + readText("workbench.settings-sync-comparison.local-only")));
  } else {
    if (view.remote === null) body.append(node("p", "", readText(projects
      ? retained ? "workbench.settings-sync-projects.restore-recycled" : "workbench.settings-sync-projects.apply-recycled"
      : retained
      ? "workbench.settings-sync-comparison.restore-cloud-deletion" : "workbench.settings-sync-comparison.cloud-deletion")));
    if (!retained && view.local !== null) body.append(node("p", "", readText(view.local_unsendable
      ? "workbench.settings-sync-comparison.keep-local-only"
      : "workbench.settings-sync-comparison.archive-local")));
    comparisonTable(body, view, collection, views, localLabel, cloudLabel);
  }
  if (retained && view.local === null) body.prepend(node("p", "", readText(projects
    ? "workbench.settings-sync-projects.local-absence" : "workbench.settings-sync-comparison.local-absence")));
  const raw = localOnly ? node("div") : node("details", "settings-data-disclosure");
  if (!localOnly) raw.append(node("summary", "", readText("workbench.settings-sync-comparison.complete-versions")));
  for (const [side, label] of [["local", localLabel], ["remote", cloudLabel]] as const) {
    if ((side === "remote" && localOnly) || view[side] === null) continue;
    const text = JSON.stringify(view[side], null, 2);
    raw.append(node("h3", "", label));
    appendVersion(raw, text, "workbench.settings-sync-comparison.long-content-shortened-preview");
    raw.append(
      button("workbench.settings-sync-comparison.export-complete-version", () => {
        const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
        const link = node("a", "", null, { href: url, download: "sync-" + side + "-" + view.revision + ".json" });
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }),
    );
  }
  if (raw.querySelector("pre")) body.append(raw);
  if (view.location) {
    const target = new URL(view.location, location.origin);
    if (target.origin === location.origin && target.protocol === location.protocol)
      body.prepend(node("a", "mw-btn mw-btn--secondary", readText("workbench.settings-sync-comparison.locate-current-content"), { href: target.pathname + target.search + target.hash }));
  }
  return body;
}

function comparisonActions(view: Comparison, collection: Collection, choose: (choice: "local" | "remote") => Action[1]): Action[] {
  const retained = "hasRemote" in view;
  const projects = isProjectCatalog(collection);
  const local = view.local !== null
    ? retained ? "workbench.settings-sync.restore-local" : "workbench.settings-sync.keep-local-version"
    : projects && (retained || view.local_deletion) ? "workbench.settings-sync-projects.sync-recycled"
    : retained ? "workbench.settings-sync.restore-absence"
      : view.local_deletion ? "workbench.settings-sync.sync-local-deletion" : "workbench.settings-sync.leave-out";
  const actions: Action[] = [[readText(local), choose("local")]];
  if (!retained || view.hasRemote) {
    const remote = view.remote === null
      ? projects ? "workbench.settings-sync-projects.move-trash"
        : retained ? "workbench.settings-sync.restore-cloud-deletion" : "workbench.settings-sync.apply-cloud-deletion"
      : retained ? "workbench.settings-sync.restore-cloud" : "workbench.settings-sync.use-cloud-version";
    actions.push([readText(remote), choose("remote")]);
  }
  return actions;
}

export function compareVersions({ space, request, read, act, error }: SyncPage, dialogViews: Dialogs) {
  const { sheet } = dialogViews;
  const withConflictProgress = async (progress: HTMLElement, spaceId: string, work: () => Promise<State>) => {
    const control = new AbortController();
    const dialog = progress.closest("dialog")!;
    let timer: ReturnType<typeof setTimeout>;
    const stop = () => {
      control.abort();
      clearTimeout(timer);
      progress.hidden = true;
      progress.textContent = "";
    };
    const poll = async () => {
      if (control.signal.aborted) return;
      try {
        if (document.hidden) return;
        if (progress.hidden) {
          progress.textContent = readText("workbench.settings-sync.syncing");
          progress.hidden = false;
        }
        const value = await molisWorkRequest<Indicator>("/api/sync?view=indicator", { headers: { "x-molis-sync-space": spaceId }, signal: control.signal });
        const transfer = value?.transfer;
        if (control.signal.aborted || space() !== spaceId || !value?.running || !(transfer && transfer.total > 0)) return;
        const text = readText("workbench.settings-sync.syncing-percent", { percent: globalThis.numberArg(Math.floor((100 * transfer.done) / transfer.total) / 100, "percent") });
        if (progress.textContent !== text) progress.textContent = text;
      } catch {
        // The confirmation request reports its own outcome.
      } finally {
        if (!control.signal.aborted) timer = setTimeout(poll, 1000);
      }
    };
    dialog.addEventListener("close", stop, { once: true });
    timer = setTimeout(poll, 250);
    try {
      return await work();
    } finally {
      dialog.removeEventListener("close", stop);
      stop();
    }
  };
  return async (collection: Collection, item: { key: string; id?: string }, source: HTMLElement, recovery = false, problem: HTMLElement = error) => {
    const current = dialogViews.beginRead(source);
    try {
      const ns = namespace(collection.selection);
      const spaceId = space();
      const path = recovery ? "/recovery?id=" + encodeURIComponent(item.id!) : "/conflict?key=" + encodeURIComponent(item.key);
      const view = await read<Comparison | null>(path + "&namespace=" + encodeURIComponent(ns), current);
      if (!current()) return;
      if (!view || view.key !== item.key || (recovery
        ? !("hasRemote" in view) || typeof view.hasRemote !== "boolean" || view.id !== item.id
        : !("state" in view))) {
        problem.textContent = readText(recovery ? "workbench.sync-error.history-changed" : "workbench.sync-error.comparison-changed");
        problem.hidden = false;
        return;
      }
      problem.hidden = true;
      const body = comparison(view, collection, dialogViews);
      const progress = recovery ? null : node("p", "", null, { hidden: true, role: "status" });
      if (progress) progress.dataset.syncConflictProgress = "";
      const choose = (choice: "local" | "remote") => () =>
        act(
          () => {
            const work = () => request(recovery ? "/restore-recovery" : "/resolve", {
              namespace: ns, key: item.key, choice, revision: view.revision, ...("state" in view ? { state: view.state } : { id: view.id }),
            }, "POST");
            return progress && choice === "remote" ? withConflictProgress(progress, spaceId!, work) : work();
          },
          { propagate: true },
        );
      sheet(
        recovery ? "workbench.settings-sync.restore-retained-version" : "workbench.settings-sync.compare-conflicting-versions",
        body,
        comparisonActions(view, collection, choose),
        progress,
      );
    } catch (failure) {
      if (current()) showSyncError(problem, failure);
    }
  };
}
