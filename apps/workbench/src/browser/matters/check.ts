import { type RelationsCheckResult, RELATIONS_COMPARING } from "@molis-ai/molis-work-contracts/services/relations";
import { listArg, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MatterCheckView } from "../../matters-parts.js";
import { dayWords, sentences } from "../../matters-words.js";
import { itemName } from "./model.js";
import type { MattersHost } from "./ports.js";
import type { AwayMatters } from "./away.js";
import type { createRelationReader } from "./relations.js";
import { toastFailure } from "../browser-utils.js";

/** Another button stands where the last press was: a second one on its way was not meant for it, and this one costs something. */
const CALM_MS = 600;
/** 「检查事项关联」 (122-3 ⑥): the person has an assistant read what is in their matters and compare it. The page says which one it is at, and what came of it. */
export function createMatterCheck(host: MattersHost, relations: ReturnType<typeof createRelationReader>, away: Pick<AwayMatters, "count" | "joinedBy" | "nameOf">, changed: () => void) {
  let going: { readonly stop: AbortController; at: string; index: number; of: number } | undefined, done: { readonly at: string; readonly result: RelationsCheckResult } | undefined, turned = 0;
  /** What the check reads: a matter its own plugin calls done is not among them. */
  const open = () => { const { mainline, counts } = host.view.read(); return mainline.groups.reduce((sum, group) => sum + group.items.filter(item => !counts.done?.includes(item.item_id)).length, 0); };
  const again = { do: "check", label: t.text("workbench.matters.check-again") } as const;
  const listed = (titles: readonly string[]) => titles.length > 3 ? t.text("workbench.matters.across-count", { n: titles.length }) : listArg(titles.map(title => t.text("workbench.matters.away-title", { title })));
  /** In the personal space the open projects joined to it are read as well, and those that are not open are left. */
  const about = (): Pick<MatterCheckView, "words" | "more" | "action"> => {
    const live = away.joinedBy(true), asleep = away.joinedBy(false);
    // Nothing that is open to hold against anything else: then only why is said.
    if (open() < 2 && live.length + Math.min(1, open()) < 2) return { words: t.text("workbench.matters.across-left", { projects: listed(asleep) }).trimStart() };
    return { words: live.length ? t.text("workbench.matters.across-about", { projects: listed(live) }) : t.text("workbench.matters.check-about", { n: open() }), ...(asleep.length ? { more: t.text("workbench.matters.across-left", { projects: listed(asleep) }).trimStart() } : {}), action: { do: "check", label: t.text("workbench.matters.check-run") } };
  };
  const nameOf = (id: string): string => { const its = away.nameOf(id); return its ? t.text("workbench.matters.across-named", { project: its.project, name: its.title }) : host.view.read().mainline.items.some(item => item.item_id === id) ? itemName(host.view.read(), id) : ""; };
  return {
    /** One matter has nothing to be compared with. */
    any: () => going !== undefined || open() > 1 || away.count() + Math.min(1, open()) > 1,
    going: () => going !== undefined,
    /** The matter that is read now. */
    at: (): string | undefined => going && going.at !== RELATIONS_COMPARING ? going.at || undefined : undefined,
    view(): MatterCheckView {
      if (going) {
        const stop = { do: "stop", label: t.text("workbench.matters.check-stop") } as const;
        return going.at === RELATIONS_COMPARING ? { state: "going", words: t.text("workbench.matters.check-comparing", { n: going.of }), action: stop }
          : going.at && !nameOf(going.at) ? { state: "going", words: t.text("workbench.matters.across-reading", { at: going.index, n: going.of }), action: stop }
          : going.at ? { state: "going", words: t.text("workbench.matters.check-reading", { at: going.index, n: going.of }), name: nameOf(going.at), action: stop } : { state: "going", words: t.text("workbench.matters.check-starting"), action: stop };
      }
      if (!done) return { state: "idle", ...about() };
      const { at, result: { checked, compared, found, unread, asleep = [], refused = [], withheld = [] } } = done, said = { when: dayWords(at), n: checked }, known = host.view.read();
      const named = unread.flatMap(({ item_id, project, title = known.resolved[item_id]?.state === "ok" ? itemName(known, item_id) : undefined }) => title === undefined ? [] : [project ? t.text("workbench.matters.across-named", { project: project.title, name: title }) : t.text("workbench.matters.read-in", { thing: title })]);
      const left = sentences([...(asleep.length ? [t.text("workbench.matters.across-asleep-then", { projects: listed(asleep.map(({ title }) => title)) })] : []), ...(refused.length ? [t.text("workbench.matters.across-refused", { projects: listed(refused.map(({ title }) => title)) })] : []), ...(withheld.length ? [t.text("workbench.matters.across-withheld", { projects: listed(withheld.map(({ title }) => title)) })] : [])]);
      // One whose name the page cannot read either is only counted.
      const names = listArg([...named, ...(named.length < unread.length ? [t.text("workbench.matters.check-unread-n", { n: unread.length - named.length })] : [])]);
      // What it found may be answered by now: then only that it was done is still so.
      const stands = found > 0 && (relations.read().found?.relations.some(({ read, state }) => read && state === "open") ?? false);
      const words = unread.length ? stands ? t.text("workbench.matters.check-found-unread", { ...said, found, names }) : t.text("workbench.matters.check-unread", { ...said, names })
        : !compared ? t.text("workbench.matters.check-nothing", said) : stands ? t.text("workbench.matters.check-found", { ...said, found }) : found ? t.text("workbench.matters.check-done", said) : t.text("workbench.matters.check-none", said);
      return { state: "done", words, ...(left ? { more: left } : {}), action: again };
    },
    async run(): Promise<void> {
      if (going || performance.now() - turned < CALM_MS) return;
      const mine = going = { stop: new AbortController(), at: "", index: 0, of: open() };
      changed();
      try {
        const result = await host.stream<RelationsCheckResult>("/api/mainline/relations/check", mine.stop.signal, ({ stage, progress }) => {
          if (going !== mine) return;
          // Of n matters the first is told as 1/(n+1), and so on.
          if (stage !== RELATIONS_COMPARING) { if (!mine.index) mine.of = Math.max(1, Math.round(1 / progress) - 1); mine.index += 1; }
          mine.at = stage; changed();
        });
        await relations.fresh();
        done = { at: new Date().toISOString(), result };
      } catch (error) { if (!mine.stop.signal.aborted) toastFailure(error); }
      finally { if (going === mine) { going = undefined; turned = performance.now(); changed(); } }
    },
    stop(): void { going?.stop.abort(); },
  };
}
