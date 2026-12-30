import { rmSync } from "node:fs";

/**
 * For a test file, or a fixture, that reaches the default Home: `import "./fixtures/own-home.js"`. A file run on its own with `node --test` then
 * gets the Home, secret store and service address `scripts/run-tests.mjs` gives each file. Where a Home is already set nothing changes.
 * The modules imported beside this one may run before the Home is set, so none of them may ask for it while it loads.
 */
if (!process.env.MOLIS_WORK_HOME) {
  const { prepareIsolatedTestEnv } = await import("../../scripts/ci-linux-probe/run.mjs");
  const { temporary, env } = await prepareIsolatedTestEnv();
  process.once("exit", () => rmSync(temporary, { recursive: true, force: true }));
  for (const name of ["NODE_ENV", "TMPDIR", "MOLIS_WORK_HOME", "MOLIS_WORK_WEB_URL", "MOLIS_WORK_SECRET_BACKEND", "MOLIS_WORK_ENCRYPTION_KEY", "MOLIS_WORK_TEST_OUTPUT", "MOLIS_WORK_SLOT_DIR"] as const) {
    if (env[name] !== undefined) process.env[name] = env[name];
  }
}
