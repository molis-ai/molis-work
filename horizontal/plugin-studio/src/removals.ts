import { withStudioDatabase } from "./drafts.js";
import { partKey, type StudioPart, type StudioRemoved } from "./removed.js";

type Row = { part: string; decided: "agreed" | "kept" | null };

/** What the team asked the person about, and what they said, for one installed version: another one in its place has been agreed to already. */
export class StudioRemovals {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  said(buildUuid: string, content: string): ReadonlyMap<string, StudioRemoved["state"]> {
    const rows = withStudioDatabase(this.home, ({ reader }) => reader.prepare("SELECT part, decided FROM plugin_studio_removals WHERE build_uuid = ? AND content = ?").all(buildUuid, content)) as Row[];
    return new Map(rows.map(({ part, decided }) => [part, decided ?? "asked"]));
  }

  /** Puts these before the person. What they answered stands. */
  ask(buildUuid: string, content: string, parts: readonly StudioPart[], again: boolean, assertCurrent: () => void = () => {}): void {
    withStudioDatabase(this.home, ({ writer }) => {
      assertCurrent();
      const put = writer.prepare(`INSERT INTO plugin_studio_removals (build_uuid, content, part, decided, at) SELECT ?1, ?2, ?3, NULL, ?4
        WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?1) ON CONFLICT(build_uuid, content, part) DO ${again ? "UPDATE SET decided = NULL, at = excluded.at WHERE decided = 'kept'" : "NOTHING"}`);
      for (const part of parts) put.run(buildUuid, content, partKey(part), this.now().toISOString());
    });
  }

  /** The person's answer to what they were asked. */
  decide(buildUuid: string, content: string, parts: readonly StudioPart[], decided: "agreed" | "kept", assertCurrent: () => void = () => {}): void {
    withStudioDatabase(this.home, ({ writer }) => {
      assertCurrent();
      const put = writer.prepare("UPDATE plugin_studio_removals SET decided = ?, at = ? WHERE build_uuid = ? AND content = ? AND part = ?");
      for (const part of parts) put.run(decided, this.now().toISOString(), buildUuid, content, partKey(part));
    });
  }
}
