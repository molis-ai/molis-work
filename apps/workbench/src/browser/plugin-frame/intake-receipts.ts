import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FrameDown, FrameScope } from "./types.js";

/** A receipt is a pointer, never authority to read the object. Only the parent sees the target. */
export interface IntakeReceipt {
  readonly previous: ActionSubject | undefined;
  remember(subject: ActionSubject): () => void;
}
interface Row { intake: string; source: string; kind: string; id: string }
export interface FrameStoragePeer {
  port: MessagePort;
  intakeRows?: Row[];
}

function read(key: string): Row[] {
  try {
    const values: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (Array.isArray(values)) return values.filter(row => row && typeof row.intake === "string"
      && typeof row.source === "string" && typeof row.kind === "string" && typeof row.id === "string" && row.kind && row.id);
  } catch { /* A window without storage still keeps receipts while its frames are open. */ }
  return [];
}

/** Share the host's existing installation and project peers, outside the frame's writable storage prefix. */
export function intakeReceipts(storageScope: string, peer: FrameStoragePeer, peers: () => ReadonlySet<FrameStoragePeer> | undefined) {
  const key = "molis-work-intakes:" + storageScope;
  // The active peer set can change between a write, its reply and a later undo.
  function current(): Row[] {
    for (const frame of peers() ?? []) if (frame.intakeRows) return frame.intakeRows;
    return read(key);
  }
  function send(frame: FrameStoragePeer, rows: Row[]) {
    frame.intakeRows = rows;
    frame.port.postMessage({ type: "context-receipts", rows: rows.map(({ intake, source }) => ({ intake, source })) } satisfies FrameDown);
  }
  peer.intakeRows = current();
  if (peer.intakeRows.length) send(peer, peer.intakeRows);
  function change(update: (rows: Row[]) => Row[]) {
    const rows = update(current());
    try {
      if (rows.length) sessionStorage.setItem(key, JSON.stringify(rows));
      else sessionStorage.removeItem(key);
    } catch { /* Storage is optional. */ }
    for (const frame of peers() ?? []) send(frame, rows);
  }
  return (intake: string, source: string): IntakeReceipt => {
    const same = (row: Row) => row.intake === intake && row.source === source;
    return {
      get previous() {
        const existing = current().find(same);
        return existing && { kind: existing.kind, id: existing.id };
      },
      remember({ kind, id }) {
        change(rows => [...rows.filter(row => !same(row)), { intake, source, kind, id }]);
        return () => change(rows => rows.filter(row => !same(row) || row.kind !== kind || row.id !== id));
      },
    };
  };
}

/** A plugin opts in by supplying the two localised labels. Its detail view may be re-rendered on return. */
export function showIntakeReceipts(scope: FrameScope, port: MessagePort) {
  let watch: MutationObserver | undefined;
  scope.own(() => watch?.disconnect());
  port.addEventListener("message", ({ data }: MessageEvent<FrameDown>) => {
    if (data.type !== "context-receipts" || !scope.alive) return;
    watch?.disconnect();
    const paint = () => {
      for (const button of document.querySelectorAll<HTMLElement>("[data-context-intake]")) {
        const done = data.rows.some(row => row.intake === button.dataset.contextIntake && row.source === button.dataset.contextId);
        const make = button.querySelector<HTMLElement>("[data-context-create]"), open = button.querySelector<HTMLElement>("[data-context-created]");
        if (make && open) { make.hidden = done; open.hidden = !done; }
      }
    };
    paint();
    if (data.rows.length) {
      watch = new MutationObserver(paint);
      watch.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-context-id", "data-context-intake"] });
    }
  });
}
