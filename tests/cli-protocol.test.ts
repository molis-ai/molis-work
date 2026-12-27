import "./fixtures/own-home.js";
import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createStandaloneProject } from "./fixtures/standalone-project.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorFromResponse } from "@molis-ai/molis-work-plugin-sdk";
import { runLocalCli } from "@molis-ai/molis-work-app-local-host";
import {
  cliFlagValue, createMolisWorkLocalHost, dispatchCli, printCliLine, readCliJsonPayload, runV1Cli, withCliText, type CliCommandPorts,
  type CliTextFn,
} from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";

async function captureCli(operation: () => Promise<number>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => { lines.push(values.map(String).join(" ")); };
  try {
    assert.equal(await operation(), 0);
    return lines;
  } finally {
    console.log = original;
  }
}

test("RAC-112: plugin dispatch keeps successful arguments and catches synchronous and asynchronous failures", async t => {
  const errors: string[] = [];
  const output: string[] = [];
  t.mock.method(console, "error", (message: string) => { errors.push(message); });
  t.mock.method(console, "log", (message: string) => { output.push(message); });
  const unused = async () => assert.fail("a plugin command must not invoke a different port");
  const ports: CliCommandPorts = { home: unused, plugin: unused, install: unused, service: unused, uninstall: unused, v1: unused };
  const calls: string[][] = [];
  ports.plugin = async args => { calls.push(args); printCliLine("plugin result"); return 7; };
  assert.equal(await dispatchCli(["plugin", "list", "--json"], ports), 7);
  assert.deepEqual(calls, [["list", "--json"]]);
  assert.deepEqual(output, ["plugin result"]);
  assert.deepEqual(errors, []);

  // The error line is the caller's catalog sentence (Local Host passes the Workbench's), filled with the failure.
  const say: CliTextFn = (key, values) => `${key}: ${values?.message ?? ""}`;
  const command = "unknown-" + "🐎".repeat(250);
  const seen: unknown[] = [];
  assert.equal(await withCliText((key, values) => {
    seen.push([key, values?.command ?? values?.message]); return key;
  }, () => dispatchCli([command], ports)), 1);
  assert.deepEqual(seen, [["workbench.cli.unknown-command", command], ["workbench.cli.error-prefix", "workbench.cli.unknown-command"]]);
  assert.deepEqual(errors.splice(0), ["workbench.cli.error-prefix"]);

  ports.plugin = () => { throw new Error("sync failure"); };
  assert.equal(await withCliText(say, () => dispatchCli(["plugin", "list"], ports)), 1);
  assert.deepEqual(errors.splice(0), ["workbench.cli.error-prefix: common.error.internal: "]);

  const pending = Promise.withResolvers<number>();
  ports.plugin = () => pending.promise;
  const dispatched = withCliText(say, () => dispatchCli(["plugin", "install"], ports));
  pending.reject(new Error("async failure"));
  assert.equal(await dispatched, 1);
  assert.deepEqual(errors, ["workbench.cli.error-prefix: common.error.internal: "]);
});

test("CLI error sanitization never leaks raw OS paths, renders forwarded plugin words, guards non-platform keys, and covers uninstall", async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => { errors.push(message); });
  const unused = async () => assert.fail("unexpected port");
  const ports: CliCommandPorts = { home: unused, plugin: unused, install: unused, service: unused, uninstall: unused, v1: unused };
  const keysSeen: string[] = [];
  const say: CliTextFn = (key, values) => {
    keysSeen.push(key);
    return values?.message !== undefined ? `${key}:${values.message}` : `[${key}]`;
  };

  // 1. Raw OS errors (ENOENT or non-Home-entry EACCES even with forged text_key) must never leak to stderr; fall back to common.error.internal.
  ports.plugin = () => { throw Object.assign(new Error("ENOENT: no such file or directory, open '/Users/alice/.secret/token.json'"), { code: "ENOENT" }); };
  assert.equal(await withCliText(say, () => dispatchCli(["plugin", "list"], ports)), 1);
  assert.deepEqual(errors.splice(0), ["workbench.cli.error-prefix:[common.error.internal]"]);
  assert.equal(keysSeen.includes("ENOENT"), false);

  ports.plugin = () => {
    throw Object.assign(new Error("EACCES: permission denied, open '/Users/alice/.secret/key'"), {
      code: "EACCES",
      text_key: "workbench.storage.error.folder-permission",
      text_args: { path: "/Users/alice/.secret/key" },
    });
  };
  assert.equal(await withCliText(say, () => dispatchCli(["plugin", "list"], ports)), 1);
  assert.deepEqual(errors.splice(0), ["workbench.cli.error-prefix:[common.error.internal]"]);

  // 2. Forwarded Host response carrying localized plugin dictionary words renders those words directly via responseWords.
  keysSeen.length = 0;
  ports.plugin = () => {
    throw actionErrorFromResponse(404, { code: "todo.not_found", text_key: "todo.error.not-found", error: "找不到这件待办" });
  };
  assert.equal(await withCliText(say, () => dispatchCli(["plugin", "list"], ports)), 1);
  assert.deepEqual(errors.splice(0), ["workbench.cli.error-prefix:找不到这件待办"]);
  assert.deepEqual(keysSeen, ["workbench.cli.error-prefix"], "forwarded response words skip cliText lookup for foreign plugin keys");

  // 3. Local ActionError naming a non-platform plugin text_key never passes that key to cliText; falls back to its kind's shared key.
  keysSeen.length = 0;
  ports.plugin = () => {
    throw new ActionError("todo.not_found", "raw debug message", { kind: "not_found", text_key: "todo.error.not-found" });
  };
  assert.equal(await withCliText(say, () => dispatchCli(["plugin", "list"], ports)), 1);
  assert.deepEqual(errors.splice(0), ["workbench.cli.error-prefix:[common.error.not-found]"]);
  assert.deepEqual(keysSeen, ["common.error.not-found", "workbench.cli.error-prefix"]);

  // 4. Platform text_key renders via cliText with its args.
  keysSeen.length = 0;
  ports.plugin = () => {
    throw new ActionError("actions.missing", "debug only", { text_key: "workbench.cli.protocol-db-missing", text_args: { path: "/tmp/x.db" } });
  };
  assert.equal(await withCliText(say, () => dispatchCli(["plugin", "list"], ports)), 1);
  assert.deepEqual(errors.splice(0), ["workbench.cli.error-prefix:[workbench.cli.protocol-db-missing]"]);
  assert.deepEqual(keysSeen, ["workbench.cli.protocol-db-missing", "workbench.cli.error-prefix"]);

  // 5. runLocalCli routes `uninstall` through dispatchCli so thrown ActionErrors exit 1 cleanly using localized dictionary words (never raw debug message).
  const previousLocale = process.env.MOLIS_WORK_LOCALE, previousHome = process.env.HOME;
  const uninstallHome = mkdtempSync(join(tmpdir(), "molis-work-cli-uninstall-"));
  process.env.MOLIS_WORK_LOCALE = "zh";
  // The external tools it would disconnect are looked for in the person's own folder: not in that of whoever runs the tests.
  process.env.HOME = uninstallHome;
  try {
    // `--purge-user-data --confirm` without matching `--confirm-home` causes `service.confirm` to throw `installer.uninstall.purge_confirmation_required`.
    const exitCode = await runLocalCli(["uninstall", "--home", uninstallHome, "--purge-user-data", "--confirm"], {
      defaultSourceDirectory: () => uninstallHome,
      withCatalog: async () => assert.fail("unused"),
      runPlugin: async () => 0,
    });
    assert.equal(exitCode, 1);
    assert.equal(errors.length, 1);
    assert.equal(errors[0]!.includes("Purge confirmation does not match"), false, "uninstall error renders dictionary copy instead of raw debug message");
    assert.match(errors[0]!, /失败|清除/u, "uninstall error renders localized zh dictionary words");
  } finally {
    rmSync(uninstallHome, { recursive: true, force: true });
    if (previousLocale === undefined) delete process.env.MOLIS_WORK_LOCALE;
    else process.env.MOLIS_WORK_LOCALE = previousLocale;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }
});

test("service status uses the CLI language for the installer’s own explanation in JSON", async t => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-cli-service-"));
  const home = join(directory, "home");
  // An unowned file makes detection independent of open ports and leaves launchctl out of this read.
  const agents = join(directory, "Library", "LaunchAgents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, "com.molis.work.web.plist"), "unowned");
  const previous = process.env.MOLIS_WORK_LOCALE;
  const output: string[] = [];
  t.mock.method(console, "log", (line: string) => output.push(line));
  try {
    for (const locale of ["en", "ja", "zh"] as const) {
      process.env.MOLIS_WORK_LOCALE = locale;
      const code = await runLocalCli(["service", "status", "--home", home, "--json"], {
        defaultSourceDirectory: () => directory,
        withCatalog: async () => assert.fail("unused"),
        runPlugin: async () => assert.fail("unused"),
      });
      const result = JSON.parse(output.shift()!);
      const supported = process.platform === "darwin";
      assert.equal(code, supported ? 0 : 1);
      assert.equal(result.state, supported ? "conflict" : "unsupported");
      assert.equal(result.message, pageText(locale)(supported
        ? "workbench.installer.error.service-unowned" : "workbench.installer.error.service-unsupported"));
    }
  } finally {
    if (previous === undefined) delete process.env.MOLIS_WORK_LOCALE;
    else process.env.MOLIS_WORK_LOCALE = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI preserves first-flag and inline JSON precedence, file errors and Goal URL output", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-cli-input-"));
  try {
    const file = join(directory, "输入.json");
    writeFileSync(file, '{"title":"文件中的目标"}');
    assert.equal(cliFlagValue(["--db", "first", "--db", "second"], "--db"), "first");
    assert.equal(cliFlagValue(["--db"], "--db"), undefined);
    assert.deepEqual(readCliJsonPayload(["--file", file]), { title: "文件中的目标" });
    assert.deepEqual(readCliJsonPayload(["--file", join(directory, "missing.json"), "--json", '{"title":"inline"}']), { title: "inline" });
    assert.deepEqual(readCliJsonPayload([]), {});
    assert.throws(() => readCliJsonPayload(["--json", "{", "--file", file]), { code: "actions.input_invalid" });
    assert.throws(() => readCliJsonPayload(["--file", join(directory, "missing.json")]), { code: "actions.not_found" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// ARCV-10 exercises the shared language scope through the project command in all three supported languages.
test("CLI help and failed input retain storage side effects, error order and injected Host lifetime", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-cli-storage-"));
  const databasePath = join(directory, "nested", "project.db");
  let opens = 0;
  // Goals runs in the Host as a plugin of the project, which needs the Home the Host belongs to.
  const host = createMolisWorkLocalHost({ homeDirectory: join(directory, "home"), completeText: null, onRuntimeOpen: () => { opens += 1; } });
  const previousLocale = process.env.MOLIS_WORK_LOCALE;
  process.env.MOLIS_WORK_LOCALE = "zh";
  try {
    const help = await captureCli(() => runV1Cli(["--help", "--db", databasePath, "--json", "{"], { localHost: host }));
    assert.match(help.join("\n"), /--db PATH[^\n]*没有默认路径/);
    assert.doesNotMatch(help.join("\n"), /\.molis-work\/molis-work\.db/, "no default database path is advertised");
    assert.doesNotMatch(help.join("\n"), /\b(?:init|snapshot|active-goal|goal-tree-[a-z]+)\b/, "PEQ-15: the help names no Goals command");
    assert.equal(existsSync(dirname(databasePath)), false);
    process.env.MOLIS_WORK_LOCALE = "en";
    const enHelp = await captureCli(() => runV1Cli(["--help", "--db", databasePath, "--json", "{"], { localHost: host }));
    assert.match(enHelp.join("\n"), /--db PATH[^\n]*no default path/i);
    process.env.MOLIS_WORK_LOCALE = "ja";
    const jaHelp = await captureCli(() => runV1Cli(["--help", "--db", databasePath, "--json", "{"], { localHost: host }));
    assert.match(jaHelp.join("\n"), /--db PATH[^\n]*既定パスはありません/);
    process.env.MOLIS_WORK_LOCALE = "zh";
    await assert.rejects(runV1Cli(["review-request", "--db", databasePath, "--json", "{"], { localHost: host }), {
      code: "actions.missing", text_key: "workbench.cli.protocol-db-missing", text_args: { path: databasePath },
    });
    assert.equal(existsSync(dirname(databasePath)), false, "a command does not make the library it was pointed at");

    const projectId = "cli-input-board";
    await createStandaloneProject(databasePath, projectId);
    await assert.rejects(runV1Cli(["review-request", "--db", databasePath, "--json", "{"], { localHost: host }), { code: "actions.input_invalid" });
    assert.equal(opens, 0, "failed input must not open a runtime");
    // PEQ-15: the Goals commands are gone; each is an unknown operation now.
    for (const operation of ["unknown", "init", "snapshot", "active-goal", "goal-tree-propose", "goal-tree-read", "goal-tree-check"]) {
      await assert.rejects(runV1Cli([operation, "--db", databasePath, "--project-id", projectId], { localHost: host }), {
        code: "actions.input_invalid", text_key: "workbench.cli.protocol-unknown-op", text_args: { operation },
      }, operation);
    }
    assert.equal(host.status().state, "running", "the injected Host outlives the commands");
  } finally {
    if (previousLocale === undefined) delete process.env.MOLIS_WORK_LOCALE;
    else process.env.MOLIS_WORK_LOCALE = previousLocale;
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("BLIND-15 v1 --project names a project of the Home by id or name, and a name several projects share is refused with each id", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-cli-project-"));
  const home = join(directory, "home");
  const [single, twinA, twinB] = await withMolisWorkProjectCatalog({ homeDirectory: home }, async catalog => [
    await catalog.createProject({ display_name: "只此一个", actor_id: "user" }),
    await catalog.createProject({ display_name: "同名", actor_id: "user" }),
    await catalog.createProject({ display_name: "同名", actor_id: "user" }),
  ]);
  const host = createMolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const previousLocale = process.env.MOLIS_WORK_LOCALE;
  process.env.MOLIS_WORK_LOCALE = "zh";
  try {
    const run = (...flags: string[]) => runV1Cli(["review-request", ...flags, "--json", "{"], { localHost: host, homeDirectory: home });
    // The project is found and its library opened: what stops the command is the broken payload, read only after that.
    for (const wanted of [single!.project_id, "只此一个", twinA!.project_id]) await assert.rejects(run("--project", wanted), { code: "actions.input_invalid" }, wanted);
    await assert.rejects(run("--project", "同名"), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "actions.subject_ambiguous");
      assert.equal(error.text_key, "workbench.cli.protocol-project-ambiguous");
      assert.equal(error.text_args?.project, "同名");
      const candidates = error.text_args?.candidates as { kind?: string; items?: readonly string[] } | undefined;
      assert.equal(candidates?.kind, "list");
      assert.deepEqual([...candidates?.items ?? []].sort(), [twinA!.project_id, twinB!.project_id].sort(), "each project of that name is named by its id");
      return true;
    });
    await assert.rejects(run("--project", "没有这个"), {
      code: "actions.missing", text_key: "workbench.cli.protocol-project-unknown", text_args: { project: "没有这个" },
    });
    await assert.rejects(run("--project", single!.project_id, "--db", twinA!.database_path),
      (error: Error & { code?: string }) => error.code === "actions.scope_mismatch", "a --db that is another project's library is refused");
    await assert.rejects(run("--project", single!.project_id, "--db", single!.database_path), { code: "actions.input_invalid" }, "the same library both ways is fine");
  } finally {
    if (previousLocale === undefined) delete process.env.MOLIS_WORK_LOCALE;
    else process.env.MOLIS_WORK_LOCALE = previousLocale;
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI has no default database: a command without --db fails before it creates or opens anything in the working directory", async () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-cli-no-default-"));
  let opens = 0;
  const host = createMolisWorkLocalHost({ onRuntimeOpen: () => { opens += 1; } });
  const previous = process.cwd();
  const previousLocale = process.env.MOLIS_WORK_LOCALE;
  process.env.MOLIS_WORK_LOCALE = "zh";
  process.chdir(directory);
  try {
    // A flag with no value or a blank one names nothing, and neither does a --db followed by another flag (the flag must not be
    // taken for the database file).
    const flagAfter = ["--json", JSON.stringify({ project_id: "p" })];
    for (const args of [["review-request"], ["review-request", "--db"], ["review-request", "--db", ""], ["review-request", "--db", "  "],
      ["review-request", "--db", ...flagAfter], ["review-request", "--db", "--file", "payload.json"]]) {
      await assert.rejects(runV1Cli(args, { localHost: host }), { code: "actions.input_invalid", text_key: "workbench.cli.protocol-db-required" }, args.join(" "));
    }
    assert.deepEqual(readdirSync(directory), [], "nothing is created relative to the working directory");
    assert.equal(opens, 0);
  } finally {
    if (previousLocale === undefined) delete process.env.MOLIS_WORK_LOCALE;
    else process.env.MOLIS_WORK_LOCALE = previousLocale;
    process.chdir(previous);
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
