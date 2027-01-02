import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { readErrorWord, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { renderMolisWorkSettings, type MolisWorkSettingsView } from "./workbench-renderer-fixture.js";

// W3-01 F: 设置 › 诊断 looks a call up by its 诊断编号, and the call history shows the id of each row. The pages are served by the real Host
// from a call log it wrote itself, so what is shown is what a person copying an id from an error would find.

const A = "a1b2c3d4-0001-4000-8000-000000000001"; // a command turned away before it ran
const B = "b2c3d4e5-0002-4000-8000-000000000002"; // a read that failed
const C = "c3d4e5f6-0003-4000-8000-000000000003"; // the Host's own typed command, which worked
const D = "d4e5f607-0004-4000-8000-000000000004"; // a command in no project that ran and failed
const E1 = "e1000001-0005-4000-8000-000000000005", E2 = "e2000002-0005-4000-8000-000000000006", E3 = "e3000003-0005-4000-8000-000000000007"; // one failure, three times
const GONE = "f4000004-0006-4000-8000-000000000008"; // a command of a project that was deleted since

const rowsOf = (html: string) => [...html.matchAll(/<article data-call-row[\s\S]*?<\/article>/g)].map(match => match[0]);
const idsOf = (html: string) => [...html.matchAll(/data-molis-call-id="([^"]+)"/g)].map(match => match[1]);

async function withPages(run: (context: { read: (path: string, locale?: "zh" | "en") => Promise<string>; base: string; host: MolisWorkLocalHost; projectId: string;
  record: (id: string, capability: string, title: string, outcome: Record<string, unknown>, over?: Record<string, unknown>, call?: Record<string, unknown>) => void }) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "call-diagnostics-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const created = await catalog.createProject({ display_name: "诊断范围", actor_id: "test" });
  catalog.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home, functions: {} });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: "call-diagnostics-test-control-token" });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const read = async (path: string, locale?: "zh" | "en") => {
      const response = await fetch(base + path, locale ? { headers: { Cookie: `molis_work_locale=${locale}` } } : {});
      assert.equal(response.status, 200, path);
      return response.text();
    };
    const record = (id: string, capability: string, title: string, outcome: Record<string, unknown>, over: Record<string, unknown> = {}, call: Record<string, unknown> = {}) =>
      host.callLog!.record({ actor_id: "web-user", project_id: created.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], call_id: id, ...over } as never,
        { capability_id: capability, provider_id: "system.fixture", operation: "command", title, provider_title: "测试服务", ...call } as never, outcome as never);
    await run({ read, base, host, projectId: created.project_id, record });
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
}

const refused = { ok: false, code: "test.disconnected", message: "此原因不会被记录", refused: true };
const seed = (context: Parameters<Parameters<typeof withPages>[0]>[0]) => {
  const { record } = context;
  record(A, "test.fixture.write", "保存设置", refused);
  record(B, "test.fixture.read", "读取目录", { ok: false, code: "test.broken", message: "读取内容不会被记录" }, {}, { operation: "query" });
  record(C, "test.fixture.host", "宿主写入", { ok: true }, { actor_id: "local-host" }, { path: "typed" });
  record(D, "test.fixture.disk", "写入磁盘", { ok: false, code: "test.disk_full", message: "磁盘已满" }, { project_id: null });
  for (const id of [E1, E2, E3]) record(id, "test.fixture.sync", "同步目录", { ok: false, code: "test.sync_failed", message: "同步失败" });
};

test("the diagnostics page lists the rows of the operation whose 诊断编号 is asked for, by its first characters, in any letter case", { timeout: 60_000 }, async () => {
  await withPages(async context => {
    seed(context);
    const { read, projectId } = context;
    const page = await read("/settings/diagnostics?call=a1b2c3d4");
    assert.deepEqual(idsOf(page), [A], "only the operation asked for");
    const [row] = rowsOf(page);
    assert.match(row!, /保存设置/);
    assert.match(row!, /<span class="is-unavailable">未执行<\/span>/, "a refused call reads as not run, not as failed");
    assert.match(row!, /诊断编号 a1b2c3d4/, "the short form a person sees");
    assert.match(row!, /aria-label="复制诊断编号 a1b2c3d4"/);
    assert.match(row!, new RegExp(`data-molis-call-id="${A}"`), "the whole id is what the button copies");
    assert.doesNotMatch(row!, /data-copy-value/, "one hook for the copy: the request helper's handler is in the Workbench's program too, so a mounted page needs no second one");
    assert.match(row!, /测试服务/);
    assert.match(row!, /test\.disconnected/, "the error code is kept");
    assert.doesNotMatch(page, /此原因不会被记录/, "the reason a refusal gave is not kept, so it is not shown");
    assert.match(page, /<div class="capability-history"><p role="status">找到 1 条记录<\/p><article data-call-row/, "the count sits at the head of the rows it counts");
    assert.doesNotMatch(page, /capability-count/, "the count line is not the capability index's, whose 24px side padding would set it off from the field and the rows");
    assert.match(row!, /诊断范围/, "which project it was in");
    assert.match(row!, new RegExp(`href="/settings/history\\?project=${projectId}"`), "and where that project's call history is");
    assert.match(page, /value="a1b2c3d4"/, "the lookup box keeps what was asked");
    assert.match(page, /data-settings-section="diagnostics"/);
    assert.match(page, /安装状态/, "it is still the diagnostics page, with the installation under the lookup");

    assert.deepEqual(idsOf(await read("/settings/diagnostics?call=A1B2C3")), [A], "six characters are enough, and case does not matter");
    assert.deepEqual(idsOf(await read("/settings/diagnostics?call=%20a1b2c3d4%20")), [A], "spaces around a pasted id are not part of it");
    assert.deepEqual(idsOf(await read(`/settings/diagnostics?call=${A}`)), [A], "the whole id works");
    // A call of no project is found too, and says so; it links to the call history of Home.
    const home = rowsOf(await read("/settings/diagnostics?call=d4e5f607"))[0]!;
    assert.match(home, /写入磁盘/);
    assert.match(home, /test\.disk_full/);
    assert.ok(home.includes(`失败原因：${readErrorWord("common.error.internal", "zh")}`));
    assert.doesNotMatch(home, /磁盘已满/, "the developer diagnostic stays in the log");
    assert.match(home, /不属于任何项目/);
    assert.match(home, /href="\/settings\/history"/);
  });
});

test("the diagnostics page opened on its own copies a 诊断编号 with the shared request helper's handler and carries no second one", { timeout: 60_000 }, async () => {
  await withPages(async context => {
    seed(context);
    const page = await context.read("/settings/diagnostics?call=a1b2c3d4");
    assert.match(page, /molisCallCopy/, "the page installs the request helper, whose handler copies every [data-molis-call-id] button");
    assert.equal((page.match(/closest\??\.?\(["']\[data-molis-call-id\]["']\)/g) ?? []).length, 1, "one handler for the button, so one click is one copy and one message");
    assert.doesNotMatch(page, /诊断编号已复制/, "this page's own copy script was taken out when the helper arrived");
  });
});

test("an operation that made the same call three times is one row, found by any of its ids, and shows the one that was asked for", { timeout: 60_000 }, async () => {
  await withPages(async context => {
    seed(context);
    const { read } = context;
    assert.deepEqual(idsOf(await read("/settings/diagnostics?call=e1000001")), [E1]);
    assert.deepEqual(idsOf(await read("/settings/diagnostics?call=e2000002")), [E2]);
    const newest = await read("/settings/diagnostics?call=e3000003");
    assert.deepEqual(idsOf(newest), [E3]);
    assert.match(rowsOf(newest)[0]!, /连续 3 次相同结果/);
    // Without a lookup the same row is listed once, under its newest id.
    assert.deepEqual(idsOf(await read("/settings/diagnostics")).filter(id => id.startsWith("e")), [E3]);
  });
});

test("an id that is not in the log, and one that is too short to look for, are told so instead of listing something else", { timeout: 60_000 }, async () => {
  await withPages(async context => {
    seed(context);
    const { read } = context;
    const missing = await read("/settings/diagnostics?call=ffffffff");
    assert.deepEqual(idsOf(missing), []);
    assert.match(missing, /没有找到以 ffffffff 开头的诊断编号/);
    assert.match(missing, /安装状态/);
    const short = await read("/settings/diagnostics?call=a1b2c");
    assert.deepEqual(idsOf(short), [], "five characters would match too much to be a lookup");
    assert.match(short, /诊断编号至少要 6 位/);
    assert.deepEqual(idsOf(await read("/settings/diagnostics?call=")), idsOf(await read("/settings/diagnostics")), "an empty box is no lookup");
  });
});

test("with no id asked for, the page lists the newest failed or refused calls of every project, and never a call that worked", { timeout: 60_000 }, async () => {
  await withPages(async context => {
    seed(context);
    const { read } = context;
    const page = await read("/settings/diagnostics");
    assert.deepEqual(idsOf(page), [E3, D, B, A], "newest first; the Host's own command that worked (C) is not a problem to look into");
    assert.match(page, /最近失败或未执行的调用/);
    assert.match(page, /连续 3 次相同结果/);
  });
});

test("the list of recent problems stops at twenty", { timeout: 60_000 }, async () => {
  await withPages(async ({ read, record }) => {
    for (let n = 0; n < 25; n++) record(`${n.toString(16).padStart(8, "0")}-0007-4000-8000-000000000000`, `test.fixture.many${n}`, `操作 ${n}`, { ok: false, code: "test.broken", message: "x" });
    const ids = idsOf(await read("/settings/diagnostics"));
    assert.equal(ids.length, 20);
    assert.equal(ids[0], "00000018-0007-4000-8000-000000000000", "the newest is first");
  });
});

test("an empty log says there is nothing to look into", { timeout: 60_000 }, async () => {
  await withPages(async ({ read }) => {
    const page = await read("/settings/diagnostics");
    assert.deepEqual(idsOf(page), []);
    assert.match(page, /最近没有失败或未执行的调用/);
  });
});

test("what is typed into the lookup is escaped and shown back whole, and a call of a deleted project has no link to its history", { timeout: 60_000 }, async () => {
  await withPages(async context => {
    seed(context);
    const { read, record } = context;
    const hostile = await read(`/settings/diagnostics?call=${encodeURIComponent('"><script>alert(1)</script>')}`);
    assert.doesNotMatch(hostile, /<script>alert\(1\)<\/script>/);
    assert.match(hostile, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    // Decision 91: what the person pasted is theirs, shown back as it is (as long as an address the HTTP server takes).
    const pasted = `${"x".repeat(5_000)}🙂${"y".repeat(5_000)}`;
    assert.ok((await read(`/settings/diagnostics?call=${encodeURIComponent(pasted)}`)).includes(pasted), "a long paste is echoed back whole");
    record(GONE, "test.fixture.gone", "已删项目的操作", { ok: false, code: "test.broken", message: "x" }, { project_id: "removed-project" });
    const gone = rowsOf(await read("/settings/diagnostics?call=f4000004"))[0]!;
    assert.match(gone, /已不存在的项目/);
    assert.doesNotMatch(gone, /href=/, "that project's call history would not open");
  });
});

test("diagnostics without a service observation keeps independent sections and offers no service actions", () => {
  const view: MolisWorkSettingsView = {
    section: "diagnostics", projects: [], runtimes: [], call_query: { text: "", min_length: 8 },
    diagnostics: { home_directory: tmpdir(), installation_state: "ready", version: null, release_directory: null, project_count: 0, launchers: [] },
    periodic_tasks: [{ id: "test", title: "Test task", owner: "test", interval_ms: 60_000, runs: 0, running: false, last_finished_at: null, last_error: null }],
  };
  const content = (page: MolisWorkSettingsView) => renderMolisWorkSettings(page).split("</main>")[0]!;
  const missing = content(view);
  assert.match(missing, /data-call-lookup/);
  assert.match(missing, /data-install-state="ready"/);
  assert.match(missing, /data-periodic-tasks/);
  assert.match(missing, /id="launcher-title"/);
  assert.doesNotMatch(missing, /web-service-title|web-service-state|data-web-service-action/);

  const running = content({ ...view, web_service: {
    provider: "macos-launchagent", state: "running", supported: true, owned: true, running: true,
    label: "Web", plist_path: "", command: [], stdout_log: "", stderr_log: "", message: "Service <observed>",
  } });
  assert.match(running, /id="web-service-state"/);
  assert.match(running, /Service &lt;observed&gt;/);
  assert.deepEqual([...running.matchAll(/data-web-service-action="([^"]+)"/g)].map(match => match[1]), ["restart", "stop", "remove"]);
});

test("the lookup keeps the settings context, and the installation API is not given the call rows", { timeout: 60_000 }, async () => {
  await withPages(async context => {
    seed(context);
    const { read, base, projectId } = context;
    const page = await read(`/settings/diagnostics?project=${projectId}`);
    assert.match(page, /id="web-service-state"/);
    const form = page.match(/<form[^>]*data-call-lookup[^>]*>/)?.[0] ?? "";
    assert.match(form, /action="\/settings\/diagnostics"/);
    assert.match(form, /method="get"/);
    assert.match(page, new RegExp(`<input type="hidden" name="project" value="${projectId}">`));
    assert.doesNotMatch(page, /name="desktop"/, "D6-01: no desktop flag rides in the form");
    const found = await read(`/settings/diagnostics?call=d4e5f607`);
    assert.match(rowsOf(found)[0]!, /href="\/settings\/history"/, "the link to a call history");
    const api = await (await fetch(base + "/api/settings/diagnostics")).json() as Record<string, unknown>;
    assert.deepEqual(Object.keys(api).sort(), ["home_directory", "installation_state", "launchers", "project_count", "release_directory", "version"],
      "the page's call rows are not part of the installation diagnostics, which other readers compare field by field");
  });
});

test("the call history shows the id of every row with a copy button, 未执行 for a refusal, and Molis Work for the Host's own calls", { timeout: 60_000 }, async () => {
  await withPages(async context => {
    seed(context);
    const { read, projectId } = context;
    const history = await read(`/settings/history?project=${projectId}`);
    assert.deepEqual(idsOf(history), [E3, C, B, A], "every row has its id (a folded one its newest)");
    const byId = (id: string) => rowsOf(history).find(row => row.includes(`data-molis-call-id="${id}"`))!;
    assert.match(byId(A), /<span class="is-unavailable">未执行<\/span>/);
    assert.match(byId(A), /· 你 ·/);
    assert.match(byId(C), /· Molis Work ·/, "a call the Host made for itself is not shown as the person's");
    assert.doesNotMatch(byId(C), /· 你 ·/);
    assert.match(byId(B), /<span class="is-unavailable">失败<\/span>/);
    assert.match(byId(A), /诊断编号 a1b2c3d4/);
    const lookup = byId(A).match(/href="([^"]+)"/)?.[1]!.replaceAll("&amp;", "&");
    assert.equal(lookup, `/settings/diagnostics?call=a1b2c3d4&project=${projectId}`);
    const result = await read(lookup);
    assert.deepEqual(idsOf(result), [A]);
    assert.ok(result.includes(`href="/settings/diagnostics?project=${projectId}"`));
    assert.match(history, /href="\/settings\/diagnostics[^"]*"/, "and the page says where to look an id up");
    assert.deepEqual(idsOf(await read("/settings/history")), [D]);
  });
});

test("104-2 a call row names its action and provider in the page's language, from the words it kept, on both call views", { timeout: 60_000 }, async () => {
  await withPages(async ({ read, projectId, record }) => {
    // An action and provider that name their words (`title_text`), and a Host action whose words the platform's library holds.
    record(A, "test.fixture.write", "保存设置", refused, {}, { provider_title: "要求、证据与认可",
      words: { title_text: { key: "workbench.periodic-tasks.project-schedules" }, provider: { kind: "system", title_text: { owner: "workbench", key: "workbench.provider.acceptance" } } } });
    record(B, "agent.evidence.check", "Check command receipts", refused, {}, { provider_id: "platform", provider_title: "", words: { provider: { kind: "system" } } });
    for (const path of ["/settings/diagnostics", `/settings/history?project=${projectId}`]) {
      for (const locale of ["zh", "en"] as const) {
        const rows = rowsOf(await read(path, locale));
        const row = (id: string) => rows.find(item => item.includes(`data-molis-call-id="${id}"`))!;
        assert.match(row(A), new RegExp(`<strong>${readWorkbenchText("workbench.periodic-tasks.project-schedules", locale)}</strong>`), `${path} ${locale}`);
        assert.ok(row(A).includes(readWorkbenchText("workbench.provider.acceptance", locale)), `${path} ${locale}: the provider in the page's language`);
        assert.ok(row(B).includes(`<strong>${readWorkbenchText("workbench.capability-library.platform--agent-evidence-check.title", locale)}</strong>`), `${path} ${locale}`);
      }
      // The words it was recorded in stay only where no key says otherwise.
      assert.doesNotMatch(rowsOf(await read(path, "en")).join(""), /保存设置|要求、证据与验收/u, path);
    }
  });
});

test("B27-UI-05/06 · F-01/F-02: both call views show local time and keep technical identifiers in details", { timeout: 60_000 }, async t => {
  const previousZone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  const first = "2026-11-04T06:19:41.939Z";
  const last = "2026-11-04T06:19:43.939Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(first) });
  await withPages(async ({ read, projectId, record }) => {
    record(A, "test.fixture.write", "新建目标", refused, { actor_id: "fixture-client", audience: "mcp", principal: { kind: "mcp_client", client_id: "fixture-client" } }, { provider_title: "Goals" });
    record(B, "missing.action", "missing.action", { ...refused, code: "actions.missing" }, {}, { provider_title: "", operation: "unknown" });
    const failed = { ok: false, code: "test.sync_failed", message: "无法读取 <目录>" };
    record(E1, "test.fixture.sync", "保存配置", failed);
    t.mock.timers.tick(2000);
    record(E2, "test.fixture.sync", "保存配置", { ...failed, message: "Another diagnostic for the same failure" });
    record(C, "test.fixture.run", "运行", { ok: false, code: "actions.model_required", message: "No configured model" });

    // VUX-52 / VUX-56 / VUX-58: the actual HTTP entry points share the same view and expose the diagnostic copy hook.
    for (const path of ["/settings/diagnostics", `/settings/history?project=${projectId}`]) {
      for (const locale of ["zh", "en"] as const) {
        const page = await read(path, locale);
        const byId = (id: string) => rowsOf(page).find(row => row.includes(`data-molis-call-id="${id}"`))!;
        const [main, details] = byId(A).split('<details class="capability-contract">');
        // The title is the one the call record kept, shown as recorded in both languages (batch 16 dropped the Chinese-keyed dictionary;
        // action titles in English are BL-455～463); the page's own words around it follow the language.
        assert.match(main!, locale === "en" ? /<strong>新建目标<\/strong>.*Not run.*Goals · MCP client/ : /<strong>新建目标<\/strong>.*未执行.*Goals · MCP 客户端/);
        assert.doesNotMatch(main!, /fixture-client|test\.fixture\.write|test\.disconnected|失败原因|Reason for failure/);
        assert.match(details!, locale === "en" ? /<summary>Technical details<\/summary>/ : /<summary>技术详情<\/summary>/);
        assert.match(details!, /test\.fixture\.write.*fixture-client/);
        assert.match(details!, /test\.disconnected/);
        assert.doesNotMatch(byId(A), /此原因不会被记录/);

        const [unknown, reference] = byId(B).split('<details class="capability-contract">');
        assert.match(unknown!, locale === "en" ? /<strong>Unrecognized action<\/strong>/ : /<strong>未识别的操作<\/strong>/);
        assert.doesNotMatch(unknown!, /missing\.action/);
        assert.match(reference!, /<code>missing\.action<\/code>/);

        const [folded, foldedDetails] = byId(E2).split('<details class="capability-contract">');
        const time = folded!.match(/<time datetime="([^"]+)">([^<]+)<\/time>/);
        assert.equal(time?.[1], last);
        if (locale === "en") {
          assert.match(time?.[2] ?? "", /^11\/3\/2026, 10:19:43 PM$/);
          assert.match(folded!, /Same result 2 times in a row, starting 11\/3\/2026, 10:19:41 PM/);
          // English takes its label separator from common.punctuation.label-separator (": ") since #2035.
          assert.match(folded!, /Reason for failure: /);
        } else {
          assert.match(time?.[2] ?? "", /^2026\/11\/3 22:19:43$/);
          assert.match(folded!, /连续 2 次相同结果，最早 2026\/11\/3 22:19:41/);
          assert.match(folded!, /失败原因：/);
        }
        assert.ok(folded!.includes(readErrorWord("common.error.internal", locale)));
        assert.doesNotMatch(byId(E2), /无法读取|&lt;目录&gt;|<目录>|Another diagnostic/);
        assert.ok(byId(C).includes(readErrorWord("common.error.model-required", locale)));
        assert.doesNotMatch(byId(C), /No configured model/);
        assert.doesNotMatch(folded!, /test\.sync_failed/);
        assert.match(foldedDetails!, /test\.sync_failed/);
      }
    }
    assert.deepEqual(idsOf(await read("/settings/diagnostics?call=e1000001")), [E1], "the earliest folded call remains findable");
  });
});

test("a complete call number shows every distinct step, including the earliest", { timeout: 60_000 }, async () => {
  await withPages(async ({ read, record }) => {
    for (let i = 0; i < 51; i++) record(A, "test.step." + i, "步骤 " + i, { ok: true });
    const page = await read("/settings/diagnostics?call=" + A);
    assert.deepEqual(idsOf(page), Array(51).fill(A));
    assert.match(page, /步骤 0</u);
  });
});
