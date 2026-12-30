import type { BackgroundTaskCommand } from "@molis-ai/molis-work-contracts/platform/actions";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import type {
  HomeBackgroundTaskRow,
  HomeBackgroundTasksReadResult,
  WorkLineReadResult,
} from "@molis-ai/molis-work-contracts/services/mainline";
import {
  taskStopped,
  WORK_LINE_FAILED,
  placedWorkLineEvent,
  rankWorkLineEvents,
  toldOnce,
  WORK_LINE_UNDER_WAY_STATES,
  workLineTasksBySubject,
} from "@molis-ai/molis-work-contracts/services/work-line";
import { attentionStore, lineIsWhole } from "../attention-store.js";
import { subscribeShellEvents } from "../shell-event-stream.js";
import type { OpenItem, Route } from "./ports.js";

export interface AttentionRead {
  line: WorkLineReadResult & { read_at?: string; slices: NonNullable<WorkLineReadResult["slices"]> };
  background_tasks?: HomeBackgroundTasksReadResult;
  tasks?: WorkLineReadResult["table"];
  started?: number;
  sequence?: number;
  sources?: { provider_id: string; capability_id: string }[];
}
type Source = { provider_id: string; capability_id: string } | null;
type CommandAttempt =
  | { state: "pending" }
  | { state: "succeeded"; after: number }
  | { state: "failed"; error: unknown };
interface PersonalAccessRequest {
  client_id: string;
  client_title: string;
  conversation_id?: string;
  asked_at: string;
}

const GONE = "catalog.project_not_found";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const value = document.createElement(tag);
  if (text !== undefined) value.textContent = text;
  if (className) value.className = className;
  return value;
}

function put<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, className: string, text?: string) {
  const value = el(tag, text, className);
  parent.append(value);
  return value;
}

const commandKey = (task: HomeBackgroundTaskRow, command: BackgroundTaskCommand) =>
  JSON.stringify([task.project_id, task.id, command.role, command.action, command.input]);

function formatTaskTime(at: string) {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? ""
    : globalThis.t.text("common.generated.formatted", {
        value: { kind: "date", at: date.toISOString(), style: "time" },
      });
}

function hrefForTask(task: HomeBackgroundTaskRow) {
  const place =
    task.open && task.open.id
      ? { surface: task.open.surface, id: task.open.id, title: task.open.title }
      : { surface: task.open ? task.open.surface : task.origin.surface };
  return objectLinkAt("/projects/" + encodeURIComponent(task.project_id), place);
}

/**
 * The card that asks the person, on the page they are on, whether an outside AI tool may use their personal space
 * (S-mcp-personal-binding, batch 110-3; user decisions 2026-12-10).
 */
export const mountPersonalAccessCard = () => {
  if (globalThis.molisWorkPersonalAccessCard || window.top !== window) return;
  globalThis.molisWorkPersonalAccessCard = true;
  const keyOf = (request: PersonalAccessRequest) =>
    JSON.stringify([request.client_id, request.conversation_id, request.asked_at]);
  const setAside = new Set<string>();
  let shown: { key: string; dialog: HTMLDialogElement } | null = null;
  const close = () => {
    if (!shown) return;
    const { dialog } = shown;
    shown = null;
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  const show = (request: PersonalAccessRequest) => {
    const dialog = document.createElement("dialog");
    dialog.className = "mw-dialog mw-dialog--alert";
    dialog.dataset.personalAccess = request.client_id;
    const form = put(dialog, "form", "mw-form mw-dialog__shell");
    form.method = "dialog";
    const header = put(form, "header", "mw-form__header");
    const title = put(
      header,
      "h2",
      "",
      globalThis.t.text("workbench.personal-access.title", { client: request.client_title }),
    );
    title.id = "personal-access-" + crypto.randomUUID();
    dialog.setAttribute("aria-labelledby", title.id);
    const body = put(form, "div", "mw-form__body");
    put(body, "p", "", globalThis.t.text("workbench.personal-access.body"));
    const status = put(body, "p", "mw-alert mw-alert--danger");
    status.setAttribute("role", "alert");
    status.hidden = true;
    const footer = put(form, "footer", "mw-form__footer");
    const buttons: HTMLButtonElement[] = [];
    const button = (answer: "deny" | "conversation" | "allow", className: string, label: string) => {
      const value = put(footer, "button", className, label);
      value.type = "button";
      value.dataset.answer = answer;
      buttons.push(value);
      return value;
    };
    button("deny", "mw-btn mw-btn--ghost", globalThis.t.text("workbench.personal-access.deny"));
    if (request.conversation_id)
      button("conversation", "mw-btn", globalThis.t.text("workbench.personal-access.conversation"));
    button("allow", "mw-btn mw-btn--primary", globalThis.t.text("workbench.personal-access.allow"));
    footer.addEventListener("click", async (event) => {
      const target =
        event.target instanceof Element
          ? (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-answer]")
          : null;
      if (!target || !event.isTrusted) return;
      for (const item of buttons) item.disabled = true;
      status.hidden = true;
      try {
        await molisWorkRequest("/api/settings/mcp/personal-access", {
          body: {
            client_id: request.client_id,
            answer: target.dataset.answer,
            ...(request.conversation_id ? { conversation_id: request.conversation_id } : {}),
          },
          fallback: globalThis.t.text("workbench.personal-access.could-not-save"),
        });
        if (shown?.dialog === dialog) close();
        window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      } catch {
        status.textContent = globalThis.t.text("workbench.personal-access.could-not-save");
        status.hidden = false;
        for (const item of buttons) item.disabled = false;
      } finally {
        document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
      }
    });
    dialog.addEventListener("cancel", () => {
      setAside.add(keyOf(request));
      close();
    });
    document.body.append(dialog);
    shown = { key: keyOf(request), dialog };
    dialog.showModal();
    dialog.tabIndex = -1;
    dialog.focus();
  };
  document.addEventListener("molis-work:attention", (event) => {
    const waiting = (event as CustomEvent).detail?.personal_access;
    if (!Array.isArray(waiting)) return;
    for (const key of setAside) if (!waiting.some((request) => keyOf(request) === key)) setAside.delete(key);
    if (shown && !waiting.some((request) => keyOf(request) === shown!.key)) close();
    const next = waiting.find((request) => !setAside.has(keyOf(request)));
    if (!shown && next) show(next);
  });
};

function appendBackgroundTaskRow(
  list: HTMLElement,
  task: HomeBackgroundTaskRow,
  commands: Map<string, CommandAttempt>,
  opts: {
    projectId: string | null;
    openItem: OpenItem;
    read(immediate?: boolean): Promise<void>;
    sequence(): number;
    invalidate(): void;
    render(): void;
  },
) {
  const row = el("a", undefined, "background-task");
  row.href = hrefForTask(task);
  row.dataset.state = task.state;
  if (WORK_LINE_FAILED.has(task.state)) row.dataset.tone = "failed";
  else if (taskStopped(task)) row.dataset.tone = "waiting";
  const head = el("span", undefined, "background-task-head");
  const title = el("span", task.title, "background-task-title");
  title.title = task.title;
  head.append(title, el("time", formatTaskTime(task.updated_at)));
  const detail = el("span", undefined, "background-task-detail");
  const said = [task.step, ...task.details]
      .filter(Boolean)
      .map((phrase) => phrase!.text)
      .join(" · "),
    step = el("span", said);
  step.title = said;
  detail.append(step);
  if (task.project_id !== opts.projectId) {
    const project = el("span", task.project_name, "background-task-project");
    project.title = task.project_name;
    detail.append(project);
  }
  row.append(head, detail);
  if (task.open?.id) {
    const label = task.asks?.length ? globalThis.t.text("workbench.attention.view-request")
      : row.dataset.tone ? globalThis.t.text("workbench.attention.view-task") : globalThis.t.text("workbench.attention.view-progress");
    const link = put(row, "span", "background-task-open", label);
    link.insertAdjacentHTML("afterbegin", icon("chevron-right"));
  }
  row.addEventListener("click", (event) => {
    if (
      task.project_id !== opts.projectId ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      !task.open ||
      !task.open.id
    )
      return;
    event.preventDefault();
    opts.openItem(task.open.surface, task.open.id, task.open.title);
  });
  list.append(row);
  for (const command of task.commands || []) {
    if (command.role !== "stop") continue;
    const id = commandKey(task, command),
      attempt = commands.get(id);
    if (attempt?.state === "succeeded") continue;
    const line = el("div", undefined, "background-task-command");
    const stop = el("button", globalThis.t.text("workbench.attention.stop"), "mw-btn mw-btn--ghost mw-btn--sm");
    stop.type = "button";
    stop.disabled = attempt?.state === "pending";
    const feedback = el("div", "", "background-task-detail");
    feedback.setAttribute("role", "alert");
    if (attempt?.state === "failed") molisWorkRequest.show(feedback, attempt.error);
    stop.addEventListener("click", async () => {
      if (["pending", "succeeded"].includes(commands.get(id)?.state ?? "")) return;
      commands.set(id, { state: "pending" });
      stop.disabled = true;
      feedback.replaceChildren();
      try {
        await molisWorkRequest("/projects/" + encodeURIComponent(task.project_id) + "/api/mainline/tasks/command", {
          body: { source: task.source, subject: task.subject, command },
        });
        commands.set(id, { state: "succeeded", after: opts.sequence() });
        opts.invalidate();
        void opts.read(true);
      } catch (error) {
        commands.set(id, { state: "failed", error });
      } finally {
        opts.render();
      }
    });
    line.append(
      el("span", globalThis.t.text("workbench.attention.background-command"), "background-task-command-label"),
      Object.assign(el("code", command.summary), { title: command.summary }),
      stop,
    );
    list.append(line, feedback);
  }
}

function createBackgroundTasksView(opts: {
  projectId: string | null;
  openItem: OpenItem;
  read(immediate?: boolean): Promise<void>;
  sequence(): number;
}) {
  const tab = document.querySelector<HTMLElement>('[data-side-tool="tasks"]');
  const count = document.createElement("b");
  count.className = "mw-bar-tool__count";
  count.dataset.backgroundTasksCount = "";
  count.ariaHidden = "true";
  count.hidden = true;
  tab?.append(count);
  const list = document.querySelector<HTMLElement>("[data-background-tasks-list]");
  let background: { tasks: HomeBackgroundTaskRow[]; incomplete: boolean; updating?: boolean } = {
      tasks: [],
      incomplete: true,
    },
    key = "";
  const commands = new Map<string, CommandAttempt>();
  const rowOpts = {
    ...opts,
    invalidate: () => {
      key = "";
    },
    render: () => render(),
  };
  const render = () => {
    if (!tab || !list) return;
    const { tasks, incomplete, updating } = background;
    count.hidden = !tasks.length;
    count.textContent = String(tasks.length) + (incomplete || updating ? "+" : "");
    tab.setAttribute(
      "aria-label",
      globalThis.t.text("workbench.attention.background-job") +
        (tasks.length
          ? " · " + globalThis.t.text("workbench.attention.n-background-n-not-finished", { n: tasks.length })
          : ""),
    );
    list.replaceChildren(
      ...(tasks.length || incomplete || updating
        ? []
        : [el("p", globalThis.t.text("workbench.attention.no-background-tasks-right-now"), "side-tasks-empty")]),
    );
    if (updating) {
      const status = el("p", globalThis.t.text("workbench.home.refreshing"));
      status.setAttribute("role", "status");
      list.append(status);
    }
    if (incomplete) {
      const problem = el("div", undefined, "mw-alert");
      problem.dataset.backgroundTasksProblem = "";
      problem.setAttribute("role", "status");
      const retry = el("button", globalThis.t.text("common.control.retry"), "mw-btn mw-btn--ghost mw-btn--sm");
      retry.type = "button";
      retry.dataset.backgroundTasksRetry = "";
      retry.addEventListener("click", async () => {
        retry.disabled = true;
        try {
          await opts.read(true);
        } finally {
          retry.disabled = false;
        }
      });
      problem.append(el("p", globalThis.t.text("workbench.attention.tasks-incomplete")), retry);
      list.append(problem);
    }
    const needs = (task: HomeBackgroundTaskRow) => taskStopped(task) || WORK_LINE_FAILED.has(task.state);
    for (const waiting of [true, false]) {
      const group = tasks.filter(task => needs(task) === waiting);
      if (!group.length) continue;
      list.append(el("h3", globalThis.t.text(waiting ? "workbench.attention.needs-action" : "workbench.attention.in-progress")));
      for (const task of group) appendBackgroundTaskRow(list, task, commands, rowOpts);
    }
  };
  return {
    showTasks(result: HomeBackgroundTasksReadResult | null | undefined, sequence?: number) {
      if (!tab) return;
      const value = {
        tasks: result ? result.tasks : background.tasks,
        incomplete: !result || result.issues.length > 0,
        updating: result?.updating === true,
      };
      let commandChanged = false;
      if (result) {
        for (const [id, attempt] of commands) {
          if (attempt.state === "succeeded" && sequence! > attempt.after) {
            commands.delete(id);
            commandChanged = true;
          }
        }
      }
      if (!value.incomplete && !value.updating) {
        const offered = new Set(
          value.tasks.flatMap((task) => task.commands.map((command) => commandKey(task, command))),
        );
        for (const [id, attempt] of commands) if (attempt.state !== "pending" && !offered.has(id)) commands.delete(id);
      }
      const next = JSON.stringify(value);
      if (next !== key || commandChanged) {
        key = next;
        background = value;
        render();
      }
    },
  };
}

export function mergeLineSlice(
  base: AttentionRead,
  reply: AttentionRead,
  frame: { plugin_uuid: string; partition_id?: string | null },
  rows: AttentionRead["line"]["slices"],
) {
  const ref = (value: Source) => value && JSON.stringify([value.provider_id, value.capability_id]);
  const sources = new Set(rows.map(ref));
  const replace = <T extends { source: Source }>(before: T[], next: T[]) => [
    ...before.filter((item) => !sources.has(ref(item.source))),
    ...next.filter((item) => sources.has(ref(item.source))),
  ];
  const table: WorkLineReadResult["table"] = {
    tasks: replace(base.line.table.tasks, reply.line.table.tasks),
    issues: replace(base.line.table.issues, reply.line.table.issues),
  };
  const bySubject = workLineTasksBySubject(table);
  const events = rankWorkLineEvents(
    replace(base.line.events, reply.line.events).map((event) =>
      placedWorkLineEvent(event, bySubject, WORK_LINE_UNDER_WAY_STATES),
    ),
  );
  const line: AttentionRead["line"] = {
    ...base.line,
    events,
    table,
    issues: replace(base.line.issues, reply.line.issues),
    slices: [
      ...base.line.slices.filter(
        (slice) => slice.plugin_uuid !== frame.plugin_uuid || slice.partition_id !== frame.partition_id,
      ),
      ...(reply.line.slices ?? []),
    ],
  };
  return { line, table };
}

/** What the page is told of a read. The read itself is kept as it came, so that a part read of one source goes into the whole of it. */
export function told<Read extends Partial<AttentionRead>>(read: Read): Read {
  if (!read.line) return read;
  const { tasks, events } = toldOnce({ tasks: read.line.table.tasks, events: read.line.events });
  return {
    ...read,
    line: { ...read.line, events, table: { ...read.line.table, tasks } },
    ...(read.tasks ? { tasks: { ...read.tasks, tasks: toldOnce({ tasks: read.tasks.tasks, events: [] }).tasks } } : {}),
  };
}

interface LinePatcher {
  pending: Map<string, { plugin_uuid: string; partition_id?: string | null; revision?: string | number }>;
  dirty: Set<string>;
  patch(): Promise<void>;
  abort(): void;
  clear(): void;
}

interface AttentionState {
  home: boolean;
  projectId: string | null;
  contextRoute: Route;
  route: Route;
  gone: Set<string>;
  req: { addr: string; ac: AbortController } | null;
  timer: { addr: string; id: ReturnType<typeof setTimeout> } | null;
  again: boolean;
  seq: number;
  item: string | null;
  heard: string | null;
  stream: ReturnType<typeof subscribeShellEvents> | null;
  lost: boolean;
  last: AttentionRead | undefined;
  sent: string | undefined;
  patcher: LinePatcher;
  tasks: ReturnType<typeof createBackgroundTasksView>;
}

const attentionAddress = (s: AttentionState) => {
  const surface =
    document.querySelector<HTMLElement>(".plugin-rail-items [aria-current][data-plugin-id]")?.dataset.workSurfaceOpen ??
    "";
  const scoped =
    s.item && !lineIsWhole() ? "&item=" + encodeURIComponent(s.item) : "";
  return s.route("/api/attention?surface=" + encodeURIComponent(surface) + scoped);
};

const inReaderPartition = (s: AttentionState, id: string) =>
  s.home
    ? s.contextRoute("/api/attention") ===
      (id === null ? "/api/attention" : "/projects/" + encodeURIComponent(id) + "/api/attention")
    : id === s.projectId;

const discardAttentionRead = (s: AttentionState) => {
  const prev = s.req;
  s.req = null;
  prev?.ac.abort();
  clearTimeout(s.timer?.id);
  s.timer = null;
  s.again = false;
};

const closeAttentionStream = (s: AttentionState) => {
  s.stream?.close();
  s.stream = null;
};

const markUnreachable = (s: AttentionState) => {
  if (!s.lost) {
    s.lost = true;
    document.dispatchEvent(new CustomEvent("molis-work:attention-unreachable", { detail: { since: s.heard } }));
  }
};

function createLinePatcher(s: AttentionState) {
  const pending = new Map<string, { plugin_uuid: string; partition_id?: string | null; revision?: string | number }>();
  const dirty = new Set<string>();
  let patching = false,
    controller: AbortController | undefined;
  const patch = async () => {
    if (patching || s.req || document.hidden || !s.last) return;
    patching = true;
    try {
      while (!s.req && s.last && !document.hidden && pending.size) {
        const [key, frame] = pending.entries().next().value!;
        pending.delete(key);
        const base: AttentionRead = s.last,
          address = attentionAddress(s);
        const rows =
          base.line?.slices?.filter(
            (slice) => slice.plugin_uuid === frame.plugin_uuid && slice.partition_id === frame.partition_id,
          ) ?? [];
        if (!rows.length || !base.line.read_at) continue;
        if (frame.revision !== undefined && rows.every((slice) => slice.revision === frame.revision) && !dirty.has(key))
          continue;
        const ac = (controller = new AbortController());
        const reply = await molisWorkRequest<AttentionRead>(
          address +
            "&line_source=" +
            encodeURIComponent(frame.plugin_uuid) +
            "&line_partition=" +
            encodeURIComponent(frame.partition_id ?? "") +
            "&line_at=" +
            encodeURIComponent(base.line.read_at),
          { signal: ac.signal },
        );
        if (ac.signal.aborted || document.hidden || address !== attentionAddress(s) || s.last !== base || !reply.line)
          continue;
        const { line, table } = mergeLineSlice(base, reply, frame, rows);
        dirty.delete(key);
        const updated: AttentionRead = {
          ...base,
          line,
          tasks: table,
          started: performance.now(),
          sequence: ++s.seq,
          sources: rows.map(({ provider_id, capability_id }) => ({ provider_id, capability_id })),
        };
        s.last = updated;
        const shown = told(updated);
        attentionStore().keep(shown);
        document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: shown }));
      }
    } catch {
      /* A closed or revoked slice leaves the other providers' display alone. */
    } finally {
      patching = false;
      controller = undefined;
    }
  };
  return {
    pending,
    dirty,
    patch,
    abort: () => controller?.abort(),
    clear: () => {
      controller?.abort();
      pending.clear();
      dirty.clear();
    },
  };
}

async function runAttentionRead(s: AttentionState, immediate = false) {
  if (document.hidden || s.gone.has(s.route("/api/attention"))) return;
  const addr = attentionAddress(s);
  if ((s.req && s.req.addr !== addr) || (s.timer && s.timer.addr !== addr)) discardAttentionRead(s);
  if (immediate && s.timer) {
    clearTimeout(s.timer.id);
    s.timer = null;
  }
  if (s.req || s.timer) {
    s.again = true;
    return;
  }
  const cur = { addr, ac: new AbortController() };
  s.sent = addr;
  s.patcher.abort();
  s.req = cur;
  s.again = false;
  const started = performance.now(),
    sequence = ++s.seq;
  try {
    const data = await molisWorkRequest<AttentionRead>(addr, { signal: cur.ac.signal });
    if (s.req !== cur || addr !== attentionAddress(s)) return;
    s.last = Object.assign(data, {
      started,
      sequence,
      lineRoute: s.route("/api/attention"),
      lineItem: lineIsWhole() ? null : s.item,
    });
    s.patcher.dirty.clear();
    const shown = told(data);
    attentionStore().keep(shown);
    s.tasks.showTasks(data.background_tasks, sequence);
    s.again ||= data.background_tasks?.updating === true;
    document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: shown }));
    s.heard = new Date().toISOString();
  } catch (error) {
    if (s.req !== cur || addr !== attentionAddress(s)) return;
    if (error && (error as { status?: number }).status === 404 && (error as { code?: string }).code === GONE) {
      s.gone.add(s.route("/api/attention"));
      closeAttentionStream(s);
    } else {
      s.tasks.showTasks(null);
      document.dispatchEvent(new CustomEvent("molis-work:attention-unreachable", { detail: { since: s.heard } }));
    }
  } finally {
    if (s.req === cur) {
      s.req = null;
      if (addr !== attentionAddress(s)) void runAttentionRead(s, true);
      else {
        void s.patcher.patch();
        s.timer = {
          addr,
          id: setTimeout(() => {
            s.timer = null;
            if (s.again) void runAttentionRead(s);
          }, 500),
        };
      }
    }
  }
}

function bindAttentionStreamAndObservers(s: AttentionState) {
  const listen = () => {
    if (document.hidden || s.gone.has(s.route("/api/attention"))) {
      discardAttentionRead(s);
      return;
    }
    if (s.stream) {
      void runAttentionRead(s, true);
      return;
    }
    s.stream = subscribeShellEvents({
      frame(frame) {
        if (frame.kind === "reset") {
          void runAttentionRead(s, true);
          for (const slice of s.last?.line?.slices ?? [])
            if (slice.revision !== undefined)
              s.patcher.dirty.add(JSON.stringify([slice.plugin_uuid, slice.partition_id]));
        }
        if (
          frame.kind === "invalidate" &&
          frame.topics.includes("mainline") &&
          (frame.partition_id === null || inReaderPartition(s, frame.partition_id)) &&
          (frame.reader_partition_id === undefined || inReaderPartition(s, frame.reader_partition_id!))
        ) {
          s.patcher.pending.set(JSON.stringify([frame.plugin_uuid, frame.partition_id]), frame);
          void s.patcher.patch();
        }
        if (
          (frame.kind === "attention" || (!s.home && frame.kind === "directory")) &&
          (s.home || frame.partition_id === null || frame.partition_id === s.projectId)
        ) {
          s.lost = false;
          void runAttentionRead(s);
        }
      },
      status(state) {
        if (state === "gone") {
          s.gone.add(s.route("/api/attention"));
          discardAttentionRead(s);
          closeAttentionStream(s);
        } else if (state === "lost") markUnreachable(s);
        else if (state === "open" && s.lost) {
          s.lost = false;
          void runAttentionRead(s, true);
        }
      },
    });
    void runAttentionRead(s, true);
  };
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const next = (event as CustomEvent)?.detail?.item_id || null;
    if (next === s.item) return;
    s.item = next;
    if (document.body.dataset.workLineScope) delete document.body.dataset.workLineScope;
    void runAttentionRead(s, true);
  });
  document.addEventListener("molis-work:attention-refresh", (event) => {
    if ((event as CustomEvent)?.detail?.reconnected === true) {
      s.lost = false;
      s.stream?.reconnect();
    }
    void runAttentionRead(s, true);
  });
  document.addEventListener("visibilitychange", listen);
  const rail = document.querySelector<HTMLElement>(".plugin-rail-items");
  if (rail)
    new MutationObserver(() => {
      if (attentionAddress(s) !== s.sent) void runAttentionRead(s, true);
    }).observe(rail, { subtree: true, attributes: true, attributeFilter: ["aria-current"], childList: true });
  const chooser = document.querySelector<HTMLElement>(".chooser");
  let selected = chooser?.dataset.selected;
  if (chooser) {
    new MutationObserver(() => {
      if (selected === chooser.dataset.selected) return;
      selected = chooser.dataset.selected;
      discardAttentionRead(s);
      s.patcher.clear();
      s.last = undefined;
      s.heard = null;
      listen();
    }).observe(chooser, { attributes: true, attributeFilter: ["data-selected"] });
  }
  listen();
}

/** What waits on the person, read once for the whole page (W4-10, WLN-27, N54). */
export const mountAttention = (host: {
  translate: typeof globalThis.t.text;
  projectId: string | null;
  route: Route;
  home?: boolean;
  openItem: OpenItem;
}) => {
  const { projectId, openItem, route: contextRoute, home = false } = host;
  const route = (path: string) => {
    const address = contextRoute(path);
    return home ? address + (address.includes("?") ? "&" : "?") + "view=home" : address;
  };
  mountPersonalAccessCard();
  const s: AttentionState = {
    home,
    projectId,
    contextRoute,
    route,
    gone: new Set(),
    req: null,
    timer: null,
    again: false,
    seq: 0,
    item: null,
    heard: null,
    stream: null,
    lost: false,
    last: undefined,
    sent: undefined,
    patcher: undefined!,
    tasks: undefined!,
  };
  s.patcher = createLinePatcher(s);
  s.tasks = createBackgroundTasksView({
    projectId,
    openItem,
    read: (immediate) => runAttentionRead(s, immediate),
    sequence: () => s.seq,
  });
  globalThis.molisWorkAttentionSequence = () => s.seq;
  bindAttentionStreamAndObservers(s);
};
