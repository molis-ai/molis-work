import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

/**
 * The person's shell for one test: the machine's plainest, started without the login files of whoever runs the test, so none of them decides
 * what the terminal prints. HOME stays as it is: other owners (the system key store) read it.
 */
export async function plainShell(t: TestContext): Promise<void> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "plain-shell-"))), shell = join(folder, "sh"), kept = process.env.SHELL;
  await writeFile(shell, "#!/bin/sh\nunset ENV\nPS1='$ ' exec /bin/sh\n", { mode: 0o700 });
  process.env.SHELL = shell;
  t.after(async () => { if (kept === undefined) delete process.env.SHELL; else process.env.SHELL = kept; await rm(folder, { recursive: true, force: true }); });
}
