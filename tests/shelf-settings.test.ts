import "./fixtures/host-provisions.js";
import { shelfTestAi, shelfTestReceipt } from "./shelf-test-ai.js";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readMaterialLocalPage } from "@molis-ai/molis-work-service-materials";
import {
  isShelfFailure,
  defaultPanelKeys,
  defaultShelfDeviceSettings,
  parseSettingsWriteBody,
  shortcutOutputName,
  shortcutSlotId,
} from "@molis-ai/molis-work-module-shelf";
import { directShelfActions, openTestShelfStore, saveShelfSettings, ShelfPluginRouteTable } from "./shelf-direct-actions.js";
import { createShelfRouteHandlers, shelfActions, shelfStorePorts } from "@molis-ai/molis-work-module-shelf/surface";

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
  assert.deepEqual(settings.panel_keys.hide, { code: "Escape", meta: false, ctrl: false, alt: false, shift: false });
  assert.deepEqual(settings.panel_keys.paste, { code: "KeyV", meta: true, ctrl: false, alt: false, shift: false });
  assert.deepEqual(settings.action_order, [
    "summarize", "extract_structure", "extract_text", "translate", "redact", "to_markdown", "combine",
  ]);
  assert.deepEqual(settings.hidden_actions, []);
});

test("the settings route refuses a half-written action and takes a good one", () => {
  const refusal = (body: unknown) => {
    const parsed = parseSettingsWriteBody(body);
    assert.ok("error" in parsed);
    return [parsed.error.code, parsed.error.text_key];
  };
  assert.deepEqual(refusal({ shortcuts: [{ name: "", prompt: "写点什么" }] }), ["shelf.invalid", "shelf.error.shortcut-name-required"]);
  assert.deepEqual(refusal({ shortcuts: [{ name: "摘要", prompt: "" }] }), ["shelf.invalid", "shelf.error.shortcut-prompt-required"]);
  assert.deepEqual(refusal({}), ["shelf.invalid", "shelf.error.settings-empty"]);
  const good = parseSettingsWriteBody({ shortcuts: [{ name: "抽联系人", prompt: "把联系人写成一张表。", kinds: ["pdf", "nope"] }] });
  assert.ok("ok" in good);
  assert.equal(good.ok.shortcuts?.[0]?.name, "抽联系人");
  assert.deepEqual(good.ok.shortcuts?.[0]?.kinds, ["pdf"]);
  assert.ok(good.ok.shortcuts?.[0]?.id);
});

test("words for a built-in action keep its name and its kinds, and one action takes only one set", () => {
  const parsed = parseSettingsWriteBody({ shortcuts: [{ id: "mine", name: "", prompt: "译得口语一点。", kinds: ["image"], replaces: "translate" }] });
  assert.ok("ok" in parsed);
  assert.deepEqual(parsed.ok.shortcuts, [{ id: "mine", name: "", prompt: "译得口语一点。", kinds: [], replaces: "translate" }]);
  for (const shortcuts of [
    [{ name: "", prompt: "x", replaces: "extract_text" }],
    [{ name: "", prompt: "x", replaces: "gone" }],
    [{ name: "", prompt: "x", replaces: "redact" }, { name: "", prompt: "y", replaces: "redact" }],
  ]) assert.ok("error" in parseSettingsWriteBody({ shortcuts }), JSON.stringify(shortcuts));
});

test("a run started from the page follows the words kept for that recipe at that moment; the same recipe asked for as an action is the built-in one", async () => withHome(async home => {
  const ran: (string | undefined)[] = [];
  const store = openTestShelfStore(home, {}, shelfTestAi(async input => { ran.push(input.shortcut?.prompt); return { text: "# Done", execution: shelfTestReceipt }; }));
  const actions = directShelfActions(shelfStorePorts(() => store, () => ({ available: true })));
  const routes = new ShelfPluginRouteTable(createShelfRouteHandlers({ actions }));
  const item = await store.admit({ filename: "报价.md", bytes: Buffer.from("总价 12 万元") });
  const fromPage = async () => (await routes.handle({ method: "POST", pathname: "/api/platform/shelf/jobs", query: new URLSearchParams(), body: { recipe: "translate", item_ids: [item.item_id], option_id: "ja" } }))!;
  assert.equal((await fromPage()).status, 200);
  await saveShelfSettings(store, { shortcuts: [{ id: "mine", name: "", prompt: "译得口语一点。", kinds: [], replaces: "translate" }] });
  assert.equal((await fromPage()).status, 200);
  await actions.invoke(shelfActions.generate, { recipe: "translate", item_ids: [item.item_id], option_id: "ja" });
  await saveShelfSettings(store, { shortcuts: [] });
  assert.equal((await fromPage()).status, 200, "restored meanwhile, it runs the built-in one instead of looking for words that are gone");
  assert.deepEqual(ran, [undefined, "译得口语一点。", undefined, undefined]);
}));

test("决定 91: a saved action keeps every action, its whole name and its whole instruction", () => {
  const name = "抽联系人并按公司分组".repeat(10);
  const prompt = `${"把材料里的每个联系人写成一行，列出姓名、公司、电话和邮箱。".repeat(200)}最后一句也在。`;
  const many = Array.from({ length: 45 }, (_, index) => ({ name: `${name}${index}`, prompt }));
  const parsed = parseSettingsWriteBody({ shortcuts: many });
  assert.ok("ok" in parsed);
  assert.equal(parsed.ok.shortcuts?.length, many.length, "no action is dropped from the list");
  assert.deepEqual(parsed.ok.shortcuts?.map((action) => [action.name, action.prompt]), many.map((action) => [action.name, action.prompt]));
});

test("panel keys save one slot at a time and keep the rest", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home);
    const saved = await saveShelfSettings(store, { panel_keys: { copy: { code: "KeyD", meta: true, ctrl: false, alt: false, shift: false } } });
    assert.deepEqual(saved.panel_keys.copy, { code: "KeyD", meta: true, ctrl: false, alt: false, shift: false });
    assert.deepEqual(saved.panel_keys.paste, defaultPanelKeys().paste);
    assert.equal(saved.drop_wheel_enabled, true);
  });
});

test("a saved shortcut action runs on the copy and writes 原名-动作.md", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, {}, shelfTestAi());
    const settings = await saveShelfSettings(store, {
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
      { code: "shelf.recipe_unavailable", text_key: "shelf.error.shortcut-unsupported", text_args: { name: "抽联系人" } },
    );
    await assert.rejects(
      store.runJob({ recipe: "shortcut", item_id: item.item_id, shortcut_id: "gone" }),
      { code: "shelf.recipe_unavailable", text_key: "shelf.error.shortcut-missing" },
    );
  });
});

test("the action bar order keeps known slots, drops strangers, and adopts new actions", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home);
    const saved = await saveShelfSettings(store, {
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

// 3C #53 (D-59 lenient parsing): a current-version catalog with partial settings and bad item rows isolates the bad rows
// and normalizes settings without rewriting the file on read.
test("a catalog with partial settings and invalid items skips bad items without bricking settings", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home);
    await store.admit({ filename: "旧.md", bytes: Buffer.from("旧材料", "utf8"), mime: "text/markdown" });
    const catalogPath = join(home, "plugin-files", "system.shelf", "catalog.json");
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as Record<string, unknown>;
    catalog.settings = { drop_wheel_enabled: false };
    for (const item of catalog.items as Record<string, unknown>[]) {
      delete item.status;
      delete item.failure_reason;
      delete item.source_item_ids;
    }
    const bytes = JSON.stringify(catalog);
    writeFileSync(catalogPath, bytes);
    const reopened = openTestShelfStore(home);
    const snapshot = reopened.snapshot();
    assert.deepEqual(snapshot.materials, []);
    assert.equal(snapshot.settings.drop_wheel_enabled, false);
    assert.equal(reopened.settings().drop_wheel_enabled, false);
    assert.equal(readFileSync(catalogPath, "utf8"), bytes, "read-time isolation does not rewrite the catalog");
  });
});

test("a folder comes in whole: children stay in place and a recipe gets the tree", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, {}, shelfTestAi());
    const folder = await store.admitFolder({
      name: "报价材料",
      entries: [
        { relative: "说明.md", bytes: Buffer.from("总价 12 万元。", "utf8"), mime: "text/markdown" },
        { relative: "附件/明细.md", bytes: Buffer.from("人力 8 万，硬件 4 万。", "utf8"), mime: "text/markdown" },
      ],
    });
    assert.equal(folder.kind, "folder");
    assert.equal(folder.children.length, 2);
    assert.equal(folder.children.some((child) => child.relative.includes("..")), false);
    assert.equal(folder.children.find((child) => child.relative === "附件/明细.md")?.name, "明细.md");

    await assert.rejects(
      () => store.admitFolder({
        name: "越界材料",
        entries: [
          { relative: "../逃逸.md", bytes: Buffer.from("不该出现", "utf8") },
        ],
      }),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.invalid",
    );

    const child = store.readChild(folder.item_id, "附件/明细.md");
    assert.match(child.bytes.toString("utf8"), /人力 8 万/u);
    assert.throws(
      () => store.readChild(folder.item_id, "不存在.md"),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.item_not_found",
    );

    const outcome = await store.runJob({ recipe: "summarize", item_id: folder.item_id });
    assert.equal(outcome.result?.name, "summary.md");
    assert.equal(store.readChild(folder.item_id, "附件/明细.md").bytes.toString("utf8"), "人力 8 万，硬件 4 万。", "the run left the folder's own files as they were");
  });
});

test("a catalog with a legacy job row isolates that job and keeps valid items usable", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home);
    const item = await store.admit({ filename: "旧.md", bytes: Buffer.from("旧材料", "utf8"), mime: "text/markdown" });
    const catalogPath = join(home, "plugin-files", "system.shelf", "catalog.json");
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
    writeFileSync(catalogPath, JSON.stringify(catalog));
    const reopened = openTestShelfStore(home);
    assert.deepEqual(reopened.snapshot().materials.map(entry => entry.item_id), [item.item_id]);
    assert.deepEqual(reopened.snapshot().running_jobs, []);
    await reopened.hide(item.item_id);
    assert.deepEqual(reopened.snapshot().materials, []);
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
    const store = openTestShelfStore(home, { readWebsite: readMaterialLocalPage });
    try {
      const page = await store.admitText(`http://127.0.0.1:${address.port}/page`);
      assert.equal(page.kind, "website");
      assert.equal(page.name, "报价说明.md");
      assert.match(page.preview_text ?? "", /# 报价说明/u);
      assert.match(page.preview_text ?? "", /总价 12 万元。/u);
      assert.doesNotMatch(page.preview_text ?? "", /导航/u);

      const dead = await store.admitText("http://127.0.0.1:1/missing");
      assert.equal(dead.kind, "website");
      assert.match(dead.preview_text ?? "", /No body text was captured|没有抓到正文/u);
      assert.match(dead.preview_text ?? "", /http:\/\/127\.0\.0\.1:1\/missing/u);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

test("ONB-22/29 Shelf writes only the declared device group, restores inheritance, and keeps its saved receipt after a manual edit", async () => {
  const { bindSettingsHandlers } = await import("@molis-ai/molis-work-plugin-sdk");
  const { shelfManifest } = await import("@molis-ai/molis-work-module-shelf/surface");
  const { shelfErrors } = await import("@molis-ai/molis-work-module-shelf");
  await withHome(async home => {
    // The model service as Shelf sees it, with one model that can be switched off.
    const ai = shelfTestAi(); let offlineModel: string | null = null;
    const status: typeof ai.status = selection => selection?.model_id === offlineModel ? { ...ai.status(selection), available: false, code: "actions.model_required", reason: "offline", text_key: "common.error.model-required" } : ai.status(selection);
    const store = openTestShelfStore(home, {}, { ...ai, status });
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
      "shelf.drop_wheel":false,"shelf.model":{provider_id:"test",model_id:"test-model"},
    };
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
      assert.deepEqual(restored,{values:[fallback],previous:{set:value}});
      assert.deepEqual(await write.handle(caller,request),{values:[current],previous:{inherit:true}});
      assert.deepEqual(await result(key),fallback);
    }
    // P1-06 / D6: two sequential writes carrying the same stale expected_revision (or omitting it) both succeed and return previous for undo.
    const staleRev = (await result("shelf.drop_wheel")).revision;
    const firstWheel = await write.handle(caller, { key: "shelf.drop_wheel", layer: "personal", expected_revision: staleRev, request_id: "lww-1", change: { set: false } }) as import("@molis-ai/molis-work-contracts/platform/settings").SettingsValues;
    assert.deepEqual(firstWheel.previous, { inherit: true });
    const secondWheel = await write.handle(caller, { key: "shelf.drop_wheel", layer: "personal", expected_revision: staleRev, request_id: "lww-2", change: { set: true } }) as import("@molis-ai/molis-work-contracts/platform/settings").SettingsValues;
    assert.deepEqual(secondWheel.previous, { set: false });
    const undoneWheel = await write.handle(caller, { key: "shelf.drop_wheel", layer: "personal", request_id: "lww-undo", change: secondWheel.previous! }) as import("@molis-ai/molis-work-contracts/platform/settings").SettingsValues;
    assert.deepEqual(undoneWheel.previous, { set: true });
    assert.equal(undoneWheel.values[0]?.state === "ok" && undoneWheel.values[0].value, false);
    await write.handle(caller, { key: "shelf.drop_wheel", layer: "personal", request_id: "lww-reset", change: { inherit: true } });
    const catalog=join(home,"plugin-files", "system.shelf","catalog.json"), before=readFileSync(catalog,"utf8");
    for(const [key,value] of [["shelf.model",{provider_id:"missing",model_id:"no-model"}],["shelf.action_bar",{hidden:[]}]] as const) {
      const current=await result(key);
      await assert.rejects(async () => write.handle(caller,{key,layer:"personal",expected_revision:current.revision,request_id:"invalid",change:{set:value}}),
        key === "shelf.model" ? { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" } : { code: "shelf.invalid" });
    }
    assert.equal(readFileSync(catalog,"utf8"),before);
    // SPC-04/07: a saved model that has gone offline stays the saved value (flagged unavailable); it can be replaced, and undoing the
    // replacement brings the offline choice back as it was instead of refusing it.
    const missing={provider_id:"test",model_id:"test-model"}, available={provider_id:"test",model_id:"other-model"};
    await saveShelfSettings(store,{model_selection:missing});
    offlineModel=missing.model_id;
    const offline=await result("shelf.model");
    assert.ok(offline.state==="ok" && offline.value_unavailable);assert.deepEqual(offline.value,missing);
    const replace={key:"shelf.model",layer:"personal",expected_revision:offline.revision,request_id:"replace-model",
      change:{set:available},recovery:{previous:{set:missing}}};
    await write.handle(caller,replace);
    const selected=await result("shelf.model");
    assert.ok(selected.state==="ok" && !selected.value_unavailable);assert.deepEqual(selected.value,available);
    await write.handle(caller,{...replace,request_id:"restore-model",expected_revision:selected.revision,
      change:{set:missing},recovery:{undo_of:"replace-model"}});
    const restored=await result("shelf.model");
    assert.ok(restored.state==="ok" && restored.value_unavailable);assert.deepEqual(restored.value,missing);
    assert.deepEqual(store.settings().model_selection,missing);
  });
});

test("RAC-2376 RAC-2377 W1-18-SHELF-FORMAT-01 current Shelf data reopens, bad entries are isolated, and foreign versions refuse snapshot/settings untouched", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home);
    const item = await store.admitText("Current copy", "current");
    const filename = join(home, "plugin-files", "system.shelf", "catalog.json"), current = readFileSync(filename, "utf8");
    assert.equal(JSON.parse(current).version, 1);
    assert.equal(openTestShelfStore(home).readFile(item.item_id).bytes.toString("utf8"), "Current copy");
    const changedVersion = JSON.parse(current); changedVersion.version = 99;
    const changedBytes = JSON.stringify(changedVersion); writeFileSync(filename, changedBytes);
    const foreign = openTestShelfStore(home);
    assert.throws(() => foreign.snapshot(), error => isShelfFailure(error) && error.code === "shelf.invalid_file" && error.text_key === "common.error.invalid");
    assert.throws(() => foreign.settings(), error => isShelfFailure(error) && error.code === "shelf.invalid_file" && error.text_key === "common.error.invalid");
    assert.equal(readFileSync(filename, "utf8"), changedBytes, "foreign version file stays untouched on disk (C-11)");
    const missingDigest = JSON.parse(current); delete missingDigest.items[0].copy_hash;
    const oldSource = JSON.parse(current); oldSource.items[0].artifact_source = { project_id: "project", reference: { artifact_id: "line", version: 1 } };
    const missingArray = JSON.parse(current); delete missingArray.items[0].source_item_ids;
    const missingVerdict = JSON.parse(current); delete missingVerdict.items[0].status;
    const missingChildren = JSON.parse(current); delete missingChildren.items[0].children;
    const renderedFailure = JSON.parse(current); renderedFailure.items[0].failure_reason = "Rendered diagnosis";
    const invalidArguments = JSON.parse(current); invalidArguments.items[0].failure_reason = { code: "shelf.job_failed", text_args: { name: [] } };
    const priorVersion = { version: 1, replication: null, items: [{ item_id: "prior-item", kind: "text", title: "Old" }] };
    for (const input of [priorVersion, missingDigest, oldSource, missingArray, missingVerdict, missingChildren, renderedFailure, invalidArguments]) {
      const bytes = JSON.stringify(input); writeFileSync(filename, bytes);
      const reopened = openTestShelfStore(home);
      assert.deepEqual(reopened.snapshot().materials, [], "single corrupted item is isolated and skipped (3C #53)");
      assert.equal(reopened.settings().drop_wheel_enabled, true);
      assert.equal(readFileSync(filename, "utf8"), bytes, "read-time isolation does not rewrite the file");
    }
    const missingJobArray = JSON.parse(current);
    missingJobArray.jobs = [{ job_id: "retained-job", item_id: item.item_id, option_id: null, runtime: "", status: "succeeded" }];
    const jobBytes = JSON.stringify(missingJobArray); writeFileSync(filename, jobBytes);
    const withBadJob = openTestShelfStore(home);
    assert.deepEqual(withBadJob.snapshot().materials.map(entry => entry.item_id), [item.item_id], "valid item survives a single bad job entry");
    assert.deepEqual(withBadJob.snapshot().running_jobs, []);
    assert.equal(readFileSync(filename, "utf8"), jobBytes);
    writeFileSync(filename, current);
    assert.equal((await openTestShelfStore(home).snapshot()).materials[0]?.item_id, item.item_id);
  });
});
