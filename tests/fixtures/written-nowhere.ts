import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A value an input named for itself (an identity, a session, a project, a trust tier) and the Host dropped before the handler (batch 113
 * W1-b) is written nowhere: no file under `root` holds its bytes, the SQLite write-ahead logs included. Pass a value distinctive enough
 * that nothing else could contain it.
 */
export function assertWrittenNowhere(root: string, value: string, label = value): void {
  const needle = Buffer.from(value, "utf8");
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && readFileSync(path).includes(needle)) found.push(path.slice(root.length + 1));
    }
  };
  walk(root);
  assert.deepEqual(found, [], `${label}: the dropped value was written to the Home`);
}
