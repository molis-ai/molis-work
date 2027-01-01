import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import type { OnData } from "./views.js";

/** Where the page keeps what the person picked to try a draft with, for when it is loaded again. */
export interface KeptData {
  /** The start data too where nothing can be read: what is really theirs stands there only as said. */
  read(): Promise<OnData>;
  write(on: OnData): void;
  /** They went on to something else here: the next time they open the draft, it is what they use. */
  left(): void;
  /** The draft is gone. */
  forget(): void;
}

/** Each draft has a place of its own, and all windows that have the draft open share it. */
export function keptData(drafts: UiPageDrafts, build_uuid: string): KeptData {
  const key = `studio-data:${build_uuid}`, own = JSON.stringify({ kind: "own" } satisfies OnData);
  let mine: string | null = null;
  const put = (work: Promise<unknown>) => { void work.catch(() => { /* Only what it is tried with after the page is loaded again. */ }); };
  /** Only in the place of this window's own word: another window that is on a copy would be on what is really theirs as it is loaded again. */
  const instead = (text: string | null) => { put(drafts.compareAndSwap(key, mine, text)); mine = text; };
  return {
    async read() {
      try {
        mine = await drafts.read(key);
        if (mine !== null) return JSON.parse(mine) as OnData;
      } catch { /* As where there is none. */ }
      return { kind: "start" };
    },
    write(on) {
      const text = JSON.stringify(on);
      if (on.kind === "own") instead(text);
      else { put(drafts.write(key, text)); mine = text; }
    },
    left() { if (mine !== own) instead(null); },
    forget() { put(drafts.write(key, null)); },
  };
}
