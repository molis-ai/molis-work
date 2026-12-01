import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";

/** A genuinely initialized current Home, without models, SDK records or fabricated runtime configuration. */
export async function restoreFixture(t: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "molis-home-restore-"))), home = join(directory, "home");
  mkdirSync(home, { mode: 0o700 });
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  await host.close();
  mkdirSync(join(home, "plugin-files"), { mode: 0o700 });
  // The creation mode passes through umask, so the fixture sets the exact sample permissions itself (BL-tests-umask).
  writeFileSync(join(home, "plugin-files", "original.bin"), Buffer.from([0, 255, 17, 12, 0]));
  chmodSync(join(home, "plugin-files", "original.bin"), 0o640);
  return { directory, home, root: join(home, "agent-runtime"), snapshot: join(directory, "snapshot") };
}
