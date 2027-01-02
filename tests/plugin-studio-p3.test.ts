import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { collectRetained, closePluginStudioSandbox, pluginStudioSandboxFor } from "@molis-ai/molis-work-app-local-host/testing";
import {
  drawnIn, effectiveStudioSettings, placeSheet, PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider,
  pluginStudioActions, StudioDrafts, StudioImports, StudioQa, type PluginStudioPorts, type StudioRound,
} from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { noteRetained } from "../apps/local-host/dist/code-package.js";
import { PluginStudioRounds } from "../apps/local-host/dist/plugin-studio/rounds.js";
import { renewTrial, TRIAL_CHANGED_DATA } from "../apps/local-host/dist/plugin-trial.js";
import { codeBundle, packageAuthor } from "./fixtures/code-package.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { writeExpenses } from "./fixtures/studio-expenses.js";

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

const later = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve)); };

async function makeStudio(t: TestContext, options: {
  rehearse?: () => Promise<{ ok: boolean; alike: boolean; problems: { code: string; text: string }[]; spaces: { place: number; findings: { code: string }[] }[] }>;
  renew?: (version: unknown, call: { assertCurrent(): void }) => Promise<null>;
  warn?: (event: string, error: unknown, fields?: Record<string, unknown>) => void;
} = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-p3-"))), partition = () => join(home, "projects", "personal");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drafts = new StudioDrafts(home, partition), qa = new StudioQa(home), service = new ActionService();
  const draft = await drafts.create("Expenses"), { build_uuid } = draft;
  let finished: () => void = () => {};
  const ports: PluginStudioPorts = {
    agent: () => ({ speaker: () => undefined, lastSaid: () => "Build it", async send(round: StudioRound) { finished = round.finished ?? (() => {}); return { session_id: "s", run_id: "r" }; }, whileStill: (_b: string, _s: string, work: () => Promise<unknown>) => work() }) as never,
    catalog: () => ({ parts: () => [], left: () => undefined, installed: () => ({ manifest: {}, trial: true, content: "one", off: [] }) }) as never,
    sandbox: () => ({ triedFor: () => "", async rehearse() { return options.rehearse ? options.rehearse() : { ok: true, alike: true, problems: [], spaces: [] }; } }) as never,
    trials: () => ({ current: () => false, async renew(version: unknown, call: { assertCurrent(): void }) { return options.renew ? options.renew(version, call) : (call.assertCurrent(), null); } }) as never,
    ...(options.warn ? { warn: options.warn } : {}),
  };
  service.registerProvider(pluginStudioActionProvider(home, partition, ports));
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "en" };
  const call = <T>(name: string, input: object) => service.invoke(caller, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${name}` }, input) as Promise<T>;
  await writeExpenses(drafts.folders(build_uuid).draft, draft.plugin_uuid);
  await call("session.send", { build_uuid, text: "Build it" });
  assert.equal((await call<{ ok: boolean }>("build", { build_uuid })).ok, true);
  const [req] = qa.save(build_uuid, [{ via: "saved", where: "Its page", keeps: "plugin", statement: "Adds a row", expected: "Row saved" }]);
  return { home, drafts, qa, build_uuid, requirement_id: req!.requirement_id, version: () => drafts.version(build_uuid)!, finish: () => finished(), call };
}

test("#20 auto-renew aborts when QA fails the same build while rehearsal is in flight", async t => {
  const gate = Promise.withResolvers<void>();
  let renewed = 0;
  const h = await makeStudio(t, {
    rehearse: async () => { await gate.promise; return { ok: true, alike: true, problems: [], spaces: [] }; },
    renew: async (_version, call) => { call.assertCurrent(); renewed += 1; return null; },
  });
  h.qa.record(h.build_uuid, h.version(), "qa", [{ requirement_id: h.requirement_id, result: "passed", evidence: "passed first" }]);
  h.finish();
  await later();
  // Mid-flight, QA records a failure on the exact same build version.
  h.qa.record(h.build_uuid, h.version(), "qa", [{ requirement_id: h.requirement_id, result: "failed", evidence: "found a bug" }]);
  gate.resolve();
  await later();
  assert.equal(renewed, 0, "auto-renew must not install a version QA failed mid-flight");
  assert.equal((await h.call<{ installed: { renewal: unknown } }>("drafts.get", { build_uuid: h.build_uuid })).installed.renewal, null);
});

test("#21 auto-renew logs unexpected errors instead of swallowing them silently", async t => {
  const warnings: { event: string; error: unknown; fields?: Record<string, unknown> }[] = [];
  const warned = Promise.withResolvers<void>();
  const boom = new Error("rehearsal crashed");
  const h = await makeStudio(t, {
    rehearse: async () => { throw boom; },
    warn: (event, error, fields) => { warnings.push({ event, error, ...(fields ? { fields } : {}) }); warned.resolve(); },
  });
  h.qa.record(h.build_uuid, h.version(), "qa", [{ requirement_id: h.requirement_id, result: "passed", evidence: "ok" }]);
  h.finish();
  await warned.promise;
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]!.event, "trial_renew_failed");
  assert.equal(warnings[0]!.error, boom);
  assert.equal(warnings[0]!.fields?.build_uuid, h.build_uuid);
});

test("#22 putBack does not report TRIAL_CHANGED_DATA when a restored read temporarily fails", async () => {
  const id = "5f0c7a52-1f6b-4b0e-9a55-3f6d0f6a7c22", { manifest } = codeBundle(packageAuthor(), undefined, { pluginId: id }).payload;
  const source = { plugin_id: id, ref: "draft-22" };
  let record = { plugin_id: id, state: "running", installation_generation: "g1", package_digest: "old", previous: { package_digest: "older" }, trial: { source, since: "" } };
  let oldReads = 0;
  const result = await renewTrial({
    consent: { watch: () => () => {} },
    underWay: async () => undefined,
    installedHere: async () => record,
    preview: async () => ({ view: {}, digest: "new", pkg: { manifest } }),
    kept: { ids: () => new Set(), stamp: () => "s1", left: () => undefined },
    packages: {
      record: () => record,
      installed: () => ({ packaged: { manifest } }),
      async withInstallation(_id: string, work: () => Promise<unknown>) { return work(); },
    },
    install: async (_held: unknown, _open: () => void, settled: () => Promise<void>) => {
      record = { ...record, package_digest: "new", previous: { package_digest: "old" } };
      await settled();
    },
    installRelease: async (_release: unknown, was: typeof record) => { record = was; },
    read: async () => {
      if (record.package_digest === "new") return []; // new version drops data -> triggers putBack
      oldReads += 1;
      if (oldReads <= 2) return [{ id: "1", text: "kept" }]; // initial two reads before upgrade
      // Third read happens inside putBack: simulate a transient failure, NOT mismatched data.
      throw new ActionError("actions.unavailable", "Temporary read failure", { kind: "unavailable", text_key: "common.error.unavailable" });
    },
  } as never, { plugin_id: id, source, bundle: {}, expected: { installation_generation: "g1", package_digest: "old" }, assertCurrent: () => {} });
  assert.equal(result.status, "kept", "transient read failure after putBack returns kept instead of throwing TRIAL_CHANGED_DATA");
  assert.notEqual(result.error.text_key, TRIAL_CHANGED_DATA);
});

test("#25 failed send does not overwrite lastSaid with the unsent message", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-rounds-p3-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const draftDir = join(home, "draft");
  mkdirSync(draftDir, { recursive: true });
  let shouldFail = false;
  const rounds = new PluginStudioRounds({
    homeDirectory: home,
    ready: async () => {},
    lifecycle: () => "running",
    homeActionClient: () => ({}) as never,
    hands: { slots: () => ({}) as never, limits: () => ({ materials: 5, followUps: 2 }) },
    continuations: { serve: () => () => {} },
    recoverHelpers: () => {},
    memberOver: async () => {},
    agentHost: {
      adapter: () => ({
        readSession: async () => ({ session: { runtime_id: "prologue", session_id: "sess-1" }, latest_run: null, recovery: null }),
      }),
      createSession: async () => ({ runtime_id: "prologue", session_id: "sess-1" }),
      dispatches: () => undefined,
      start: async () => {
        if (shouldFail) throw new Error("network down");
        return { ref: { runtime_id: "prologue", session_id: "sess-1", run_id: "run-1" } };
      },
    } as never,
  });
  const draft = { build_uuid: "b1", title: "Test", directory: draftDir, settings: (roleId?: string) => effectiveStudioSettings({ standards: {}, custom_instructions: "", models: {} } as never, roleId) };
  await rounds.send({ draft, session_id: null, task: "First working message", files: [], locale: "en", person: true });
  assert.equal(rounds.lastSaid("b1"), "First working message");
  shouldFail = true;
  await assert.rejects(rounds.send({ draft, session_id: "sess-1", task: "Failed message", files: [], locale: "en", person: true }), /network down/);
  assert.equal(rounds.lastSaid("b1"), "First working message", "failed send must not replace lastSaid");
});

test("#26 drawnIn ignores comparisons, regexes, comments, and escaped hidden inputs while catching real controls in TS and TSX", () => {
  const safe = [
    "function check(a: number, input: string[], html: string) {",
    "  if (a <input.length && a > 0) return html.replace(/<table\\b[^>]*>[\\s\\S]*?<\\/table>/gu, '');",
    "  // <button>commented</button> document.createElement('select')",
    "  /* <textarea></textarea> <dialog></dialog> */",
    "  const note = 'a <input.length and b <table.rows';",
    "  const re = /<button>/i;",
    "  const hidden = \"<input type=\\\"hidden\\\" name=\\\"x\\\"><input type=\\\"file\\\" name=\\\"f\\\">\";",
    `  const icons = "${"📊".repeat(40)}";`,
    "  // document.createElement(\"select\")",
    "  return note + re.source + hidden + icons;",
    "}",
  ].join("\n");
  assert.deepEqual(drawnIn("src/client.ts", safe), [], "JS comparisons, regexes, comments, escaped hidden/file inputs, and comments after emoji must not false-positive");

  const drawn = [
    "const x = a <input.length ? `<button type=\"button\" data-act=\"${act}\">Go</button>` : '';",
    "const y = html.replace(/<table>/g, '') + `<table class=\"mine\"></table>`;",
    `const z = "${"📊".repeat(25)}"; /* x */ document.createElement('select');`,
    "const s = `<style>.row { color: red }</style><p style=\"font-size: 12px\"></p>`;",
    'const esc = "<button\\nclass=\\"x\\">Go</button><span style=\\"color: blue\\"></span>";',
  ].join("\n");
  assert.deepEqual(drawnIn("src/client.ts", drawn).map(({ line, what }) => [line, what]), [
    [1, "<button>"],
    [2, "<table>"],
    [3, 'createElement("select")'],
    [4, "color"],
    [4, "font-size"],
    [5, "<button>"],
    [5, "color"],
  ]);

  const tsx = [
    "export const View = (a: number, input: string[], html: string) => (",
    "  <div>",
    "    {/* <textarea>commented</textarea> */}",
    "    {a <input.length && html.replace(/<table>/g, '')}",
    "    <span>Hi</span><button>Go</button><input type=\"hidden\" />",
    "    {`<select></select>`}",
    "  </div>",
    ");",
  ].join("\n");
  assert.deepEqual(drawnIn("src/client.tsx", tsx).map(({ line, what }) => [line, what]), [
    [5, "<button>"],
    [6, "<select>"],
  ], "TSX must catch JSX controls after closing tags once and never double-report string/template controls");
});

test("#27 placeSheet with tried probes batch 1 before importing large sheets once instead of twice", async () => {
  const sheet = { name: "Big", rows: Array.from({ length: 450 }, (_, i) => ({ row: i + 1, cells: [{ kind: "text" as const, text: `r${i + 1}` }] })) };
  const item = { import_id: "big-1", file: "big.csv", ref: { subject: { kind: "attachment", id: "s" }, pin: { mode: "current" as const, read_revision: "p" } }, sheet: "Big", take: "t.take", progress: "t.prog", remove: "t.rem" };
  const kept = new Map<string, Set<number>>();
  let takeCalls = 0, removeCalls = 0;
  const call = async (cap: string, input: unknown) => {
    const { import_id, rows } = input as { import_id: string; rows?: { row: number }[] };
    if (cap === "t.take") {
      takeCalls += 1;
      const set = kept.get(import_id) ?? new Set<number>();
      kept.set(import_id, set);
      for (const r of rows ?? []) set.add(r.row);
      return {};
    }
    if (cap === "t.prog") {
      const set = kept.get(import_id);
      return { next_row: set?.size ? Math.max(...set) + 1 : 1, kept: set?.size ?? 0 };
    }
    if (cap === "t.rem") {
      removeCalls += 1;
      kept.delete(import_id);
      return {};
    }
    throw new Error(`unexpected ${cap}`);
  };
  const res = await placeSheet(sheet, item, call, { tried: true });
  assert.deepEqual(res, { sheet: "Big", given: 450, kept: 450 });
  assert.equal(removeCalls, 1, "remove was still verified");
  // 2 probe calls on batch 1 + 3 full batches (200 + 200 + 50) = 5 take calls (instead of 3 + 1 + 3 = 7)
  assert.equal(takeCalls, 5, "large sheet should only be imported once after probing batch 1");
});

test("#28 StudioImports.begin clears stale moved flag so interrupted re-import prompts again", t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-tables-p3-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const drafts = new StudioDrafts(home, () => join(home, "projects", "personal")), imports = new StudioImports(home);
  return drafts.create("Sheet").then(draft => {
    const table = { import_id: "imp-1", file: "data.csv", ref: { subject: { kind: "attachment", id: "s1" }, pin: { mode: "current" as const, read_revision: "p1" } }, sheet: "Sheet1", take: "t.take", progress: "t.prog", remove: "t.rem" };
    imports.keep(draft.build_uuid, [{ table }], () => {});
    const [saved] = imports.of(draft.build_uuid);
    assert.ok(saved);
    imports.moved(draft.build_uuid, saved, () => {});
    assert.equal(imports.of(draft.build_uuid)[0]!.moved, true);
    // Simulate reinstall after uninstall-with-delete-data: begin() starts moving again.
    assert.equal(imports.begin(draft.build_uuid, saved, () => {}), true);
    const [after] = imports.of(draft.build_uuid);
    assert.equal(after!.begun, true);
    assert.equal(after!.moved, undefined, "begin() must clear stale moved flag");
  });
});

test("#29 clearLeftovers removes dead crashed sandbox directories from other Homes without touching live ones", async t => {
  const dataRoot = realpathSync(mkdtempSync(join(tmpdir(), "studio-p3-dataroot-")));
  const homeA = realpathSync(mkdtempSync(join(tmpdir(), "studio-p3-homeA-")));
  const homeB = realpathSync(mkdtempSync(join(tmpdir(), "studio-p3-homeB-")));
  const homeC = realpathSync(mkdtempSync(join(tmpdir(), "studio-p3-homeC-")));
  t.after(async () => {
    await closePluginStudioSandbox(homeA).catch(() => undefined);
    rmSync(dataRoot, { recursive: true, force: true });
    rmSync(homeA, { recursive: true, force: true });
    rmSync(homeB, { recursive: true, force: true });
    rmSync(homeC, { recursive: true, force: true });
  });
  const hashOf = (dir: string) => createHash("sha256").update(realpathSync(dir)).digest("hex").slice(0, 16);
  // Dead other-Home directory (PID from an already-exited child process)
  const deadPidNum = spawnSync(process.execPath, ["-e", ""]).pid!;
  const deadName = `molis-work-studio-sandbox-${hashOf(homeB)}-dead01`;
  const deadDir = join(dataRoot, deadName);
  const deadPid = join(dataRoot, `.molis-work-studio-pid-${deadName}`);
  mkdirSync(join(deadDir, "draft-1"), { recursive: true });
  writeFileSync(deadPid, `${deadPidNum}\n`);
  // Live other-Home directory (current process PID is alive)
  const liveName = `molis-work-studio-sandbox-${hashOf(homeC)}-live01`;
  const liveDir = join(dataRoot, liveName);
  const livePid = join(dataRoot, `.molis-work-studio-pid-${liveName}`);
  mkdirSync(join(liveDir, "draft-2"), { recursive: true });
  writeFileSync(livePid, `${process.pid}\n`);
  // Malformed PID file must be ignored rather than partially parsed
  const badPidName = `molis-work-studio-sandbox-${hashOf(homeC)}-badpid`;
  const badPidDir = join(dataRoot, badPidName);
  const badPidFile = join(dataRoot, `.molis-work-studio-pid-${badPidName}`);
  mkdirSync(join(badPidDir, "draft-3"), { recursive: true });
  writeFileSync(badPidFile, `${deadPidNum}abc\n`);
  // Non-sandbox test helper dir matching prefix without 16-hex home hash must stay untouched
  const helperDir = join(dataRoot, "molis-work-studio-sandbox-home-keepme");
  mkdirSync(helperDir, { recursive: true });

  pluginStudioSandboxFor(homeA, { dataRoot });
  assert.equal(existsSync(deadDir), false, "crashed other-Home sandbox dir must be cleaned");
  assert.equal(existsSync(deadPid), false, "crashed other-Home pid marker must be cleaned");
  assert.equal(existsSync(liveDir), true, "live process sandbox dir must not be deleted");
  assert.equal(existsSync(badPidDir), true, "non-numeric pid file must not trigger deletion");
  assert.equal(existsSync(helperDir), true, "non-sandbox helper dir must not be deleted");
});

test("#31 concurrent collectRetained calls for the same projectId and installId do not cross-talk", async () => {
  const gateA = Promise.withResolvers<void>(), gateB = Promise.withResolvers<void>();
  const first = collectRetained("personal", "shared-install-id", async () => {
    noteRetained("personal", "shared-install-id", { kind: "declared_rule", reason: "other_holder", label: "home-A" });
    await gateA.promise;
    noteRetained("personal", "shared-install-id", { kind: "declared_rule", reason: "other_holder", label: "home-A-2" });
  });
  const second = collectRetained("personal", "shared-install-id", async () => {
    noteRetained("personal", "shared-install-id", { kind: "declared_rule", reason: "other_holder", label: "home-B" });
    gateA.resolve();
    await gateB.promise;
  });
  gateB.resolve();
  const [resA, resB] = await Promise.all([first, second]);
  assert.deepEqual(resA.map(item => item.label), ["home-A", "home-A-2"]);
  assert.deepEqual(resB.map(item => item.label), ["home-B"]);
});

test("#32 tables.place description documents both YYYY-MM-DD and datetime cell values", () => {
  const description = pluginStudioActions.tablesPlace.action.description;
  assert.match(description, /YYYY-MM-DD HH:MM/u, "tables.place description should document date+time format as well as YYYY-MM-DD");
});
