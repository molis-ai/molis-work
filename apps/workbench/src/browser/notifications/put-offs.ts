import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { NOTIFICATION_LATER_CHANGED, type NotificationPutOff, type PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { backAt } from "../../notification-parts.js";
import { renderLaterGroup } from "../../work-line-parts.js";
import { loadNotifications } from "./loader.js";

/** Something that waits, how it stands now, its name and the answers it asks for: what is put off stays so while it stands the same. */
export interface Waiting { readonly subject: ActionSubject; readonly mark: string; readonly title: string; readonly asks: readonly string[] }

/**
 * What the person put off from the stack (125-3a). It is out of the stack and its number until its time, until it stands otherwise
 * than when it was put off, or until they take it back; the Host keeps it, and says so with every read of what waits.
 */
export function createPutOffs(request: UiRequest, waiting: () => Waiting[], changed: () => void, again: () => void) {
  let off: readonly NotificationPutOff[] = [], taken: unknown, changedAt = -1;
  const heldBy = ({ subject, mark }: Pick<Waiting, "subject" | "mark">) => off.find(one => one.object_id === subject.id && one.mark === mark);
  const set = (one: Waiting, until: string | null) => {
    const before = off, partition_id = document.body.dataset.projectId || null;
    off = [...off.filter(other => other.object_id !== one.subject.id), ...(until === null ? [] : [{ object_id: one.subject.id, mark: one.mark, until }])];
    changed();
    void request("/api/notifications", { body: { until, object_id: one.subject.id, partition_id, mark: one.mark, asks: one.asks } }).then(() => { changedAt = performance.now(); again(); },
      failure => { off = before; changed(); request.toast?.(document.querySelector("[data-toast]") as never, failure); });
  };
  return {
    has: (one: Pick<Waiting, "subject" | "mark">) => heldBy(one) !== undefined,
    /** True when what is put off is not what it was. A read asked for before the last change tells how it was before it. */
    take(read: PersonNotifications | null | undefined, started = 0): boolean {
      if (!read || read === taken) return false;
      taken = read;
      if (started < changedAt || JSON.stringify(read.put_off) === JSON.stringify(off)) return false;
      off = read.put_off; return true;
    },
    later: (one: Waiting) => (from: HTMLElement, within: HTMLElement, closed: () => void) => loadNotifications().then(
      program => from.isConnected ? program.openWaitingLater(from, within, until => set(one, until), closed) : undefined,
      failure => { request.toast?.(document.querySelector("[data-toast]") as never, failure); return undefined; }),
    rows: () => renderLaterGroup(waiting().flatMap(one => { const held = heldBy(one); return held ? [{ id: one.subject.id, title: one.title, when: held.until === NOTIFICATION_LATER_CHANGED ? t.text("workbench.notification.later-changed") : backAt(held.until) }] : []; })),
    back(id: string) { const one = waiting().find(each => each.subject.id === id && heldBy(each)); if (one) set(one, null); },
  };
}
