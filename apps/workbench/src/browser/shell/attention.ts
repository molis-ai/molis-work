import type { BackgroundTaskCommand } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OpenItem, Route } from "./ports.js";
import type {
  HomeBackgroundTaskRow,
  HomeBackgroundTasksReadResult,
  WorkLineReadResult,
} from "@molis-ai/molis-work-contracts/services/mainline";
import { mountPersonalAccessCard } from "./personal-access-card.js";
import {
  rankWorkLineEvents,
  placedWorkLineEvent,
  workLineTasksBySubject,
  WORK_LINE_UNDER_WAY_STATES,
} from "@molis-ai/molis-work-contracts/services/work-line";
import { subscribeShellEvents } from "../shell-event-stream.js";
import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";

interface AttentionRead {
  line: WorkLineReadResult & { read_at?: string; slices: NonNullable<WorkLineReadResult["slices"]> };
  background_tasks?: HomeBackgroundTasksReadResult;
  tasks?: WorkLineReadResult["table"];
  started?: number;
  sequence?: number;
  /** Set when a read asked only some task sources again (a slice of the line): only those are fresh. */
  sources?: { provider_id: string; capability_id: string }[];
}
type Source = { provider_id: string; capability_id: string } | null;
/**
 * What waits on the person, read once for the whole page (W4-10): `/api/attention` answers the Assistant's notices for the
 * plugin in front and the plugin deliveries waiting in the market in one request; on a project page also the project's work line
 * and the tasks behind it (the bottom line and the task panel paint from them, browser/work-bar.ts), on the Home page the
 * background tasks of open and resting projects. It is read again whenever the Host says something it shows may have changed (one stream,
 * `GET /api/events`, WLN-27: no beat), when the person moves to another plugin, and when a reader asks (`molis-work:attention-refresh`, after the person acted on something). The Assistant's bell, with the plugin
 * notification count, paints from `molis-work:attention`; this module paints the Home page's background-tasks tab (a project page has none: specs/work-line §4.5): its
 * badge counts the tasks not finished (running plus waiting on the person), and its view lists them across open and resting
 * projects, with the background commands they left running and a button to stop each (the row's own command, through the mainline service). It knows no plugin: each row names where it opens, the words under its title and whether
 * it waits on the person, as the provider that owns the task said them (PG-043, specs/work-line §6). A task here
 * opens in place, one elsewhere opens its project on it.
 *
 * The notices asked for are those of the plugin in front (the person's rules hold some while it matches). Each read
 * carries when it started: a count the market reports later than that is newer than its answer (browser/assistant/island.ts).
 * A failed read leaves what the page last showed: each part is a convenience. Only the Host's word that the project is gone (a 404
 * with `catalog.project_not_found`) stops the reads and the stream of that address, until it names another project (the chooser's); any
 * other 404 (a Host restarting, say) is a failure like the rest, and the stream connects again (BL-attention-404-by-code). Gone is kept by
 * address (N54): the chooser's route follows the project chosen, and another one is asked. A stream told it lets go of itself and the shared
 * lock, as a read told it does, so another window can listen. A lost stream is said once
 * (`molis-work:attention-unreachable`, as of the last read) and connected again, twice as long after each loss (up to two minutes);
 * a hidden page keeps no stream (N54).
 */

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
  const tab = document.querySelector<HTMLElement>('[data-side-tool="tasks"]');
  const count = document.createElement("b");
  count.className = "mw-bar-tool__count";
  count.dataset.backgroundTasksCount = "";
  count.ariaHidden = "true";
  count.hidden = true;
  tab?.append(count);
  const list = document.querySelector<HTMLElement>("[data-background-tasks-list]");
  let background: { tasks: HomeBackgroundTaskRow[]; incomplete: boolean; updating?: boolean } = { tasks: [], incomplete: true },
    key = "",
    reading: { address: string; controller: AbortController } | null = null,
    scheduled: { address: string; timer: ReturnType<typeof setTimeout> } | null = null,
    again = false,
    readSequence = 0;
  globalThis.molisWorkAttentionSequence = () => readSequence;
  // These are this page's command attempts, not the provider's task states. A refreshed row keeps the same in-flight attempt.
  const commands = new Map<string, { state: "pending" } | { state: "succeeded"; after: number } | { state: "failed"; error: unknown }>();
  const commandKey = (task: HomeBackgroundTaskRow, command: BackgroundTaskCommand) =>
    JSON.stringify([task.project_id, task.id, command.role, command.action, command.input]);
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) => {
    const value = document.createElement(tag);
    if (text !== undefined) value.textContent = text;
    if (className) value.className = className;
    return value;
  };
  const when = (at: string) => {
    const date = new Date(at);
    return Number.isNaN(date.getTime())
      ? ""
      : globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: date.toISOString(), style: "time" } });
  };
  const linkAt = objectLinkAt;
  const hrefFor = (task: HomeBackgroundTaskRow) => {
    const place =
      task.open && task.open.id
        ? { surface: task.open.surface, id: task.open.id, title: task.open.title }
        : { surface: task.open ? task.open.surface : task.origin.surface };
    return linkAt("/projects/" + encodeURIComponent(task.project_id), place);
  };
  const render = () => {
    if (!tab || !list) return;
    const { tasks, incomplete, updating } = background;
    // Every task the attention read lists is unfinished: running, or waiting on the person.
    count.hidden = !tasks.length;
    count.textContent = String(tasks.length) + (incomplete || updating ? "+" : "");
    tab.setAttribute(
      "aria-label",
      globalThis.t.text("workbench.attention.background-job") +
        (tasks.length ? " · " + globalThis.t.text("workbench.attention.n-background-n-not-finished", { n: tasks.length }) : ""),
    );
    list.replaceChildren(
      ...(tasks.length || incomplete || updating
        ? []
        : [node("p", globalThis.t.text("workbench.attention.no-background-tasks-right-now"), "side-tasks-empty")]),
    );
    if (updating) {
      const status = node("p", globalThis.t.text("workbench.home.refreshing"));
      status.setAttribute("role", "status");
      list.append(status);
    }
    if (incomplete) {
      const problem = node("div", undefined, "mw-alert");
      problem.dataset.backgroundTasksProblem = "";
      problem.setAttribute("role", "status");
      const retry = node("button", globalThis.t.text("common.control.retry"), "mw-btn mw-btn--ghost");
      retry.type = "button";
      retry.dataset.backgroundTasksRetry = "";
      retry.addEventListener("click", async () => {
        retry.disabled = true;
        try {
          await read(true);
        } finally {
          retry.disabled = false;
        }
      });
      problem.append(node("p", globalThis.t.text("workbench.attention.tasks-incomplete")), retry);
      list.append(problem);
    }
    for (const task of tasks) {
      const row = node("a", undefined, "background-task");
      row.href = hrefFor(task);
      row.dataset.state = task.state;
      const head = node("span", undefined, "background-task-head");
      // A plugin's title arrives whole (决定 91): the row shortens it on screen only; hovering shows it all, opening the task shows the rest.
      const title = node("span", task.title, "background-task-title");
      title.title = task.title;
      head.append(title, node("time", when(task.updated_at)));
      const detail = node("span", undefined, "background-task-detail");
      const said = [task.step, ...task.details]
          .filter(Boolean)
          .map((phrase) => phrase!.text)
          .join(" · "),
        step = node("span", said);
      step.title = said;
      detail.append(step);
      if (task.project_id !== projectId) {
        const project = node("span", task.project_name, "background-task-project");
        project.title = task.project_name;
        detail.append(project);
      }
      row.append(head, detail);
      row.addEventListener("click", (event) => {
        if (task.project_id !== projectId || event.metaKey || event.ctrlKey || event.shiftKey) return;
        if (!task.open || !task.open.id) return;
        event.preventDefault();
        openItem(task.open.surface, task.open.id, task.open.title);
      });
      list.append(row);
      // What the row offers to stop: the mainline service asks the provider again and runs the command only if it is still offered (specs/work-line §6).
      for (const command of task.commands || []) {
        if (command.role !== "stop") continue;
        const id = commandKey(task, command),
          attempt = commands.get(id);
        if (attempt?.state === "succeeded") continue;
        const line = node("div", undefined, "background-task-command");
        const stop = node("button", globalThis.t.text("workbench.attention.stop"), "mw-btn mw-btn--ghost");
        stop.type = "button";
        stop.disabled = attempt?.state === "pending";
        const feedback = node("div", "", "background-task-detail");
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
            commands.set(id, { state: "succeeded", after: readSequence });
            key = "";
            void read(true);
          } catch (error) {
            commands.set(id, { state: "failed", error });
          } finally {
            render();
          }
        });
        line.append(
          node("span", globalThis.t.text("workbench.attention.background-command"), "background-task-command-label"),
          Object.assign(node("code", command.summary), { title: command.summary }),
          stop,
        );
        list.append(line, feedback);
      }
    }
  };
  const showTasks = (result: HomeBackgroundTasksReadResult | null | undefined, sequence?: number) => {
    if (!tab) return;
    const value = {
      tasks: result ? result.tasks : background.tasks,
      incomplete: !result || result.issues.length > 0,
      updating: result?.updating === true,
    };
    // Only a read started after the receipt may replace that receipt's short-lived feedback with the owner's current offer.
    let commandChanged = false;
    if (result)
      for (const [id, attempt] of commands)
        if (attempt.state === "succeeded" && sequence! > attempt.after) {
          commands.delete(id);
          commandChanged = true;
        }
    if (!value.incomplete && !value.updating) {
      const offered = new Set(value.tasks.flatMap((task) => task.commands.map((command) => commandKey(task, command))));
      for (const [id, attempt] of commands) if (attempt.state !== "pending" && !offered.has(id)) commands.delete(id);
    }
    const next = JSON.stringify(value);
    if (next !== key || commandChanged) {
      key = next;
      background = value;
      render();
    }
  };
  const surface = () => {
    const shown = document.querySelector<HTMLElement>(".plugin-rail-items [aria-current][data-plugin-id]");
    return shown ? shown.dataset.workSurfaceOpen : "";
  };
  let currentWorkItemId: string | null = null;
  document.addEventListener("molis-work:work-item-changed", (event) => {
    const next = (event as CustomEvent)?.detail?.item_id || null;
    if (next === currentWorkItemId) return;
    currentWorkItemId = next;
    if (document.body.dataset.workLineScope) delete document.body.dataset.workLineScope;
    void read(true);
  });
  const gone = new Set<string>(),
    GONE = "catalog.project_not_found";
  let heard: string | null = null,
    stream: ReturnType<typeof subscribeShellEvents> | null = null,
    lost = false;
  const readAddress = () => {
    const scopedItem =
      currentWorkItemId && document.body.dataset.workLineScope !== "project" ? "&item=" + encodeURIComponent(currentWorkItemId) : "";
    return route("/api/attention?surface=" + encodeURIComponent(surface()!) + scopedItem);
  };
  const discardRead = () => {
    const previous = reading;
    reading = null;
    previous?.controller.abort();
    clearTimeout(scheduled?.timer);
    scheduled = null;
    again = false;
  };
  const pendingLine = new Map<string, { plugin_uuid: string; partition_id?: string | null; revision?: string | number }>(),
    dirtyLine = new Set<string>();
  const readerPartition = (id: string) =>
    home
      ? contextRoute("/api/attention") === (id === null ? "/api/attention" : "/projects/" + encodeURIComponent(id) + "/api/attention")
      : id === projectId;
  let lastAttention: AttentionRead | undefined,
    patching = false,
    lineController: AbortController | undefined;
  const patchLine = async () => {
    if (patching || reading || document.hidden || !lastAttention) return;
    patching = true;
    try {
      while (!reading && lastAttention && !document.hidden && pendingLine.size) {
        const [key, frame] = pendingLine.entries().next().value!;
        pendingLine.delete(key);
        const base: AttentionRead = lastAttention,
          address = readAddress();
        const rows =
          base.line?.slices?.filter((slice) => slice.plugin_uuid === frame.plugin_uuid && slice.partition_id === frame.partition_id) ?? [];
        if (!rows.length || !base.line.read_at) continue;
        if (frame.revision !== undefined && rows.every((slice) => slice.revision === frame.revision) && !dirtyLine.has(key)) continue;
        const controller = (lineController = new AbortController());
        const reply = await molisWorkRequest<AttentionRead>(
          address +
            "&line_source=" +
            encodeURIComponent(frame.plugin_uuid) +
            "&line_partition=" +
            encodeURIComponent(frame.partition_id ?? "") +
            "&line_at=" +
            encodeURIComponent(base.line.read_at),
          { signal: controller.signal },
        );
        if (controller.signal.aborted || document.hidden || address !== readAddress() || lastAttention !== base || !reply.line) continue;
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
        const place = placedWorkLineEvent;
        const events = rankWorkLineEvents(
          replace(base.line.events, reply.line.events).map((event) => place(event, bySubject, WORK_LINE_UNDER_WAY_STATES)),
        );
        const line: AttentionRead["line"] = {
          ...base.line,
          events,
          table,
          issues: replace(base.line.issues, reply.line.issues),
          slices: [
            ...base.line.slices.filter((slice) => slice.plugin_uuid !== frame.plugin_uuid || slice.partition_id !== frame.partition_id),
            ...(reply.line.slices ?? []),
          ],
        };
        dirtyLine.delete(key);
        // A slice is fresh only for the task sources it asked again.
        lastAttention = { ...base, line, tasks: table, started: performance.now(), sequence: ++readSequence, sources: rows.map(({ provider_id, capability_id }) => ({ provider_id, capability_id })) };
        document.dispatchEvent(new CustomEvent("molis-work:attention", { detail: lastAttention }));
      }
    } catch {
      /* A closed or revoked slice leaves the other providers' display alone. */
    } finally {
      patching = false;
      lineController = undefined;
    }
  };
  let requestedAddress: string | undefined;
  const read = async (immediate = false) => {
    if (document.hidden || gone.has(route("/api/attention"))) return;
    const address = readAddress();
    if ((reading && reading.address !== address) || (scheduled && scheduled.address !== address)) discardRead();
    if (immediate && scheduled) {
      clearTimeout(scheduled.timer);
      scheduled = null;
    }
    if (reading || scheduled) {
      again = true;
      return;
    }
    const current = { address, controller: new AbortController() };
    requestedAddress = address;
    lineController?.abort();
    reading = current;
    again = false;
    const started = performance.now(),
      sequence = ++readSequence;
    try {
      const data = await molisWorkRequest<AttentionRead>(address, { signal: current.controller.signal });
      if (reading !== current || address !== readAddress()) return;
      lastAttention = data;
      dirtyLine.clear();
      showTasks(data.background_tasks, sequence);
      again ||= data.background_tasks?.updating === true;
      document.dispatchEvent(
        new CustomEvent("molis-work:attention", {
          detail: Object.assign(data, {
            started,
            sequence,
            lineRoute: route("/api/attention"),
            lineItem: document.body.dataset.workLineScope === "project" ? null : currentWorkItemId,
          }),
        }),
      );
      heard = new Date().toISOString();
    } catch (error) {
      if (reading !== current || address !== readAddress()) return;
      // Any other failure keeps what it showed; the next word from the stream reads again.
      if (error && (error as { status?: number }).status === 404 && (error as { code?: string }).code === GONE) {
        gone.add(route("/api/attention"));
        close();
      } else {
        showTasks(null);
        document.dispatchEvent(new CustomEvent("molis-work:attention-unreachable", { detail: { since: heard } }));
      }
    } finally {
      // Let the Host do other work between passive reads. Changes during the read or the next half second share one follow-up.
      if (reading === current) {
        reading = null;
        // A different surface may have been selected while this request was in flight.
        if (address !== readAddress()) void read(true);
        else {
          void patchLine();
          scheduled = {
            address,
            timer: setTimeout(() => {
              scheduled = null;
              if (again) void read();
            }, 500),
          };
        }
      }
    }
  };
  const unreachable = () => {
    if (!lost) {
      lost = true;
      document.dispatchEvent(new CustomEvent("molis-work:attention-unreachable", { detail: { since: heard } }));
    }
  };
  const close = () => {
    stream?.close();
    stream = null;
  };
  const listen = () => {
    if (document.hidden || gone.has(route("/api/attention"))) {
      discardRead();
      return;
    }
    if (stream) {
      void read(true);
      return;
    }
    stream = subscribeShellEvents({
      frame(frame) {
        if (frame.kind === "reset") {
          void read(true);
          for (const slice of lastAttention?.line?.slices ?? [])
            if (slice.revision !== undefined) dirtyLine.add(JSON.stringify([slice.plugin_uuid, slice.partition_id]));
        }
        if (
          frame.kind === "invalidate" &&
          frame.topics.includes("mainline") &&
          (frame.partition_id === null || readerPartition(frame.partition_id)) &&
          (frame.reader_partition_id === undefined || readerPartition(frame.reader_partition_id!))
        ) {
          pendingLine.set(JSON.stringify([frame.plugin_uuid, frame.partition_id]), frame);
          void patchLine();
        }
        // The chooser reads notices and background tasks. Opening its selected project also starts plugins and announces
        // their directory, which only the project work line needs to rediscover.
        if (
          (frame.kind === "attention" || (!home && frame.kind === "directory")) &&
          (home || frame.partition_id === null || frame.partition_id === projectId)
        ) {
          lost = false;
          void read();
        }
      },
      status(state) {
        if (state === "gone") {
          gone.add(route("/api/attention"));
          discardRead();
          close();
        } else if (state === "lost") unreachable();
        else if (state === "open" && lost) {
          lost = false;
          void read(true);
        }
      },
    });
    void read(true);
  };
  document.addEventListener("molis-work:attention-refresh", (event) => {
    if ((event as CustomEvent)?.detail?.reconnected === true) {
      lost = false;
      stream?.reconnect();
    }
    void read(true);
  });
  // A hidden page hears nothing (N54); coming back it connects again, and the stream's first word reads. A page told it is shown
  // while its stream is still open reads once: what changed outside the Host's word (a store a crash left) shows when it is looked at.
  document.addEventListener("visibilitychange", () => listen());
  // The rail reflects the selected plugin for both tab and rail navigation.
  const rail = document.querySelector<HTMLElement>(".plugin-rail-items");
  if (rail)
    new MutationObserver(() => {
      if (readAddress() !== requestedAddress) void read(true);
    }).observe(rail, { subtree: true, attributes: true, attributeFilter: ["aria-current"], childList: true });
  // The chooser reads the new project at once, independent of the shared stream.
  const chooser = document.querySelector<HTMLElement>(".chooser");
  let selected = chooser?.dataset.selected;
  if (chooser)
    new MutationObserver(() => {
      if (selected === chooser.dataset.selected) return;
      selected = chooser.dataset.selected;
      discardRead();
      lineController?.abort();
      pendingLine.clear();
      dirtyLine.clear();
      lastAttention = undefined;
      heard = null;
      listen();
    }).observe(chooser, { attributes: true, attributeFilter: ["data-selected"] });
  listen();
};
