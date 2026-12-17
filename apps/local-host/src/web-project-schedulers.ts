import type { MolisWorkLocalHost } from "./project-host.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { ResolvedWebBoardOptions } from "./web-types.js";
import type { PeriodicTasks } from "./periodic-tasks.js";

const ROUND_MS = 30_000;
/** How long an open project nobody uses stays open, as the Agent studio keeps its runtime (`STUDIO_IDLE_MS`). */
const PROJECT_IDLE_MS = 10 * 60_000;

/**
 * Periodic idle-sleep pass over open projects (timed wakeups belong to the Home's `DueTimer` in `PartitionPlatformServices`, 113-4):
 * every round checks open unused projects against `idleMs` and puts idle ones to sleep.
 */
export function startWebProjectSchedulers(options: {
  localHost: MolisWorkLocalHost;
  homeDirectory: string;
  withCatalog?: LocalWebCatalogRunner;
  fixture: ResolvedWebBoardOptions | null;
  periodic: PeriodicTasks;
  changed?(databasePath: string): void;
  onError(error: unknown): void;
  /** How long an unused open project stays open; `PROJECT_IDLE_MS` unless a test sets it. */
  idleMs?: number;
}) {
  const { localHost, fixture } = options;
  let stopped = false, stopping: Promise<void> | undefined, sleeping: Promise<void> | undefined;
  type OpenProject = ReturnType<typeof localHost.projects>[number];
  const offerSleep = async (project: OpenProject) => {
    if (fixture || stopped || project.state !== "ready") return;
    const idleMs = options.idleMs ?? PROJECT_IDLE_MS;
    const rest = localHost.projectRest?.(project.storage_key);
    if (rest && (rest.state !== "open" || rest.usedAt === undefined || Date.now() - rest.usedAt < idleMs)) return;
    try { await localHost.sleepIfIdle(project, idleMs); }
    catch (error) { if (!stopped) options.onError(error); }
  };
  const sleepIdle = () => {
    if (sleeping) return sleeping;
    const run = (async () => {
      for (const project of localHost.projects()) {
        if (stopped) return;
        await offerSleep(project);
      }
    })().finally(() => { if (sleeping === run) sleeping = undefined; });
    sleeping = run;
    return run;
  };
  const cancel = options.periodic.every({
    id: "projects.schedules",
    title: { key: "workbench.periodic-tasks.project-schedules" },
    owner: "local-host",
    intervalMs: ROUND_MS,
    run() {
      if (stopped) return;
      return sleepIdle();
    },
  });
  return {
    activeCount: () => (sleeping ? 1 : 0),
    stop: () => stopping ??= (async () => {
      stopped = true;
      cancel();
      await sleeping?.catch(() => undefined);
    })(),
  };
}
