import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";
import { build } from "esbuild";
import { CODING_STYLES } from "@molis-ai/molis-work-plugin-coding";
import { openStudioChrome } from "./fixtures/plugin-builder-browser.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentRunView, AgentRunHandle } from "@molis-ai/molis-work-contracts/services/agent-host";
import { REVIEW_EVIDENCE } from "./fixtures/review-evidence.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
const app = { appId: "666408e6-e0a7-4d35-9d68-d2e50d85b6d1", appVersion: "1.0.0" };
const owner = { project_id: "p", plugin_id: builtinPluginUuid("coding"), install_id: "i", actor_id: "person" };
/** A session of its own, outside any workspace. */
const openSession = (adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, title: string) => adapter.createSession({ ...owner, role_id: "reader", title });
const role = { role_id: "reader", execution: "read-only" as const, host_tools: [], prompts: [] };
const text = (body: string) => JSON.stringify(JSON.parse(body).messages);
async function ended(adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, handle: AgentRunHandle): Promise<AgentRunView> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
    const view = await adapter.read(handle.ref);
    if (["completed", "cancelled", "failed", "stopped"].includes(view.phase)) return view;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("Run did not finish");
}
async function fixture(tool?: () => { name: string; input: unknown } | undefined) {
  const home = await mkdtemp(join(tmpdir(), "molis-c3-opening-"));
  const server = await startModelStandIn("fixture", "ORDINARY_REPLY", { tool });
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app, storageRoot: home, modelConfiguration: async () => ({ protocol: "openai-compatible", endpoint: `${server.baseUrl}/chat/completions`, model: "scripted", credential_ref: "fixture" }), resolveCredential: () => "fixture" });
  const start = (adapter: Awaited<ReturnType<typeof open>>, session: { runtime_id: string; session_id: string }, task: string) => adapter.start({ ...owner, session, role_id: "reader", role, task });
  return { home, requests: server.bodies, open, start, async close() { await server.close(); await rm(home, { recursive: true, force: true }); } };
}

/** Historical Session fixture uses public SDK Session import and encrypted Host storage, never a product test branch. */
async function legacy(home: string, frozen: AgentRunView["frozen"], words: string[], mode: "valid" | "missing" | "duplicate" | "child" = "valid") {
  const host = createNodeHost({ storageRoot: home });
  const runtime = await createRuntime({ app, host, preset: "local-agent" });
  try {
    const run = { kind: "run", id: "legacy-run", revision: 1 } as const;
    const events = [...words.map(word => ({ type: "prompt", role: "user", text: word, atMs: 1 })),
      { type: "prompt", role: "user", source: "peer", text: "LEGIT_PEER", atMs: 1 },
      { type: "text-delta", text: "ORDINARY_REPLY" }, { type: "completed" }];
    const session = await runtime.sessions.import({ sessionId: "legacy", runs: [{ runId: run.id, events }] });
    const raw = await session.exportPackage();
    const kind = `molis-agent-index-${createHash("sha256").update(app.appId).digest("hex").slice(0, 24)}`;
    const attempt = { run_id: run.id, task: mode === "missing" ? "" : "EXACT_CALLER", frozen, started_at: "2026-11-04T00:00:00.000Z" };
    await host.storage.commit({ kind, id: session.ref.id, expectedVersion: 0, metadata: { schema: 1 }, secureBody: new TextEncoder().encode(JSON.stringify({ schema: 1, ref: session.ref, owner, title: "Legacy", ...(mode === "child" ? { parent_run: { session_id: "parent", run_id: "parent-run" } } : {}), attempts: mode === "duplicate" ? [attempt, { ...attempt }] : [attempt] })) });
    return { session: { runtime_id: "prologue", session_id: session.ref.id }, ref: session.ref, run, raw };
  } finally { await runtime.shutdown(); }
}

test("old extra opening stays readable but is absent from next and restarted model payload; omission is a notice", { timeout: 40_000 }, async () => {
  const f = await fixture(); let adapter = await f.open();
  try {
    const source = await openSession(adapter, "Template");
    const first = await ended(adapter, await f.start(adapter, source, "new caller")); assert.equal(first.phase, "completed");
    await adapter.close();
    const old = await legacy(f.home, first.frozen, ["EXACT_CALLER", "UNKNOWN_OLD_MEMORY"]);
    adapter = await f.open();
    const raw = await adapter.read({ session_id: old.ref.id, run_id: old.run.id });
    assert.ok(raw.turns.some(turn => turn.text.includes("UNKNOWN_OLD_MEMORY")), "raw user-visible history remains available");
    const second = await ended(adapter, await f.start(adapter, old.session, "new followup")); assert.equal(second.phase, "completed", second.stop_reason);
    const sent = text(f.requests.at(-1)!);
    assert.match(sent, /EXACT_CALLER/); assert.match(sent, /LEGIT_PEER/); assert.match(sent, /ORDINARY_REPLY/);
    assert.doesNotMatch(sent, /UNKNOWN_OLD_MEMORY/);
    const notice = second.turns.find(turn => turn.kind === "notice" && turn.notice === "history-omitted");
    assert.ok(notice, "the actual omission event must be visible");
    assert.equal(notice.history?.omitted, 1);
    assert.equal(notice.text, "");
    const packs = chinesePagePacks("coding");
    // Draw the actual projected turn with the production renderer and its shipped styles in a real browser.
    const profile = await mkdtemp(join(tmpdir(), "molis-c3-notice-browser-"));
    const browser = await openStudioChrome(profile); assert.ok(browser, "a dedicated test browser is required");
    try {
      const page = await browser.page();
      const bundle = await build({ entryPoints: ["plugins/native/coding/src/browser/main/run-turn.ts"], bundle: true, write: false, platform: "browser", format: "iife", globalName: "C3Turn" });
      await page.evaluate(pageTextScriptForPacks("zh", packs));
      await page.evaluate(bundle.outputFiles[0]!.text);
      const visible = await page.evaluate<{ text: string; visible: boolean }>(`(() => {
        const style = document.createElement('style'); style.textContent = ${JSON.stringify(CODING_STYLES)}; document.head.append(style);
        document.body.style.cssText='--muted:#555;--line:#ccc;--ink:#111;background:white;color:#111;padding:32px';
        const block = document.createElement('section'); document.body.append(block);
        const page = { host: { receipts: { line: () => null } }, s: { renderedText: new WeakMap(), current: '' }, turns: [],
          refs: { plans: { renderTurn: () => false }, writerDirectories: { renderTurn: () => false }, inputReceipts: { act: () => () => {} } } };
        const run = ${JSON.stringify(second)};
        const node = C3Turn.turnNode(page, block, ${JSON.stringify(notice)}, run, [run]); block.append(node);
        return { text: node.innerText, visible: node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden' };
      })()`);
      assert.equal(visible.text, pageTextForPacks("zh", packs)("common.agent.history.omitted", { count: 1 })); assert.equal(visible.visible, true);
      const evidence = join(REVIEW_EVIDENCE, "memory-session-opening");
      await mkdir(evidence, { recursive: true });
      await page.screenshot(join(evidence, "history-notice.png"));
    } finally { await browser.close(); await rm(profile, { recursive: true, force: true }); }
    await adapter.close(); adapter = await f.open();
    const restored = await adapter.read(second.ref);
    assert.deepEqual(restored.turns.filter(turn => turn.kind === "notice"), second.turns.filter(turn => turn.kind === "notice"));
    await ended(adapter, await f.start(adapter, old.session, "third followup")); assert.doesNotMatch(text(f.requests.at(-1)!), /UNKNOWN_OLD_MEMORY/);
    await adapter.close();
    const sdk = await createRuntime({ app, host: createNodeHost({ storageRoot: f.home }), preset: "local-agent" });
    try {
      const session = await sdk.sessions.open(old.ref); assert.ok(session);
      const current = await session.exportPackage();
      assert.deepEqual(current.runs.find((run: { runId: string }) => run.runId === old.run.id), old.raw.runs.find((run: { runId: string }) => run.runId === old.run.id), "old ledger export bytes and event ordering are unchanged");
    } finally { await sdk.shutdown(); }
  } finally { await adapter.close(); await f.close(); }
});

for (const mode of ["missing", "duplicate", "child"] as const) test(`unattributable ${mode} opening refuses continuation without hiding raw history or sending`, { timeout: 30_000 }, async () => {
  const f = await fixture(); let adapter = await f.open();
  try {
    const source = await openSession(adapter, "Template");
    const first = await ended(adapter, await f.start(adapter, source, "new")); await adapter.close();
    const old = await legacy(f.home, first.frozen, ["EXACT_CALLER", "UNKNOWN"], mode);
    adapter = await f.open();
    assert.ok((await adapter.read({ session_id: old.ref.id, run_id: old.run.id })).turns.some(turn => turn.text === "UNKNOWN"));
    const count = f.requests.length;
    await assert.rejects(f.start(adapter, old.session, "followup"), (e: unknown) => e instanceof Error && "code" in e && e.code === "agent.capability_unavailable" && "text_key" in e && e.text_key === "workbench.prologue.error.history-unverified");
    assert.equal(f.requests.length, count);
    assert.ok((await adapter.read({ session_id: old.ref.id, run_id: old.run.id })).turns.some(turn => turn.text === "UNKNOWN"));
  } finally { await adapter.close(); await f.close(); }
});

// rc.4: a repeated caller line is not ambiguous. The recorded task claims the earliest matching opening; every other
// unsourced opening (the unknown line and the later repeat) is left out of the model payload and shown as a notice.
test("repeated opening claims the earliest match and omits the rest without sending it", { timeout: 30_000 }, async () => {
  const f = await fixture(); let adapter = await f.open();
  try {
    const source = await openSession(adapter, "Template");
    const first = await ended(adapter, await f.start(adapter, source, "new")); await adapter.close();
    const old = await legacy(f.home, first.frozen, ["BEFORE_CALLER", "EXACT_CALLER", "UNKNOWN", "EXACT_CALLER"]);
    adapter = await f.open();
    assert.ok((await adapter.read({ session_id: old.ref.id, run_id: old.run.id })).turns.some(turn => turn.text === "UNKNOWN"));
    const next = await ended(adapter, await f.start(adapter, old.session, "followup")); assert.equal(next.phase, "completed", next.stop_reason);
    const sent = text(f.requests.at(-1)!);
    const history = (await adapter.read({ session_id: old.ref.id, run_id: old.run.id })).turns;
    assert.ok(history.some(turn => turn.text === "BEFORE_CALLER"), "an unrelated first line must stay visible");
    assert.equal(history.filter(turn => turn.text === "EXACT_CALLER").length, 2);
    assert.doesNotMatch(sent, /BEFORE_CALLER/);
    assert.equal(sent.split("EXACT_CALLER").length - 1, 1, "only the attributed opening reaches the model");
    assert.doesNotMatch(sent, /UNKNOWN/); assert.match(sent, /LEGIT_PEER/); assert.match(sent, /ORDINARY_REPLY/);
    assert.ok(next.turns.some(turn => turn.kind === "notice" && turn.notice === "history-omitted" && turn.history?.omitted === 3), "the omission is visible");
    assert.ok((await adapter.read({ session_id: old.ref.id, run_id: old.run.id })).turns.some(turn => turn.text === "UNKNOWN"), "raw history stays readable");
  } finally { await adapter.close(); await f.close(); }
});


test("new caller task stays distinct from raw original through continued_from and ordinary intentional repetition", { timeout: 30_000 }, async () => {
  const f = await fixture(); let adapter = await f.open();
  try {
    const session = await openSession(adapter, "New exact task");
    const first = await ended(adapter, await adapter.start({ ...owner, session, role_id: "reader", role, task: "ASSEMBLED_CALLER_TASK",
      original_input: { input_id: "original-one", text: "RAW_PERSON_WORDS", written_by: "host", occurred_at: "2026-11-04T00:00:00.000Z" } }));
    const second = await ended(adapter, await adapter.start({ ...owner, session, role_id: "reader", role, task: "CONTINUATION_CALLER_TASK", continued_from: first.ref }));
    assert.equal(second.phase, "completed", second.stop_reason);
    assert.equal(second.original_input?.text, "RAW_PERSON_WORDS");
    assert.match(text(f.requests.at(-1)!), /ASSEMBLED_CALLER_TASK/); assert.match(text(f.requests.at(-1)!), /CONTINUATION_CALLER_TASK/); assert.doesNotMatch(text(f.requests.at(-1)!), /RAW_PERSON_WORDS/);
    await adapter.close(); adapter = await f.open();
    const third = await ended(adapter, await f.start(adapter, session, "I intentionally repeat UNKNOWN_OLD_MEMORY as my own new instruction"));
    assert.equal(third.phase, "completed", third.stop_reason);
    assert.match(text(f.requests.at(-1)!), /I intentionally repeat UNKNOWN_OLD_MEMORY/);
  } finally { await adapter.close(); await f.close(); }
});

test("a paged opening remains attributable and readable in its own session after restart", { timeout: 30_000 }, async () => {
  let call: { name: string; input: unknown } | undefined;
  const f = await fixture(() => { const next = call; call = undefined; return next; });
  let adapter = await f.open();
  try {
    const session = await openSession(adapter, "Large original");
    const task = "Full request ".repeat(3000) + "末尾の指示_KEEP_953";
    const first = await ended(adapter, await f.start(adapter, session, task));
    assert.equal(first.phase, "completed", first.stop_reason);
    const id = first.frozen.text_materials.find(item => item.delivery === "on-demand")?.material_id;
    assert.ok(id && text(f.requests[0]!).includes(id));
    const messages = (view: AgentRunView) => view.turns.filter(turn => turn.kind === "user").map(turn => turn.text);
    assert.deepEqual(messages(first), [task]);
    await adapter.close(); adapter = await f.open();
    assert.deepEqual(messages(await adapter.read(first.ref)), [task]);
    call = { name: "read-round-text", input: { id, offset: task.length - 50 } };
    const next = await ended(adapter, await f.start(adapter, session, "Check the end of my previous request"));
    assert.equal(next.phase, "completed", next.stop_reason);
    assert.ok(text(f.requests[1]!).includes(id), "actual caller opening must survive projection");
    assert.doesNotMatch(text(f.requests[1]!), /KEEP_953/);
    assert.match(text(f.requests.at(-1)!), /末尾の指示_KEEP_953/);
    const other = await openSession(adapter, "Independent");
    const clean = await ended(adapter, await f.start(adapter, other, "Unrelated"));
    assert.equal(clean.phase, "completed", clean.stop_reason);
    assert.ok(!f.requests.at(-1)!.includes(id));
    assert.doesNotMatch(f.requests.at(-1)!, /KEEP_953|read-round-text/);
  } finally { await adapter.close(); await f.close(); }
});
