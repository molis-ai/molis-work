import { cloudReminder } from "../subscription/reminder.js";
import type { Indicator } from "./dialogs.js";
function initializeIndicator() {
  if (!document.querySelector<HTMLElement>("[data-sync-indicator]")) return;
  const readText = globalThis.t.text,
    control = new AbortController();
  const reminder = cloudReminder(control.signal);
  let pending: AbortController | undefined;
  let again = false, lastCompleted = "";
  const megabytes = (bytes: number) => globalThis.numberArg(Number((bytes / 1e6).toFixed(1)), "decimal");
  const paint = (phase: string, label: string, detail?: string) => {
    for (const el of document.querySelectorAll<HTMLElement>("[data-sync-indicator]")) {
      el.hidden = false;
      el.dataset.syncPhase = phase;
      el.querySelector<HTMLElement>("[data-sync-indicator-label]")!.textContent = label;
      el.title = readText("workbench.sync-indicator.view-synchronization-details") + " · " + (detail || label);
    }
  };
  const waiting = (phase: string, label: string) => paint(phase, label, lastCompleted ? label + " · " + lastCompleted : label);
  const offline = () => {
    pending?.abort();
    pending = undefined;
    again = false;
    waiting("offline", readText("workbench.sync-indicator.offline"));
  };
  const load = async () => {
    if (control.signal.aborted || document.hidden) return;
    if (!navigator.onLine) return offline();
    if (pending) {
      again = true;
      return;
    }
    const read = new AbortController();
    pending = read;
    again = false;
    try {
      const value = await molisWorkRequest<Indicator>("/api/sync?view=indicator", {
        signal: read.signal,
        fallback: readText("workbench.sync-indicator.sync-temporarily-unavailable"),
      });
      if (read.signal.aborted || document.hidden) return;
      if (!navigator.onLine) return offline();
      lastCompleted = value.available && value.lastSuccess
        ? readText("workbench.sync-indicator.last-completed", {
            time: { kind: "date", at: value.lastSuccess, style: "datetime-with-seconds" },
          })
        : "";
      reminder(value.available && !value.expired ? value.spaceId : undefined);
      if (value.expired === true) {
        paint(
          "paused",
          readText("workbench.sync-indicator.paused"),
          readText("workbench.sync-indicator.paused-sign-in"),
        );
        return;
      }
      if (!value.available) {
        document.querySelectorAll<HTMLElement>("[data-sync-indicator]").forEach((el) => (el.hidden = true));
        return;
      }
      const running = value.running === true,
        p = value.progress,
        tx = value.transfer;
      const state = running
        ? ["syncing", readText("workbench.sync-indicator.syncing")]
        : p.unavailable
          ? ["failed", readText("workbench.sync-indicator.sync-temporarily-unavailable")]
          : p.conflicts
            ? ["conflict", readText("workbench.sync-indicator.sync-conflict")]
            : p.failures || value.error
              ? ["failed", readText("workbench.sync-indicator.sync-not-complete")]
              : p.waiting
                ? ["waiting", readText("workbench.sync-indicator.waiting-linked-assets")]
                : p.pending
                  ? ["pending", readText("workbench.sync-indicator.waiting-sync")]
                  : p.complete
                    ? ["complete", readText("workbench.sync-indicator.synced-last-check")]
                    : ["idle", readText("workbench.sync-indicator.sync-has-not-started")];
      const xfer =
        running && tx && tx.total > 0
          ? readText("workbench.sync-indicator.syncing-progress", {
              done: megabytes(tx.done),
              total: megabytes(tx.total),
            })
          : "";
      paint(state[0], state[1], value.error || xfer || lastCompleted);
    } catch {
      if (read.signal.aborted || document.hidden) return;
      if (!navigator.onLine) return offline();
      waiting("failed", readText("workbench.sync-indicator.sync-temporarily-unavailable"));
    } finally {
      if (pending === read) {
        pending = undefined;
        if (again) void load();
      }
    }
  };
  // The Home says when the sync status changed (a cycle started or ended, bytes moved, a local change waits, a setting was saved):
  // one platform frame on the shell's event stream, and the indicator reads it again. Nothing is polled.
  let lost = false;
  const stream = globalThis.molisWorkSubscribeShellEvents?.({
    frame(frame) {
      if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "sync")) void load();
    },
    status(state) {
      if (state === "lost") lost = true;
      else if (state === "open" && lost) {
        lost = false;
        void load();
      }
    },
  });
  window.addEventListener("online", () => {
    waiting("loading", readText("workbench.settings-sync.loading"));
    void load();
  }, { signal: control.signal });
  window.addEventListener("offline", offline, { signal: control.signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden) void load();
    },
    { signal: control.signal },
  );
  window.addEventListener(
    "pagehide",
    () => {
      control.abort();
      pending?.abort();
      stream?.close();
    },
    { once: true },
  );
  void load();
}

// The account menu creates the sync row on DOMContentLoaded when the shell runs during parsing.
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initializeIndicator, { once: true });
else initializeIndicator();
