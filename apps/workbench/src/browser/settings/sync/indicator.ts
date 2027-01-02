import { cloudReminder } from "../subscription/reminder.js";
import type { Indicator } from "./dialogs.js";
function initializeIndicator() {
  if (!document.querySelector<HTMLElement>("[data-sync-indicator]")) return;
  const readText = globalThis.t.text,
    control = new AbortController();
  const reminder = cloudReminder(control.signal);
  let busy = false,
    again = false,
    running = false;
  const megabytes = (bytes: number) => globalThis.numberArg(Number((bytes / 1e6).toFixed(1)), "decimal");
  const paint = (phase: string, label: string, detail?: string) => {
    for (const el of document.querySelectorAll<HTMLElement>("[data-sync-indicator]")) {
      el.hidden = false;
      el.dataset.syncPhase = phase;
      el.querySelector<HTMLElement>("[data-sync-indicator-label]")!.textContent = label;
      el.title = readText("workbench.sync-indicator.view-synchronization-details") + " · " + (detail || label);
    }
  };
  const load = async () => {
    if (control.signal.aborted || document.hidden) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    again = false;
    try {
      if (!navigator.onLine) {
        running = false;
        paint("offline", readText("workbench.sync-indicator.offline"));
        return;
      }
      const value = await molisWorkRequest<Indicator>("/api/sync?view=indicator", {
        signal: control.signal,
        fallback: readText("workbench.sync-indicator.sync-temporarily-unavailable"),
      });
      if (control.signal.aborted || document.hidden) return;
      reminder(value.available && !value.expired ? value.spaceId : undefined);
      const available = Boolean(value.available) || value.expired === true;
      running = value?.running === true;
      if (value.expired === true) {
        paint(
          "paused",
          readText("workbench.sync-indicator.paused"),
          readText("workbench.sync-indicator.paused-sign-in"),
        );
        return;
      }
      if (!available) {
        document.querySelectorAll<HTMLElement>("[data-sync-indicator]").forEach((el) => (el.hidden = true));
        return;
      }
      const p = value.progress,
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
      paint(
        state[0],
        state[1],
        value.error ||
          xfer ||
          (value.lastSuccess
            ? readText("workbench.sync-indicator.last-completed", {
                time: { kind: "date", at: value.lastSuccess, style: "datetime-with-seconds" },
              })
            : ""),
      );
    } catch {
      running = false;
      if (!control.signal.aborted)
        paint(
          navigator.onLine ? "failed" : "offline",
          navigator.onLine
            ? readText("workbench.sync-indicator.sync-temporarily-unavailable")
            : readText("workbench.sync-indicator.offline"),
        );
    } finally {
      busy = false;
      if (again) void load();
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
  window.addEventListener("online", load, { signal: control.signal });
  window.addEventListener("offline", () => paint("offline", readText("workbench.sync-indicator.offline")), {
    signal: control.signal,
  });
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
      stream?.close();
    },
    { once: true },
  );
  void load();
}

// The account menu creates the sync row on DOMContentLoaded when the shell runs during parsing.
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initializeIndicator, { once: true });
else initializeIndicator();
