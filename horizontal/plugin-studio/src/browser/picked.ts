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
  let mine: string | null = null, last: Promise<unknown> = Promise.resolve();
  /** One after the other, as they were said. */
  const put = (work: () => Promise<unknown>) => { last = last.then(work).catch(() => { /* Only what it is tried with after the page is loaded again. */ }); };
  /** Only in the place of this window's own word: another window that is on a copy would be on what is really theirs as it is loaded again. */
  const instead = (text: string | null) => { const was = mine; put(() => drafts.compareAndSwap(key, was, text)); mine = text; };
  return {
    async read() {
      try {
        mine = await drafts.read(key);
        const on = mine === null ? null : JSON.parse(mine) as OnData | null;
        if (on?.kind === "own" || on?.kind === "start" || on?.kind === "space" && typeof on.space === "string" && typeof on.name === "string") return on;
      } catch { /* As where there is none. */ }
      return { kind: "start" };
    },
    write(on) {
      const text = JSON.stringify(on);
      if (on.kind === "own") instead(text);
      // What was said before goes first: left there because this could not be written, it would lead back to what is really theirs.
      else { put(async () => { await drafts.write(key, null); await drafts.write(key, text); }); mine = text; }
    },
    left() { if (mine !== own) instead(null); },
    forget() { put(() => drafts.write(key, null)); },
  };
}
