import type { MemoryKept, MemoryKeptHere, MemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";
import { conversationPath } from "./open.js";

/**
 * What the night added, and what was drawn from a call of a plugin's, for the Assistant's page. It is asked for once the latest answer is there to be read, as a plugin's page does (`mountNoted`): the
 * service tells it under the first answer it is asked for, and nowhere else.
 */
export function nightLine({ drawn, signal }: { /** There is something to draw now. */ drawn(): void; signal: AbortSignal }) {
  let at = "", kept: MemoryKept[] = [], asking = 0;
  let about: { session: MemorySessionTarget; since: string } | undefined;
  const read = async (): Promise<void> => {
    if (!about) return;
    const mine = ++asking, found = await molisWorkRequest<MemoryKeptHere>(conversationPath(about.session, "kept", about.since), { signal });
    if (mine !== asking || signal.aborted) return;
    kept = found.kept.filter(one => one.away);
    drawn();
  };
  return {
    kept: (): readonly MemoryKept[] => kept,
    reload: read,
    /** The latest answer, and since when it counts; asked for when it is another than before. */
    under(session: MemorySessionTarget, since: string): readonly MemoryKept[] {
      const next = `${session.id} ${since}`;
      if (next !== at) { at = next; about = { session, since }; kept = []; void read().catch(() => { if (at === next) at = ""; }); }
      return kept;
    },
  };
}
