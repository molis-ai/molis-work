import { shelfTestAi, shelfTestReceipt } from "./shelf-test-ai.js";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readMaterialWebsite } from "../apps/local-host/dist/material-web.js";
import {
  isShelfFailure,
  defaultPanelKeys,
  defaultShelfDeviceSettings,
  parseSettingsWriteBody,
  shortcutOutputName,
  shortcutSlotId,
} from "@molis-ai/molis-work-module-shelf";
import { openTestShelfStore } from "./shelf-direct-actions.js";

const HELP_WITH_PRINT = [
  "Usage: claude [options] [prompt]",
  "  --print                 Print response and exit",
].join("\\n");

async function fakeAgent(bin: string, name: string, help: string, body: string): Promise<string> {
  await mkdir(bin, { recursive: true });
  const file = join(bin, name);
  await writeFile(file, `#!/bin/sh
if [ "$1" = "--help" ]; then
  printf '%b\\n' "${help}"
  exit 0
fi
${body}
`);
  chmodSync(file, 0o755);
  return file;
}

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "molis-work-shelf-settings-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test("a fresh device carries DropAgent's defaults: wheel on, panel keys, recipe bar", () => {
  const settings = defaultShelfDeviceSettings();
  assert.equal(settings.drop_wheel_enabled, true);
  assert.equal(settings.engine, "auto");
  assert.deepEqual(settings.panel_keys.hide, { code: "Escape", meta: false, ctrl: false, alt: false, shift: false });
  assert.deepEqual(settings.panel_keys.paste, { code: "KeyV", meta: true, ctrl: false, alt: false, shift: false });
  assert.deepEqual(settings.action_order, [
    "summarize", "extract_structure", "extract_text", "translate", "redact", "to_markdown", "combine",
  ]);
  assert.deepEqual(settings.hidden_actions, []);
});

test("the settings route refuses a half-written action or runtime and takes a good one", () => {
  assert.deepEqual(parseSettingsWriteBody({ shortcuts: [{ name: "", prompt: "写点什么" }] }), { error: "给这个动作起个名字" });
  assert.deepEqual(parseSettingsWriteBody({ shortcuts: [{ name: "摘要", prompt: "" }] }), { error: "写一句话说明要做什么" });
  assert.deepEqual(parseSettingsWriteBody({ custom_runtimes: [{ title: "内部 CLI", executable: "my-agent" }] }), { error: "填可执行文件的完整路径" });
  assert.deepEqual(parseSettingsWriteBody({ engine: "not-an-engine" }), { error: "这个 Runtime 不在名单里" });
  assert.deepEqual(parseSettingsWriteBody({}), { error: "请提供要保存的设置" });
  const good = parseSettingsWriteBody({ shortcuts: [{ name: "抽联系人", prompt: "把联系人写成一张表。", kinds: ["pdf", "nope"] }] });
  assert.ok("ok" in good);
  assert.equal(good.ok.shortcuts?.[0]?.name, "抽联系人");
  assert.deepEqual(good.ok.shortcuts?.[0]?.kinds, ["pdf"]);
  assert.ok(good.ok.shortcuts?.[0]?.id);
});

test("panel keys save one slot at a time and keep the rest", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { disabled: true });
    const saved = await store.saveSettings({ panel_keys: { copy: { code: "KeyD", meta: true, ctrl: false, alt: false, shift: false } } });
    assert.deepEqual(saved.panel_keys.copy, { code: "KeyD", meta: true, ctrl: false, alt: false, shift: false });
    assert.deepEqual(saved.panel_keys.paste, defaultPanelKeys().paste);
    assert.equal(saved.drop_wheel_enabled, true);
  });
});

test("terminal choice preserves all engines while automatic jobs use the shared model", async () => {
  await withHome(async (home) => {
    const bin = join(home, "bin");
    await fakeAgent(bin, "claude", HELP_WITH_PRINT, "exit 0");
    await fakeAgent(bin, "gemini", "Usage: gemini\\n  --prompt <text>", "exit 0");
    const store = openTestShelfStore(home, { pathEnvironment: bin }, {}, shelfTestAi());
    assert.equal((await store.runtime()).runtime_key, "claude");
    await store.saveSettings({ engine: "gemini" });
    assert.equal((await store.runtime()).runtime_key, "gemini");

    const custom = await fakeAgent(bin, "house-agent", "Usage: house-agent", `printf '%s\\n' "# 摘要" "" "这份材料的重点。" > summary.md`);
    await store.saveSettings({ custom_runtimes: [{ id: "house", title: "House CLI", executable: custom, kind: "cli" }] });
    await store.saveSettings({ engine: "custom:house" });
    const runtime = await store.runtime();
    assert.equal(runtime.runtime_key, "custom:house");
    assert.equal(runtime.can_run_job, false);
    assert.equal(runtime.capability_pending, true);
    assert.equal(runtime.catalog.some((entry) => entry.runtime_key === "custom:house"), true);
    assert.equal(runtime.catalog.find((entry) => entry.runtime_key === "codex")?.executable, "");

    const item = await store.admit({ filename: "报价.md", bytes: Buffer.from("总价 12 万元。", "utf8"), mime: "text/markdown" });
    const outcome = await store.runJob({ recipe: "summarize", item_id: item.item_id });
    assert.equal(outcome.result?.name, "summary.md");
    assert.equal(outcome.job.runtime, "prologue");
  });
});

test("a saved shortcut action runs on the copy and writes 原名-动作.md", async () => {
  await withHome(async (home) => {
    const bin = join(home, "bin");
    await fakeAgent(bin, "claude", HELP_WITH_PRINT, `printf '%s\\n' "# 联系人" "" "张三 · 13800000000" > 报价-抽联系人.md`);
    const store = openTestShelfStore(home, { pathEnvironment: bin }, {}, shelfTestAi());
    const settings = await store.saveSettings({
      shortcuts: [{ id: "act1", name: "抽联系人", prompt: "把材料里的联系人写成一张表。", kinds: ["markdown", "pdf"] }],
    });
    assert.deepEqual(settings.action_order.at(-1), shortcutSlotId("act1"));

    const item = await store.admit({ filename: "报价.md", bytes: Buffer.from("联系人：张三 13800000000", "utf8"), mime: "text/markdown" });
    const outcome = await store.runJob({ recipe: "shortcut", item_id: item.item_id, shortcut_id: "act1" });
    assert.equal(outcome.result?.name, shortcutOutputName("报价.md", "抽联系人"));
    assert.equal(outcome.result?.name, "报价-抽联系人.md");
    assert.deepEqual(outcome.job.execution, shelfTestReceipt);

    const image = await store.admit({ filename: "图.png", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]), mime: "image/png" });
    await assert.rejects(
      store.runJob({ recipe: "shortcut", item_id: image.item_id, shortcut_id: "act1" }),
      (error: Error) => error.message === "选中的材料不能用「抽联系人」",
    );
    await assert.rejects(
      store.runJob({ recipe: "shortcut", item_id: item.item_id, shortcut_id: "gone" }),
      (error: Error) => error.message === "这个快捷动作已经不在了",
    );
  });
});

test("the action bar order keeps known slots, drops strangers, and adopts new actions", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { disabled: true });
    const saved = await store.saveSettings({
      shortcuts: [{ id: "act1", name: "抽联系人", prompt: "写成一张表。", kinds: ["markdown"] }],
      action_order: ["combine", "made-up", "summarize"],
      hidden_actions: ["redact"],
    });
    assert.equal(saved.action_order[0], "combine");
    assert.equal(saved.action_order[1], "summarize");
    assert.equal(saved.action_order.includes("made-up"), false);
    assert.equal(saved.action_order.includes(shortcutSlotId("act1")), true);
    assert.deepEqual(saved.hidden_actions, ["redact"]);
    assert.equal((await store.snapshot()).settings.action_order.includes("extract_text"), true);
  });
});

// W1-18-SHELF-FORMAT-01: a catalog is read only in its current shape; an older one is refused and left as it is (no read-time
// defaults, specs/archive/repository-anti-corruption §4.1). Stored catalogs are brought to the current shape by maintenance instead.
test("an old catalog without the new settings is refused and left unchanged", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { disabled: true });
    await store.admit({ filename: "旧.md", bytes: Buffer.from("旧材料", "utf8"), mime: "text/markdown" });
    const catalogPath = join(home, "shelf", "catalog.json");
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as Record<string, unknown>;
    catalog.settings = { drop_wheel_enabled: false };
    for (const item of catalog.items as Record<string, unknown>[]) {
      delete item.status;
      delete item.failure_reason;
      delete item.source_item_ids;
    }
    const bytes = JSON.stringify(catalog);
    writeFileSync(catalogPath, bytes);
    const reopened = openTestShelfStore(home, { disabled: true });
    await assert.rejects(() => reopened.snapshot(), error => isShelfFailure(error) && error.code === "shelf.invalid_file");
    assert.equal(readFileSync(catalogPath, "utf8"), bytes, "the refused catalog is not rewritten");
  });
});

test("a folder comes in whole: children stay in place and a recipe gets the tree", async () => {
  await withHome(async (home) => {
    const bin = join(home, "bin");
    await fakeAgent(bin, "claude", HELP_WITH_PRINT, `printf '%s\\n' "# 合稿" "" "读了整棵树。" > summary.md`);
    const store = openTestShelfStore(home, { pathEnvironment: bin }, {}, shelfTestAi());
    const folder = await store.admitFolder({
      name: "报价材料",
      entries: [
        { relative: "说明.md", bytes: Buffer.from("总价 12 万元。", "utf8"), mime: "text/markdown" },
        { relative: "附件/明细.md", bytes: Buffer.from("人力 8 万，硬件 4 万。", "utf8"), mime: "text/markdown" },
        { relative: "../逃逸.md", bytes: Buffer.from("不该出现", "utf8") },
      ],
    });
    assert.equal(folder.kind, "folder");
    assert.equal(folder.children.length, 3);
    assert.equal(folder.children.some((child) => child.relative.includes("..")), false);
    assert.equal(folder.children.find((child) => child.relative === "附件/明细.md")?.name, "明细.md");

    const child = store.readChild(folder.item_id, "附件/明细.md");
    assert.match(child.bytes.toString("utf8"), /人力 8 万/u);
    assert.throws(
      () => store.readChild(folder.item_id, "不存在.md"),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.item_not_found",
    );

    const outcome = await store.runJob({ recipe: "summarize", item_id: folder.item_id });
    assert.equal(outcome.result?.name, "summary.md");
    const staged = join(home, "shelf", "jobs", outcome.job.job_id, "input", "报价材料", "附件", "明细.md");
    assert.equal(readFileSync(staged, "utf8"), "人力 8 万，硬件 4 万。");
  });
});

test("a catalog whose jobs predate multi-material runs is refused and left unchanged", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { disabled: true });
    const item = await store.admit({ filename: "旧.md", bytes: Buffer.from("旧材料", "utf8"), mime: "text/markdown" });
    const catalogPath = join(home, "shelf", "catalog.json");
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as Record<string, unknown>;
    catalog.jobs = [{
      job_id: "job_old",
      recipe: "extract_text",
      status: "succeeded",
      item_id: item.item_id,
      result_item_id: null,
      isolation: "本机抽字，不调用 Agent",
      error: null,
      created_at: new Date().toISOString(),
      finished_at: new Date().toISOString(),
    }];
    const bytes = JSON.stringify(catalog);
    writeFileSync(catalogPath, bytes);
    const reopened = openTestShelfStore(home, { disabled: true });
    await assert.rejects(() => reopened.hide(item.item_id), error => isShelfFailure(error) && error.code === "shelf.invalid_file");
    assert.equal(readFileSync(catalogPath, "utf8"), bytes, "the refused catalog is not rewritten");
  });
});

test("a link is shelved as a captured page, and a dead link still lands with its URL", async () => {
  await withHome(async (home) => {
    const server = createServer((request, response) => {
      if (request.url === "/page") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("<html><head><title>报价说明</title></head><body><nav>导航</nav><main><h1>报价</h1><p>总价 12 万元。</p></main></body></html>");
        return;
      }
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const store = openTestShelfStore(home, { disabled: true }, { readWebsite: readMaterialWebsite });
    try {
      const page = await store.admitText(`http://127.0.0.1:${address.port}/page`);
      assert.equal(page.kind, "website");
      assert.equal(page.name, "报价说明.md");
      assert.match(page.preview_text ?? "", /# 报价说明/u);
      assert.match(page.preview_text ?? "", /总价 12 万元。/u);
      assert.doesNotMatch(page.preview_text ?? "", /导航/u);

      const dead = await store.admitText("http://127.0.0.1:1/missing");
      assert.equal(dead.kind, "website");
      assert.match(dead.preview_text ?? "", /没有抓到正文/u);
      assert.match(dead.preview_text ?? "", /http:\/\/127\.0\.0\.1:1\/missing/u);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

test("passive snapshots and automatic jobs never launch terminal CLIs", async () => {
  await withHome(async home => {
    const bin = join(home, "bin");
    await mkdir(bin, { recursive: true });
    const chosen = join(bin, "claude");
    const other = join(bin, "gemini");
    const marker = join(home, "chosen-starts");
    const otherMarker = join(home, "other-starts");
    await writeFile(chosen, `#!/bin/sh
printf 'start\\n' >> '${marker}'
if [ "$1" = "--help" ]; then
  printf '%s\\n' '--print'
else
  printf '# Summary\\n' > summary.md
fi
`, { mode: 0o700 });
    await writeFile(other, `#!/bin/sh\nprintf start > '${otherMarker}'\n`, { mode: 0o700 });
    const store = openTestShelfStore(home, { pathEnvironment: bin }, {}, shelfTestAi());
    await store.saveSettings({ engine: "claude" });
    const item = await store.admit({ filename: "note.md", bytes: Buffer.from("A local fixture"), mime: "text/markdown" });
    for (let index = 0; index < 3; index++) {
      const snapshot = await store.snapshot();
      assert.equal(snapshot.runtime.can_run_job, false);
      assert.equal(snapshot.runtime.capability_pending, true);
      assert.equal(snapshot.recipes.find(entry => entry.recipe === "summarize")?.available, true);
      assert.ok(snapshot.runtime.catalog.filter(entry => entry.executable).every(entry => entry.capability_pending));
    }
    assert.throws(() => readFileSync(marker), { code: "ENOENT" });
    assert.throws(() => readFileSync(otherMarker), { code: "ENOENT" });
    const outcome = await store.runJob({ recipe: "summarize", item_id: item.item_id });
    assert.equal(outcome.result?.name, "summary.md");
    assert.throws(() => readFileSync(marker), { code: "ENOENT" });
    assert.throws(() => readFileSync(otherMarker), { code: "ENOENT" });
  });
});


test("ONB-22/29 Shelf writes only the declared device group, restores inheritance, and keeps its saved receipt after a manual edit", async () => {
  const { bindSettingsHandlers } = await import("@molis-ai/molis-work-plugin-sdk");
  const { shelfManifest } = await import("@molis-ai/molis-work-module-shelf/surface");
  const { shelfErrors } = await import("@molis-ai/molis-work-module-shelf");
  await withHome(async home => {
    const store = openTestShelfStore(home, { disabled: true }, {}, shelfTestAi());
    const declaration = shelfManifest.settings_entries!;
    const ref = (id: string) => shelfManifest.actions!.find(action => action.capability_id === id)!;
    const { read, write } = bindSettingsHandlers({ read: ref(declaration.read.capability_id), write: ref(declaration.write.capability_id) } as import("@molis-ai/molis-work-plugin-sdk").SettingsActions,
      declaration, { owner_id:"shelf-install-1", errors:{setting_invalid:shelfErrors.invalid,setting_conflict:shelfErrors.conflict},
        read: (_scope, keys) => store.preferences.read(keys), withWriteTransaction:(scope, run)=>store.preferences.withWriteTransaction(scope, run) });
    const caller = { actor_id:"user", audience:"user", principal: { kind: "human", entry: "workbench" }, project_id:null, beforeEffect:async()=>{} } as import("@molis-ai/molis-work-contracts/platform/actions").ActionExecutionContext;
    const defaults=defaultShelfDeviceSettings();
    const proposals = {
      "shelf.hotkeys": {...defaults.hotkeys, toggle:{...defaults.hotkeys.toggle,key_code:14}},
      "shelf.panel_keys": {...defaults.panel_keys, hide:{...defaults.panel_keys.hide,code:"KeyH"}},
      "shelf.action_bar": {shortcuts:[{id:"note",name:"Note",kinds:["text"],prompt:"Make a note"}],action_order:[...defaults.action_order,"shortcut:note"],hidden_actions:[defaults.action_order[0]]},
      "shelf.drop_wheel":false,"shelf.engine":"custom:local","shelf.model":{provider_id:"test",model_id:"test-model"},
    };
    await store.saveSettings({custom_runtimes:[{id:"local",title:"Local",executable:"/local/fake-tool",kind:"tui"}]});
    const result = async (key: string) => ((await read.handle(caller,{keys:[key]})) as import("@molis-ai/molis-work-contracts/platform/settings").SettingsValues).values[0]!;
    for(const [key, value] of Object.entries(proposals)) {
      const initial=await result(key);
      assert.equal(initial.state==="ok" && initial.source,"provider_default",key);
      const request={key,layer:"personal",expected_revision:initial.revision,request_id:"choose-"+key,change:{set:value}};
      await write.handle(caller,request);
      const current=await result(key);
      assert.ok(current.state==="ok");assert.deepEqual(current.value,value,key);
      const restored=await write.handle(caller,{...request,request_id:"undo-"+key,expected_revision:current.revision,change:{inherit:true}});
      const fallback=await result(key);
      assert.ok(fallback.state==="ok");assert.equal(fallback.source,"provider_default",key);
      assert.deepEqual(fallback.value,initial.state==="ok" && initial.value,key);
      assert.deepEqual(restored,{values:[fallback]});
      assert.deepEqual(await write.handle(caller,request),{values:[current]});
      assert.deepEqual(await result(key),fallback);
    }
    const catalog=join(home,"shelf","catalog.json"), before=readFileSync(catalog,"utf8");
    for(const [key,value] of [["shelf.engine","custom:missing"],["shelf.model",{provider_id:"missing",model_id:"no-model"}],["shelf.action_bar",{custom_runtimes:[]}]] as const) {
      const current=await result(key);
      await assert.rejects(async () => write.handle(caller,{key,layer:"personal",expected_revision:current.revision,request_id:"invalid",change:{set:value}}),{code:"shelf.invalid"});
    }
    assert.equal(readFileSync(catalog,"utf8"),before);
    assert.equal(store.settings().custom_runtimes[0]?.executable,"/local/fake-tool");
    // SPC-04/07: recovering an old terminal selection does not reinstall or start the removed tool.
    await store.saveSettings({engine:"custom:local"});
    await store.saveSettings({custom_runtimes:[]});
    const offline = await result("shelf.engine");
    assert.ok(offline.state === "ok" && offline.value_unavailable);
    const replace = {key:"shelf.engine",layer:"personal",expected_revision:offline.revision,request_id:"replace-tool",
      change:{set:"auto"},recovery:{previous:{set:"custom:local"}}};
    await write.handle(caller,replace);
    const selected = await result("shelf.engine");
    await write.handle(caller,{...replace,request_id:"restore-tool",expected_revision:selected.revision,
      change:{set:"custom:local"},recovery:{undo_of:"replace-tool"}});
    const restored = await result("shelf.engine");
    assert.ok(restored.state === "ok" && restored.value_unavailable);
    assert.equal(restored.value,"custom:local");
    assert.deepEqual(store.settings().custom_runtimes,[]);
  });
});
