import { type ActionSubject, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { NOTIFICATION_LATER_CHANGED, type NotificationPutOff, type PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { WAITING_ASKED as ASKED, waitingMark } from "@molis-ai/molis-work-contracts/services/work-line";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { backAt } from "../../notification-parts.js";
import { renderLaterGroup } from "../../work-line-parts.js";
import { loadNotifications } from "./loader.js";

/**
 * Something that waits, how it stands now and its name: what is put off stays so while it stands the same. With it goes what was told about
 * the answers it asks for (`asks`) and about the tasks behind it (`also`).
 */
export interface Waiting { readonly subject: ActionSubject; readonly mark: string; readonly title: string; readonly asks: readonly string[]; readonly also: readonly string[] }

type Behind = Pick<BackgroundTaskRow, "subject" | "updated_at"> & { readonly decisions: readonly { readonly id: string }[] };
/**
 * How something stands is what the tasks behind it ask, so it is the same whether this page shows it as an event or as a task: the answers
 * they wait for, and for one that waits without naming any, when it last moved. With no task behind it, it is what its owner says of it.
 */
export function waitingOf(subject: ActionSubject, title: string, behind: readonly Behind[], said: readonly string[] = []): Waiting {
  return { subject, title, asks: behind.flatMap(task => task.decisions.map(one => one.id)), also: behind.map(task => task.subject.id), mark: waitingMark(behind, said) };
}

/**
 * What the person put off from the stack (125-3a). It is out of the stack and its number until its time, until it stands otherwise
 * than when it was put off, or until they take it back; the Host keeps it, and says so with every read of what waits.
 */
export function createPutOffs(request: UiRequest, waiting: () => Waiting[], changed: () => void, again: () => void) {
  let off: readonly NotificationPutOff[] = [], taken: unknown, changedAt = -1, sending = 0;
  const heldBy = ({ subject, mark }: Pick<Waiting, "subject" | "mark">) => off.find(one => one.object_id === subject.id && one.mark === mark);
  const here = () => document.body.dataset.projectId || PERSONAL_SPACE_PROJECT_ID;
  const send = (object_id: string, until: string | null, with_?: Pick<Waiting, "mark" | "asks" | "also">) => { sending++; return request("/api/notifications", { body: { until, object_id, partition_id: here(), ...with_ } })
    .finally(() => { sending--; changedAt = performance.now(); }).then(again); };
  /** `put`: until when, and how it stood then; null takes it back. */
  const keep = (id: string, put: { readonly until: string; readonly one: Waiting } | null) => {
    const before = off;
    off = [...off.filter(other => other.object_id !== id), ...(put ? [{ partition_id: here(), object_id: id, mark: put.one.mark, until: put.until }] : [])];
    changed();
    void send(id, put?.until ?? null, put ? { mark: put.one.mark, asks: put.one.asks, also: put.one.also } : undefined).catch(failure => { off = before; changed(); request.toast?.(document.querySelector("[data-toast]") as never, failure); });
  };
  const set = (one: Waiting, until: string) => keep(one.subject.id, { until, one });
  let releasing = false;
  return {
    has: (one: Pick<Waiting, "subject" | "mark">) => heldBy(one) !== undefined,
    /** True when what is put off is not what it was. A read asked for before the last change tells how it was before it. */
    take(read: PersonNotifications | null | undefined, started = 0): boolean {
      if (!read || read === taken) return false;
      taken = read;
      const put = read.put_off.filter(one => one.partition_id === here());
      // While a change is on its way no read can tell how it is after it.
      if (sending || started < changedAt || JSON.stringify(put) === JSON.stringify(off)) return false;
      off = put; return true;
    },
    /**
     * What stands otherwise than when it was put off is back here; the Host brings back what was told about it too. With `whole`, every
     * task that asks in this space is here: one that asks no more has been dealt with, and when it asks again that is something new.
     * A task that could not be read this time (`unread`, by id) says nothing: what was put off for it stays so.
     */
    release(whole: boolean, unread: readonly string[]): void {
      const now = new Map(waiting().map(one => [one.subject.id, one.mark])), silent = (mark: string) => unread.some(id => mark.includes(JSON.stringify(id)));
      const held = releasing ? undefined : off.find(one => !silent(one.mark) && (now.has(one.object_id) ? now.get(one.object_id) !== one.mark : whole && one.mark.startsWith(ASKED)));
      if (!held) return;
      releasing = true;
      void send(held.object_id, null).catch(() => { /* It is asked again with the next read. */ }).finally(() => { releasing = false; });
    },
    all: () => off,
    put: set,
    /** `inPlace`: the choices stand in `within` itself, not in a menu over it. `put`: a time was chosen. */
    later: (one: Waiting, inPlace = false) => (from: HTMLElement, within: HTMLElement, closed: () => void, put?: () => void) => loadNotifications().then(
      program => from.isConnected ? program.openWaitingLater(from, within, until => { put?.(); set(one, until); }, closed, inPlace) : undefined,
      failure => { request.toast?.(document.querySelector("[data-toast]") as never, failure); return undefined; }),
    rows: () => renderLaterGroup(waiting().flatMap(one => { const held = heldBy(one); return held ? [{ id: one.subject.id, title: one.title, when: held.until === NOTIFICATION_LATER_CHANGED ? t.text("workbench.notification.later-changed") : backAt(held.until) }] : []; })),
    back(id: string) { if (off.some(one => one.object_id === id)) keep(id, null); },
  };
}
