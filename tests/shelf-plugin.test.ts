import { SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { extractMaterial } from "@molis-ai/molis-work-service-materials";
import { openPluginOwnerFiles } from "../apps/local-host/dist/plugin-owner-files.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { ownedContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { BASELINE_SKIN, INTERACTION_TEXTURE_STYLES, renderSkinScope } from "@molis-ai/molis-work-design-system";
import {
  openShelfService,
  CLIPBOARD_LIMIT,
  SAMPLE_PDF_TEXT,
  isShelfFailure,
  clipFingerprint,
  clipLabel,
  createExtractablePdf,
  hashBytes,
  isConcealedClipboard,
  isEditableShelfItem,
  initializeShelfFiles,
} from "@molis-ai/molis-work-module-shelf";
import {
  SHELF_STYLES,
  SHELF_CLIENT_FACTORY_SCRIPT,
  SHELF_UI_CONTRIBUTION_ID,
  SHELF_ACTION_PERMISSIONS,
  createShelfActionHandlers,
  renderShelfWorkbench as drawShelfWorkbench,
  shelfActions,
  shelfAiPorts,
  shelfManifest,
  shelfStorePorts,
  shelfSurface,
  shelfUiContribution,
  type ShelfListModel,
  type ShelfUiModel,
  SHELF_OWNER_FILES,
} from "@molis-ai/molis-work-module-shelf/surface";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { renderMolisWorkWorkbenchStylesheet } from "./workbench-renderer-fixture.js";
import type { PluginOwnerFilesClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openTestShelfFiles, openTestShelfStore } from "./shelf-direct-actions.js";
import { shelfTestAi, shelfTestReceipt } from "./shelf-test-ai.js";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { releaseHomeTables, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { pagePack, pageText } from "./fixtures/page-text.js";

const shelfWords = pluginPackageText(shelfManifest);
assert.ok(shelfWords);
const drawShelf = <T>(draw: () => T, locale = "zh"): T => runWithLocale(locale, () => runWithRegisteredText(shelfWords, draw));
const renderShelfWorkbench = (view: ShelfListModel) => drawShelf(() => drawShelfWorkbench(view));

const primitives: ShelfUiModel["primitives"] = {
  escape: (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;"),
  // The page's words are stable keys; the test reads the Chinese of each.
  text: pageText("zh", "shelf"),
};

function model(overrides: Partial<ShelfListModel> = {}): ShelfListModel {
  return {
    materials: [],
    results: [],
    clipboard: [],
    selected_id: null,
    primitives,
    ...overrides,
  };
}

/** The key the Shelf page says a Chinese text by: its client carries the key, and the Host shows the words of the person's language. */
const chineseWords = Object.entries(pagePack("shelf", "zh").messages);
const englishWords = pagePack("shelf", "en").messages;
const keyOf = (zh: string): string => chineseWords.find(([, text]) => text === zh)?.[0] ?? assert.fail(`no key says "${zh}"`);
const english = (zh: string): string | undefined => {
  const word = englishWords[keyOf(zh)];
  return typeof word === "string" ? word : undefined;
};
const clientSays = (zh: string) => SHELF_CLIENT_FACTORY_SCRIPT.includes(keyOf(zh));

/** The platform's original-file registry as the store sees it (Shelf S3): the path the request offered stays here, never in Shelf's catalog. */
function platformOriginals(offered: () => string) {
  const paths = new Map<string, string>();
  return {
    claimOriginal: async (itemId: string) => { paths.set(itemId, offered()); },
    readOriginal: async (itemId: string) => {
      const path = paths.get(itemId);
      if (!path) throw Object.assign(new Error("没有登记原件"), { code: "material.original.not_registered" });
      return { bytes: readFileSync(path) };
    },
    releaseOriginal: async (itemId: string) => { paths.delete(itemId); },
  };
}

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "molis-work-shelf-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test("empty shelf seeds a real extractable sample PDF and keeps origin hash", async () => {
  await withHome(async (home) => {
    await openTestShelfFiles(home).write(initializeShelfFiles);
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const snapshot = await store.snapshot();
    assert.equal(snapshot.materials.length, 1);
    assert.equal(snapshot.materials[0]?.name, "试用示例.pdf");
    assert.equal(snapshot.materials[0]?.kind, "pdf");
    assert.equal(snapshot.results.length, 0);
    assert.equal(snapshot.recipes.find((item) => item.recipe === "extract_text")?.available, true);
    assert.equal(snapshot.recipes.find((item) => item.recipe === "summarize")?.available, false);
    const origin = snapshot.materials[0]!;
    assert.equal("origin_realpath" in origin, false);
    const { job, result, origin_hash } = await store.runJob({ recipe: "extract_text", item_id: origin.item_id });
    assert.equal(job.status, "succeeded");
    assert.equal(origin_hash, origin.origin_hash);
    assert.equal(result?.name, "pdf.md");
    assert.equal(result?.group, "result");
    assert.match(result?.preview_text ?? "", new RegExp(SAMPLE_PDF_TEXT));
    const copy = store.readFile(origin.item_id);
    assert.equal(hashBytes(copy.bytes), origin.origin_hash);
    assert.deepEqual(readdirSync(join(home, "plugin-files", "system.shelf")).sort(), ["catalog.json", "files"], "a run keeps nothing beside the shelf's own copies");
    assert.equal((await store.snapshot()).results[0]?.name, "pdf.md");
  });
});

test("admitting a local file copies bytes and refuses to write if the original hash changes", async () => {
  await withHome(async (home) => {
    const originPath = join(home, "quote.pdf");
    const store = openTestShelfStore(home, { extract: extractMaterial, ...platformOriginals(() => originPath) });
    const bytes = createExtractablePdf("Quote for the shelf copy.");
    await writeFile(originPath, bytes);
    const item = await store.admit({ filename: "quote.pdf", bytes, mime: "application/pdf" });
    await store.claimOriginal(item.item_id);
    assert.equal(item.origin_hash, hashBytes(bytes));
    await store.runJob({ recipe: "extract_text", item_id: item.item_id });
    assert.equal(hashBytes(readFileSync(originPath)), item.origin_hash);
    await writeFile(originPath, createExtractablePdf("changed original"));
    await assert.rejects(
      store.runJob({ recipe: "extract_text", item_id: item.item_id }),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.origin_changed" && error.text_key === "shelf.error.original-changed",
    );
    await assert.rejects(
      store.runJob({ recipe: "summarize", item_id: item.item_id }),
      { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" },
    );
  });
});

test("a folder over 32 MB is refused whole with a message that says how to split it (64 MB → 32 MB, Shelf S3)", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const half = Buffer.alloc(16 * 1024 * 1024, 0x61);
    await assert.rejects(store.admitFolder({ name: "big", entries: [{ relative: "a.txt", bytes: half }, { relative: "b.txt", bytes: half }, { relative: "c.txt", bytes: Buffer.from("x") }] }),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.too_large" && error.text_key === "shelf.admit.this-folder-is-over-32");
    assert.equal((await store.snapshot()).materials.length, 0, "nothing of a refused folder lands on the shelf");
    const fits = await store.admitFolder({ name: "fits", entries: [{ relative: "a.txt", bytes: half }, { relative: "b.txt", bytes: half }] });
    assert.equal(fits.size_bytes, 32 * 1024 * 1024);
  });
});

test("F-modules-server-16/17 artifact_source dedupes across empty project_path with backfill and admitFolder rejects duplicate/prefix-conflict paths and malformed base64", async () => {
  const { createShelfActionHandlers, shelfActions } = await import("@molis-ai/molis-work-module-shelf/surface");
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const syncedSource = {
      project_id: "proj-1", project_path: "",
      reference: { version_uuid: "fd42dcb3-8167-4a6a-bd98-2a4112b35eb0" },
      producer_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", content_hash: "a".repeat(64),
    };
    const first = await store.admit({ filename: "report.md", bytes: Buffer.from("body"), mime: "text/markdown", artifact_source: syncedSource });
    const second = await store.admit({ filename: "report.md", bytes: Buffer.from("body"), mime: "text/markdown", artifact_source: { ...syncedSource, project_path: "/projects/proj-1" } });
    assert.equal(second.item_id, first.item_id, "re-receiving after cross-device sync must not duplicate the copy");
    assert.equal(second.artifact_source?.project_path, "/projects/proj-1", "re-receiving backfills local project_path");

    // Duplicate normalized paths ("a.txt" and "./a.txt") and file/directory prefix conflicts ("dir" and "dir/file.txt") are refused.
    await assert.rejects(
      store.admitFolder({ name: "dup", entries: [{ relative: "a.txt", bytes: Buffer.from("1") }, { relative: "./a.txt", bytes: Buffer.from("2") }] }),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.invalid",
    );
    await assert.rejects(
      store.admitFolder({ name: "prefix", entries: [{ relative: "dir", bytes: Buffer.from("1") }, { relative: "dir/file.txt", bytes: Buffer.from("2") }] }),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.invalid",
    );

    // Action handler rejects malformed base64 strictly.
    const handlers = createShelfActionHandlers({
      snapshot: () => store.snapshot(), settings: () => store.settings(),
      admit: i => store.admit(i), admitText: (b, t, c) => store.admitText(b, t, c), captureUrl: u => store.captureUrl(u),
      claimOriginal: id => store.claimOriginal(id), admitFolder: i => store.admitFolder(i),
      readChild: (id, r) => store.readChild(id, r), seedSample: () => store.seedSample(), hide: id => store.hide(id),
      deleteCopy: id => store.deleteCopy(id), runJob: i => store.runJob(i), tryRecipe: i => store.tryRecipe(i), cancelJob: id => store.cancelJob(id),
      useAsMaterial: id => store.useAsMaterial(id), addClipboard: (b, e) => store.addClipboard(b, e),
      clipboardToMaterial: id => store.clipboardToMaterial(id), deleteClipboard: id => store.deleteClipboard(id),
      writeCopy: (id, t, h) => store.writeCopy(id, t, h), readFile: id => store.readFile(id), openFile: id => store.openFile(id),
    });
    const admitFolderHandler = handlers.find(h => h.capability_id === shelfActions.admitFolder.capability_id)!;
    const caller = { actor_id: "user", project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [], beforeEffect: async () => {} };
    await assert.rejects(
      async () => admitFolderHandler.handle(caller, { name: "bad", entries: [{ relative: "a.txt", bytes_base64: "not-valid-base64!!" }] }),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.invalid",
    );
  });
});

test("决定 91: a long copied text is kept whole in the clipboard history and in the material made from it", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    // Over the old 256 KB cut, with a three-byte character sitting across that boundary.
    const body = `${"a".repeat(256 * 1024 - 1)}报${"第二段。".repeat(5_000)}结尾`;
    const clip = await store.addClipboard(`  ${body}\n`);
    assert.equal(clip?.body, body, "only the invisible edges are trimmed");
    const material = await store.clipboardToMaterial(clip!.clip_id);
    assert.equal(store.readFile(material.item_id).bytes.toString("utf8"), body);
  });
});

test("decision 91: a long copied text is kept whole with no title cut from it; only its listed label is short", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const body = `第一行  说明\n\n${"段落内容。".repeat(40)}\n结尾`;
    const clip = (await store.addClipboard(body))!;
    assert.equal(clip.body, body, "the spaces and line breaks inside are kept");
    assert.equal("title" in clip, false, "no title is stored beside the text");
    const label = clipLabel(clip);
    assert.ok(label.length < body.length && label.startsWith("第一行 说明 段落内容。"), `listed on one short line: ${label}`);
    const material = await store.clipboardToMaterial(clip.clip_id);
    assert.equal(store.readFile(material.item_id).bytes.toString("utf8"), body, "the material holds the whole text");
    assert.equal(material.name.includes("段落内容"), false, "the material is not named by a cut of the text");
    // Looks long but is not: a short line is listed as it is.
    assert.equal(clipLabel((await store.addClipboard("短的一行"))!), "短的一行");
  });
});

test("hide, delete, clipboard, and use-as-material keep copies off the original path", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const item = await store.admitText("clipboard body for the shelf", "note");
    await store.addClipboard("https://example.com/page");
    await store.addClipboard("plain clip");
    const snapshot = await store.snapshot();
    assert.equal(snapshot.clipboard[0]?.kind, "text");
    assert.equal(clipLabel(snapshot.clipboard[0]!), "plain clip");
    assert.equal(snapshot.clipboard[1]?.kind, "url");
    assert.equal(clipLabel(snapshot.clipboard[1]!), "example.com", "a link is listed by its site");
    assert.equal(snapshot.clipboard[1]?.body, "https://example.com/page", "and keeps the whole address");
    assert.equal(snapshot.current_clip_id, snapshot.clipboard[0]?.clip_id);
    const joined = await store.clipboardToMaterial(snapshot.clipboard[0]!.clip_id);
    assert.equal(joined.group, "material");
    await store.hide(item.item_id);
    assert.equal((await store.snapshot()).materials.some((entry) => entry.item_id === item.item_id), false);
    assert.equal((await store.snapshot()).materials.some((entry) => entry.name === "试用示例.pdf"), false);
    const quote = await store.admit({
      filename: "quote.pdf",
      bytes: createExtractablePdf("Clipboard follow-up quote."),
      mime: "application/pdf",
    });
    const extracted = await store.runJob({ recipe: "extract_text", item_id: quote.item_id });
    const reused = await store.useAsMaterial(extracted.result!.item_id);
    assert.equal(reused.group, "material");
    await store.deleteCopy(joined.item_id);
    assert.equal(existsSync(join(home, "plugin-files", "system.shelf", joined.relative_path)), false);
    const urlItem = await store.clipboardToMaterial(snapshot.clipboard[1]!.clip_id);
    // A link is captured as a page: the fetch fails offline, the link still lands.
    assert.equal(urlItem.kind, "website");
    assert.match(urlItem.preview_text ?? "", /https:\/\/example\.com\/page/);
    const site = await store.admit({
      filename: "Example Domain.md",
      bytes: Buffer.from("# Example Domain\n\nhttps://example.com/\n\nHello\n", "utf8"),
      mime: "text/x-shelf-website",
    });
    assert.equal(site.kind, "website");
    assert.equal(site.mime, "text/x-shelf-website");
    assert.match(site.preview_text ?? "", /https:\/\/example.com\//);
  });
});

test("clipboard history dedupes, caps at 10, skips concealed types, and deletes records", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const first = await store.addClipboard("https://example.com/page");
    const again = await store.addClipboard("https://example.com/page");
    assert.equal(again?.clip_id, first?.clip_id);
    assert.equal((await store.snapshot()).clipboard.length, 1);
    assert.equal((await store.snapshot()).clipboard[0]?.fingerprint, clipFingerprint("url", "https://example.com/page"));
    assert.equal(await store.addClipboard("secret password", { types: ["org.nspasteboard.ConcealedType"] }), null);
    assert.equal(isConcealedClipboard(["org.nspasteboard.ConcealedType"]), true);
    assert.equal((await store.snapshot()).clipboard.length, 1);
    assert.equal((await store.snapshot()).current_clip_id, null);
    await store.addClipboard("https://example.com/page");
    for (let index = 0; index < CLIPBOARD_LIMIT; index += 1) {
      await store.addClipboard(`clip body ${index}`);
    }
    const snapshot = await store.snapshot();
    assert.equal(snapshot.clipboard.length, CLIPBOARD_LIMIT);
    assert.equal(snapshot.clipboard[0]?.body, `clip body ${CLIPBOARD_LIMIT - 1}`);
    assert.equal(snapshot.clipboard.some((clip) => clip.kind === "url"), false);
    await store.deleteClipboard(snapshot.clipboard[0]!.clip_id);
    assert.equal((await store.snapshot()).clipboard.length, CLIPBOARD_LIMIT - 1);
    assert.equal((await store.snapshot()).current_clip_id, null);
    assert.equal(await store.addClipboard("file:///tmp/local.pdf"), null);
    const note = "File: notes to review\r\n\n  Keep the indentation";
    assert.equal((await store.addClipboard(`  ${note}\n`))?.body, note);
    assert.equal((await store.addClipboard("file:notes"))?.body, "file:notes");
  });
});

test("writeCopy edits the shelf copy and leaves the original file hash untouched", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const originPath = join(home, "note.md");
    await writeFile(originPath, "# keep\n");
    const item = await store.admit({
      filename: "note.md",
      bytes: Buffer.from("# keep\n"),
      mime: "text/markdown",
    });
    assert.equal(isEditableShelfItem(item), true);
    const edited = await store.writeCopy(item.item_id, "# edited\n", hashBytes(store.readFile(item.item_id).bytes));
    assert.equal(edited.preview_text, "# edited\n");
    assert.equal(edited.origin_hash, item.origin_hash);
    assert.equal(readFileSync(originPath, "utf8"), "# keep\n");
    assert.equal(store.readFile(item.item_id).bytes.toString("utf8"), "# edited\n");
    // 提取文字 is for PDFs and images; a Markdown copy is already text.
    await assert.rejects(
      store.runJob({ recipe: "extract_text", item_id: item.item_id }),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.recipe_unavailable",
    );
    await writeFile(originPath, "# changed original\n");
    const pdfBytes = createExtractablePdf("PDF stays read-only on the shelf.");
    const pdf = await store.admit({ filename: "locked.pdf", bytes: pdfBytes, mime: "application/pdf" });
    assert.equal(isEditableShelfItem(pdf), false);
    await assert.rejects(
      () => store.writeCopy(pdf.item_id, "nope", hashBytes(store.readFile(pdf.item_id).bytes)),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.not_text",
    );
  });
});

test("hide keeps the copy; delete removes the copy, not the original", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const originPath = join(home, "keep-me.md");
    await writeFile(originPath, "# original stays\n");
    const item = await store.admit({
      filename: "keep-me.md",
      bytes: Buffer.from("# original stays\n"),
      mime: "text/markdown",
    });
    const copyPath = join(home, "plugin-files", "system.shelf", item.relative_path);
    const source = await store.admit({
      filename: "keep-me.pdf",
      bytes: createExtractablePdf("Keep the original where it is."),
      mime: "application/pdf",
    });
    const extracted = await store.runJob({ recipe: "extract_text", item_id: source.item_id });
    await store.hide(extracted.result!.item_id);
    assert.equal((await store.snapshot()).results.some((entry) => entry.item_id === extracted.result!.item_id), false);
    assert.match(store.readFile(extracted.result!.item_id).bytes.toString("utf8"), /Keep the original where it is/);
    await store.deleteCopy(extracted.result!.item_id);
    assert.equal(existsSync(join(home, "plugin-files", "system.shelf", extracted.result!.relative_path)), false);
    assert.equal(readFileSync(copyPath, "utf8"), "# original stays\n");
    await store.hide(item.item_id);
    assert.equal((await store.snapshot()).materials.some((entry) => entry.item_id === item.item_id), false);
    assert.equal(readFileSync(copyPath, "utf8"), "# original stays\n");
    assert.equal(readFileSync(originPath, "utf8"), "# original stays\n");
    await store.deleteCopy(item.item_id);
    assert.equal(existsSync(copyPath), false);
    assert.equal(readFileSync(originPath, "utf8"), "# original stays\n");
  });
});

test("Shelf UI contribution paints stage folds and DropAgent command chrome", () => {
  const host = new UiHost();
  // ARCV-20: the host registers the same surface the public Shelf API renders.
  assert.equal(shelfSurface.manifest, shelfManifest);
  assert.ok(shelfSurface.workbench?.contributions.includes(shelfUiContribution));
  host.register(ownedContribution(shelfUiContribution, shelfManifest.plugin_uuid));
  assert.equal(host.list()[0]?.contribution_id, SHELF_UI_CONTRIBUTION_ID);
  // Shelf has one surface, its tab in the side panel; the work area has no Shelf stage or directory to render.
  for (const surface of ["directory", "workbench"]) {
    assert.throws(() => host.render({ contribution_id: SHELF_UI_CONTRIBUTION_ID, surface, model: { primitives } }),
      { name: "Error", message: new RegExp(`Unknown .*surface ${surface}$`, "u") });
  }
  const side = drawShelf(() => host.render({ contribution_id: SHELF_UI_CONTRIBUTION_ID, surface: "side", model: { primitives } satisfies ShelfUiModel }));
  assert.match(side, /data-shelf-stage-shell/);
  assert.match(side, /data-shelf="directory"[\s\S]*shelf-side-head[\s\S]*shelf-side-scroll[\s\S]*shelf-side-foot/);
  assert.doesNotMatch(side, /desktop-work-surface|plugin-stage-shell"/, "the side tab is not a work-area stage");
  // The rows arrive from the client; the same markup with rows in it:
  const workbench = renderShelfWorkbench(model({
      materials: [{
        item_id: "item_pdf",
        group: "material",
        kind: "pdf",
        name: "试用示例.pdf",
        relative_path: "files/item_pdf/试用示例.pdf",
        mime: "application/pdf",
        size_bytes: 12,
        origin_hash: "abc",
        hidden: false,
        created_at: "2026-09-17T00:00:00.000Z",
        source_item_id: null,
        source_item_ids: [],
        job_id: null,
        preview_text: SAMPLE_PDF_TEXT,
        status: "done",
        failure_reason: null,
        children: [],
      }],
      selected_id: "item_pdf",
  }));
  assert.doesNotMatch(workbench, new RegExp(String.raw`data-directory-panel="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(workbench, /data-shelf-stage-shell[^>]*data-expanded="false"/);
  assert.match(workbench, /data-shelf="directory"/);
  assert.match(workbench, /data-shelf-stage-group="materials"/);
  assert.match(workbench, /data-shelf-stage-group="results"/);
  assert.match(workbench, /data-shelf-stage-group="clipboard"/);
  assert.match(workbench, /#icon-search/);
  assert.match(workbench, /#icon-copy/);
  assert.match(workbench, /data-shelf-drop/);
  assert.match(workbench, /从列表隐藏（保留副本）/);
  assert.match(workbench, /试用示例\.pdf/);
  assert.match(workbench, /shelf-name__stem">试用示例<\/span><span class="shelf-name__ext">\.pdf/);
  assert.match(workbench, /aria-label="试用示例\.pdf"/);
  assert.match(workbench, /shelf-glyph tone-clay/);
  assert.doesNotMatch(workbench, /shelf-cap/);
  assert.match(workbench, /剪贴板历史/);
  assert.match(workbench, /显示全部/);
  assert.match(workbench, /单击预览，双击复制到剪贴板/);
  assert.match(workbench, new RegExp(String.raw`data-work-surface="${SHELF_PLUGIN_ID.replace(".", "\\.")}"`));
  assert.match(workbench, /对照原文/);
  assert.match(workbench, /编辑副本/);
  assert.match(workbench, /data-shelf-edit/);
  assert.match(workbench, /plugin-stage-detail-bar shelf-chrome/);
  assert.match(workbench, /data-shelf-chrome-title/);
  assert.doesNotMatch(workbench, /data-stage-back-only/);
  assert.match(workbench, /开始提取/);
  assert.match(workbench, /加入材料/);
  assert.match(workbench, /data-shelf-bar-hint/);
  assert.match(workbench, /data-shelf-confirm-title/);
  assert.match(workbench, /#icon-columns/);
  assert.match(workbench, /data-shelf-collapse/);
  // DropAgent's sidebar header: a + that picks files, and a ··· menu of paste / multi-select.
  assert.match(workbench, /data-shelf-pick aria-label="添加材料"/);
  for (const locale of shelfManifest.ui.locales!.available) {
    drawShelf(() => {
      const html = drawShelfWorkbench(model());
      const pasteItem = html.match(/\sdata-shelf-paste-clip(?=[\s=>])[^>]*>([^<]*)</u);
      assert.ok(pasteItem, "Shelf renders the paste menu item");
      assert.equal(pasteItem[1], t("shelf.ui.paste-current-clipboard"), locale);
    }, locale);
  }
  assert.match(workbench, /data-shelf-multi aria-pressed="false">多选材料/);
  assert.match(workbench, /data-shelf="directory"[\s\S]*shelf-side-head[\s\S]*shelf-side-scroll[\s\S]*shelf-side-foot/);
  assert.match(workbench, /shelf-side-foot[\s\S]*副本工作区[\s\S]*⌘V 粘贴剪贴板内容/);
  assert.ok(clientSays("已选 {count} 项"));
  assert.equal(english("副本工作区"), "Working copies");
  assert.ok(clientSays("结束多选"));
  assert.doesNotMatch(SHELF_CLIENT_FACTORY_SCRIPT, /min-width: 761px/);
  // An open file takes the whole stage: the directory is not kept beside it at any width.
  assert.doesNotMatch(SHELF_STYLES, /\[data-shelf-stage-shell\]\[data-expanded="true"\] > \[data-shelf="directory"\] \{[^}]*width: 213px/);
  assert.match(SHELF_STYLES, /\[data-shelf-stage-shell\] \{[^}]*container: shelf \/ inline-size/);
  assert.match(SHELF_STYLES, /shelf-side-foot \{[\s\S]*margin-top: auto/);
  assert.match(SHELF_STYLES, /\[data-shelf\] \.shelf-stage-chrome \{[\s\S]*height: 30px;/);
  assert.match(SHELF_STYLES, /\[data-shelf\] \.shelf-search \{[\s\S]*height: 30px;[\s\S]*margin: 0;/);
  assert.match(SHELF_STYLES, /\[data-shelf\] \.shelf-side-op \{[\s\S]*width: 30px; height: 30px;[\s\S]*margin: 0;/);
  assert.doesNotMatch(workbench, /plugin-stage-chrome shelf-stage-chrome/);
  assert.doesNotMatch(SHELF_STYLES, /margin: 12px 0 6px/);
  // The group mark is a neutral label beside a coloured type glyph, never a green tick.
  assert.match(workbench, /mw-collection-mark shelf-group-mark tone-ochre/);
  assert.doesNotMatch(SHELF_CLIENT_FACTORY_SCRIPT, /is-ready|icon-check/);
  const withClip = renderShelfWorkbench(model({
      clipboard: [{
        clip_id: "clip_now",
        kind: "text",
        body: "本周待办：完善文件预览与结果对照。",
        created_at: "2026-09-17T00:00:00.000Z",
        fingerprint: "t:demo",
      }, {
        clip_id: "clip_url",
        kind: "url",
        body: "https://cdn.example.com/file.pdf",
        created_at: "2026-09-17T00:00:00.000Z",
        fingerprint: "u:demo",
      }, {
        clip_id: "clip_reference",
        kind: "text",
        body: "原文 https://cdn.example.com/file.pdf",
        created_at: "2026-09-17T00:00:00.000Z",
        fingerprint: "t:reference",
      }],
      current_clip_id: "clip_now",
      selected_id: "clip_now",
  }));
  assert.match(withClip, /data-shelf-current/);
  assert.match(withClip, /删除记录/);
  assert.match(withClip, /本周待办/);
  assert.match(withClip, /class="shelf-name">本周待办：完善文件预览与结果对照。<\/span>/, "a short text is listed as it is");
  assert.match(withClip, /data-shelf-clip="clip_url"[^>]*data-shelf-name="cdn\.example\.com"/, "a link is listed by its site");
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /href="#icon-/);
  assert.ok(withClip.includes('<span class="shelf-name">原文 https://cdn.example.com/file.pdf</span>'), "a URL in text stays whole even when it ends in a file extension");
  // The build may keep a name it uses often once, as a word of its own.
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /data-expanded|dataset\.expanded|"expanded"/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /data-shelf-collapse/);
  // Soft Workbench (DESIGN.md → Typography): the confirm heading takes the 600 title role.
  assert.match(SHELF_STYLES, /shelf-confirm-title \{[^}]*font-weight: var\(--weight-title, 600\)/);
  assert.match(workbench, /data-shelf-confirm-out/);
  for (const locale of shelfManifest.ui.locales!.available) {
    drawShelf(() => {
      const first = drawShelfWorkbench(model());
      const output = t("shelf.confirm.creates-name-your-original-file", { name: "pdf.md" });
      assert.ok(first.includes(output) && output.includes("pdf.md"), locale);
    }, locale);
  }
  assert.match(SHELF_STYLES, /shelf-drop-frame/);
  assert.match(SHELF_STYLES, /shelf-act-rule/);
  assert.match(SHELF_STYLES, /\[aria-disabled="true"\]/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /molis:surface-put/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /data-shelf-act-rule/);
  assert.ok(clientSays("管理快捷操作"));
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /data-shelf-confirm-title/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /is-fail/);
  assert.doesNotMatch(SHELF_CLIENT_FACTORY_SCRIPT, /others\.forEach/);
  assert.doesNotMatch(SHELF_CLIENT_FACTORY_SCRIPT, /data-shelf-act=summarize/);
  assert.match(SHELF_STYLES, /--da-side: var\(--content-side\)/);
  assert.match(SHELF_STYLES, /\[data-shelf-stage-shell\] > \[data-shelf="directory"\] \{[^}]*background: var\(--paper\)/);
  assert.doesNotMatch(SHELF_STYLES, /\[data-shelf="directory"\] \{[^}]*background: var\(--da-side\)/);
  assert.doesNotMatch(SHELF_STYLES, /shelf-settings-nav|shelf-settings-tab/);
  assert.match(SHELF_STYLES, /max-width: 640px/);
  assert.equal(english("源材料已不在工作区，无法对照。"), "The source is no longer in this workspace, so you can’t compare it with the result.");
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /data-shelf-editor/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /data-shelf-compare-pane/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /\/edit/);
  assert.equal(english("正在编辑副本。原文件保持不变。"), "Editing a copy. The original stays unchanged.");
  assert.equal(english("预计生成 {name}。原文件保持不变。"), "The result will use a name like {name}. The original stays unchanged.");
  assert.equal(english("管理快捷操作"), "Manage quick actions");
  assert.equal(english("快捷键"), "Shortcuts");
  assert.equal(english("显示置物架 / 隐藏主窗口"), "Show Shelf / hide main window");
  assert.equal(english("请按下快捷键…"), "Press shortcut…");
  assert.equal(english("恢复默认"), "Restore default");
  assert.equal(english("此快捷键已被占用。"), "This shortcut is already in use.");
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /molis:shelf-notice/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /molis:shelf-refresh/);
  assert.ok(clientSays("源材料已不在工作区，无法对照。"));
  assert.match(SHELF_STYLES, /--da-font: var\(--font\)/);
  assert.match(SHELF_STYLES, /--clay: var\(--mark-clay\)/);
  assert.match(SHELF_STYLES, /--da-panel: var\(--content-paper\)/);
  assert.match(SHELF_STYLES, /\.shelf-row\.is-on \{[\s\S]*background: var\(--da-select\)/);
  assert.match(SHELF_STYLES, /\.shelf-row \{[\s\S]*color: var\(--ink\)/);
  assert.match(SHELF_STYLES, /\.shelf-name \{[\s\S]*flex: 0 1 auto;/);
  assert.match(SHELF_STYLES, /\.shelf-name \{[\s\S]*font-size: 13px/);
  assert.match(SHELF_STYLES, /\.shelf-name \{[\s\S]*color: var\(--ink\)/);
  assert.match(SHELF_STYLES, /\.shelf-row:is\(:hover, :focus-within, \.is-on\):not\(\.is-child\) \{ padding-right: 72px; \}/);
  assert.match(SHELF_STYLES, /\.shelf-row \.shelf-ops \{[\s\S]*display: flex;[\s\S]*opacity: 0/);
  assert.match(SHELF_STYLES, /\.shelf-row:is\(:hover, :focus-within, \.is-on\):not\(\.is-child\) \.shelf-ops \{ opacity: 1/);
  assert.doesNotMatch(SHELF_STYLES, /\.shelf-ops \{[^}]*display: none/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /shelf-name__stem/);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /\(":\/\/"\)/);
  assert.doesNotMatch(SHELF_STYLES, /shelf-cap/);
  assert.doesNotMatch(SHELF_CLIENT_FACTORY_SCRIPT, /shelf-cap/);
  assert.match(SHELF_STYLES, /\.shelf-row \.shelf-when \{[\s\S]*color: var\(--da-faint\)/);
  assert.match(SHELF_STYLES, /\.shelf-row:is\(:hover, :focus-within, \.is-on\):not\(\.is-child\) :is\(\.shelf-when, \.shelf-status, \.shelf-now\)/);
  assert.match(SHELF_STYLES, /\.shelf-paper:active \{ background: var\(--da-press\); \}/);
  // No work-area stage, so no rule reaches into the workbench's plugin sections or its immersive body.
  assert.doesNotMatch(SHELF_STYLES, new RegExp(String.raw`data-plugin-section="${SHELF_PLUGIN_ID.replace(".", "\\.")}"|body\.immersive-workbench`));
  assert.doesNotMatch(SHELF_STYLES, /#5e6ad2|--focus:|filter: brightness/);
  const sheet = renderMolisWorkWorkbenchStylesheet();
  // Soft Workbench (DESIGN.md → Plugin identity): Shelf keeps DropAgent structure on the shared tokens —
  // graphite for its primary action, copper for focus, links and on-states.
  // PG-070: Shelf's rules are its own sheet (shelf.css), which every surface links after the workbench sheet that carries the tokens.
  assert.ok(sheet.includes(INTERACTION_TEXTURE_STYLES), "the workbench sheet carries the tokens");
  assert.match(SHELF_STYLES, /--da-action: var\(--content-accent\)/);
  assert.ok(!sheet.includes("--da-action: var(--content-accent)"), "the shared sheet holds none of Shelf's own rules");
  assert.match(SHELF_STYLES, /--da-accent: var\(--accent\);/);
  assert.match(SHELF_STYLES, /\.shelf-primary \{[^}]*background: var\(--da-action\);/);
  // PG-075 (#1303): no plugin has an identity colour of its own; Shelf's rail entry takes the neutral tint every plugin takes.
  assert.match(sheet, /\.plugin-rail \[data-plugin-id\][^{]*\{ --plugin-tint: var\(--ink-soft\); \}/);
  assert.doesNotMatch(sheet, /--plugin-shelf\b/);
  const tokens = renderSkinScope(BASELINE_SKIN, true);
  assert.match(tokens, /--content-accent: var\(--action\)/);
  assert.match(tokens, /--content-side: var\(--surface-soft\)/);
  assert.match(tokens, /--mark-clay: #7B4F3C;/);
  assert.match(tokens, /data-resolved-theme="dark"[\s\S]*--hue-slate: #86AFC7;/);
  assert.match(tokens, /data-resolved-theme="dark"[\s\S]*--mark-clay: #CDA899;/);
});

test("C-04 D-19 Shelf requests only the material capabilities it uses and surfaces a proxy refusal", async () => {
  const materialGrants = (grants: readonly string[]) => grants.filter(grant => grant.startsWith("materials:")).sort();
  assert.deepEqual(materialGrants(shelfManifest.permissions.map(row => row.permission)), ["materials:fetch", "materials:fetch_local", "materials:original", "materials:read"]);
  for (const [id, expected] of [["shelf.items.capture", ["materials:fetch", "materials:fetch_local"]], ["shelf.clipboard.material", ["materials:fetch", "materials:fetch_local", "materials:read"]]] as const) {
    const action = shelfManifest.actions!.find(row => row.capability_id === id)!;
    assert.deepEqual(materialGrants(action.action.permissions), expected);
  }
  await withHome(async home => {
    const refused = new ActionError("network.proxy.unavailable", "SOCKS", {
      kind: "unavailable", details: { reason: "proxy_configuration" }, text_key: "common.error.socks-proxy",
    });
    const store = openTestShelfStore(home, { readWebsite: async () => { throw refused; } });
    const before = (await store.snapshot()).materials;
    await assert.rejects(store.admitText("https://docs.example.test/guide"), error => error === refused);
    assert.deepEqual((await store.snapshot()).materials, before);
  });
});

test("Shelf declares its routes in its manifest, relative to the plugin's own prefix (Shelf S3: no Host table left)", () => {
  const routes = shelfManifest.routes ?? [];
  const admit = routes.find((route) => route.route_id === "shelf.admit");
  assert.deepEqual([admit?.method, admit?.path], ["POST", "/items"]);
  assert.deepEqual(routes.filter((route) => route.path.startsWith("/api/")).map((route) => route.route_id), []);
});

test("the Shelf plugin routes admit, extract, and do not expose origin paths", async (t) => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "molis-work-shelf-http-"));
  const agentSetting = process.env.MOLIS_WORK_LOCAL_TOOLS;
  process.env.MOLIS_WORK_LOCAL_TOOLS = "off";
  t.after(() => {
    if (agentSetting === undefined) delete process.env.MOLIS_WORK_LOCAL_TOOLS;
    else process.env.MOLIS_WORK_LOCAL_TOOLS = agentSetting;
  });
  const token = "shelf-plugin-http-token-01234567890123";
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: token });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(homeDirectory, { recursive: true, force: true });
  });
  const headers = () => ({
    origin,
    "content-type": "application/json",
    "x-molis-work-control-token": token,
    "x-molis-work-idempotency-key": `shelf-http-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
  const first = await (await fetch(`${origin}/api/platform/shelf/`)).json() as {
    materials: Array<{ item_id: string; name: string; origin_hash: string; origin_realpath?: string }>;
    recipes: Array<{ recipe: string; available: boolean }>;
  };
  assert.equal(first.materials[0]?.name, "试用示例.pdf");
  assert.equal(first.materials[0]?.origin_realpath, undefined);
  assert.equal(first.recipes.find((item) => item.recipe === "extract_text")?.available, true);
  const extractedResponse = await fetch(`${origin}/api/platform/shelf/jobs`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ recipe: "extract_text", item_id: first.materials[0]!.item_id }),
  });
  assert.equal(extractedResponse.status, 200);
  const extracted = await extractedResponse.json() as { result: { item_id: string; name: string; preview_text: string }; origin_hash: string; snapshot: { results: Array<{ name: string }> } };
  assert.equal(extracted.result.name, "pdf.md");
  assert.equal(extracted.origin_hash, first.materials[0]?.origin_hash);
  assert.match(extracted.result.preview_text, new RegExp(SAMPLE_PDF_TEXT));
  assert.equal(extracted.snapshot.results[0]?.name, "pdf.md");
  const beforeEdit = await fetch(`${origin}/api/platform/shelf/items/${encodeURIComponent(extracted.result.item_id)}/file`);
  const expectedContentHash = beforeEdit.headers.get("etag")?.replaceAll('"', "");
  assert.equal(expectedContentHash, hashBytes(Buffer.from(await beforeEdit.arrayBuffer())));
  const editedResponse = await fetch(`${origin}/api/platform/shelf/items/${encodeURIComponent(extracted.result.item_id)}/edit`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: `${extracted.result.preview_text}\n编辑过的副本`, expected_content_hash: expectedContentHash }),
  });
  assert.equal(editedResponse.status, 200);
  const edited = await editedResponse.json() as { item: { preview_text: string; origin_hash: string } };
  assert.match(edited.item.preview_text, /编辑过的副本/);
  const copy = await fetch(`${origin}/api/platform/shelf/items/${encodeURIComponent(extracted.result.item_id)}/file`);
  assert.match(await copy.text(), /编辑过的副本/);
  const blocked = await fetch(`${origin}/api/platform/shelf/items/${encodeURIComponent(first.materials[0]!.item_id)}/edit`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "nope" }),
  });
  assert.equal(blocked.status, 400);
  const still = await (await fetch(`${origin}/api/platform/shelf/`)).json() as { materials: Array<{ origin_hash: string }> };
  assert.equal(still.materials[0]?.origin_hash, first.materials[0]?.origin_hash);
  const hidden = await fetch(`${origin}/api/platform/shelf/items/${encodeURIComponent(extracted.result.item_id)}/hide`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({}),
  });
  assert.equal(hidden.status, 200);
  const afterHide = await hidden.json() as { snapshot: { results: Array<{ item_id: string }> } };
  assert.equal(afterHide.snapshot.results.some((entry) => entry.item_id === extracted.result.item_id), false);
  const hiddenFile = await fetch(`${origin}/api/platform/shelf/items/${encodeURIComponent(extracted.result.item_id)}/file`);
  assert.equal(hiddenFile.status, 200);
  assert.match(await hiddenFile.text(), /编辑过的副本/);
  const removed = await fetch(`${origin}/api/platform/shelf/items/${encodeURIComponent(extracted.result.item_id)}/delete`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({}),
  });
  assert.equal(removed.status, 200);
  const gone = await fetch(`${origin}/api/platform/shelf/items/${encodeURIComponent(extracted.result.item_id)}/file`);
  assert.equal(gone.status, 404);
  const afterResultDelete = await (await fetch(`${origin}/api/platform/shelf/`)).json() as { materials: Array<{ origin_hash: string }>; results: unknown[] };
  assert.equal(afterResultDelete.materials[0]?.origin_hash, first.materials[0]?.origin_hash);
  assert.equal(afterResultDelete.results.length, 0);
  const denied = await fetch(`${origin}/api/platform/shelf/jobs`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ recipe: "summarize", item_id: first.materials[0]!.item_id }),
  });
  assert.equal(denied.status, 503);
  const refusal = await denied.json() as { code: string; text_key: string };
  assert.deepEqual([refusal.code, refusal.text_key], ["actions.model_required", "common.error.model-required"]);
  const clipResponse = await fetch(`${origin}/api/platform/shelf/clipboard`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "本周待办：完善文件预览与结果对照。" }),
  });
  assert.equal(clipResponse.status, 200);
  const clip = await clipResponse.json() as { clip: { clip_id: string; body: string }; snapshot: { clipboard: Array<{ clip_id: string }>; current_clip_id: string | null } };
  assert.equal(clip.clip.body, "本周待办：完善文件预览与结果对照。");
  assert.equal(clip.snapshot.clipboard.length, 1);
  assert.equal(clip.snapshot.current_clip_id, clip.clip.clip_id);
  const again = await fetch(`${origin}/api/platform/shelf/clipboard`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "本周待办：完善文件预览与结果对照。" }),
  });
  const againBody = await again.json() as { clip: { clip_id: string }; snapshot: { clipboard: unknown[] } };
  assert.equal(againBody.clip.clip_id, clip.clip.clip_id);
  assert.equal(againBody.snapshot.clipboard.length, 1);
  const concealed = await fetch(`${origin}/api/platform/shelf/clipboard`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ text: "hunter2", types: ["org.nspasteboard.ConcealedType"] }),
  });
  const concealedBody = await concealed.json() as { clip: null; snapshot: { clipboard: unknown[]; current_clip_id: string | null } };
  assert.equal(concealedBody.clip, null);
  assert.equal(concealedBody.snapshot.clipboard.length, 1);
  assert.equal(concealedBody.snapshot.current_clip_id, null);
  const deleted = await fetch(`${origin}/api/platform/shelf/clipboard/${encodeURIComponent(clip.clip.clip_id)}/delete`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({}),
  });
  assert.equal(deleted.status, 200);
  const afterDelete = await deleted.json() as { snapshot: { clipboard: unknown[] } };
  assert.equal(afterDelete.snapshot.clipboard.length, 0);
});

test("C-08 deleting an edited copy removes the entire files/<item_id> directory including original and earlier versions", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const shelfRoot = join(home, "plugin-files", "system.shelf");
    const item = await store.admit({ filename: "draft.md", bytes: Buffer.from("version 1 body"), mime: "text/markdown" });
    const originalPath = join(shelfRoot, item.relative_path);
    const v2 = await store.writeCopy(item.item_id, "version 2 body", hashBytes(store.readFile(item.item_id).bytes));
    const v2Path = join(shelfRoot, v2.relative_path);
    const v3 = await store.writeCopy(item.item_id, "version 3 body", hashBytes(Buffer.from("version 1 body")));
    const v3Path = join(shelfRoot, v3.relative_path);
    assert.equal(existsSync(originalPath), true);
    assert.equal(existsSync(v2Path), true);
    assert.equal(existsSync(v3Path), true);
    await store.collectGarbage();
    assert.equal(existsSync(v2Path), true, "a conflicting local edit survives normal garbage collection");

    await store.deleteCopy(item.item_id);
    assert.equal(existsSync(join(shelfRoot, "files", item.item_id)), false, "entire files/<item_id> directory must be removed");
    assert.equal(existsSync(originalPath), false);
    assert.equal(existsSync(v2Path), false);
    assert.equal(existsSync(v3Path), false);
  });
});

/** Shelf's files through the Host's own port, which refuses links; the plain test files do not. */
function realShelfFiles(home: string) {
  const root = join(home, "plugin-files", "system.shelf");
  mkdirSync(root, { recursive: true });
  const port = openPluginOwnerFiles(root, SHELF_OWNER_FILES);
  const client: PluginOwnerFilesClient = { rootPath: () => root, stat: port.stat, read: port.read, open: port.open, list: port.list, write: async run => run(port) };
  return { root, client };
}

/** Every file under the shelf whose bytes are exactly these. */
function filesHolding(shelfRoot: string, bytes: Uint8Array): string[] {
  return readdirSync(shelfRoot, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name)).filter(file => readFileSync(file).equals(bytes));
}

test("C-08 deleting a material leaves no copy of it anywhere: a run reads the shelf's own copy and makes none, and its results survive", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const shelfRoot = join(home, "plugin-files", "system.shelf");
    const secret = createExtractablePdf("Confidential material payload.");
    const sensitive = await store.admit({ filename: "private-doc.pdf", bytes: secret, mime: "application/pdf" });
    const companion = await store.admit({
      filename: "companion.pdf",
      bytes: createExtractablePdf("Companion material payload."),
      mime: "application/pdf",
    });
    const single = await store.runJob({ recipe: "extract_text", item_id: sensitive.item_id });
    const multi = await store.runJob({ recipe: "extract_text", item_ids: [sensitive.item_id, companion.item_id] });
    assert.deepEqual(filesHolding(shelfRoot, secret), [join(shelfRoot, sensitive.relative_path)], "two runs made no second copy");

    await store.deleteCopy(sensitive.item_id);
    assert.equal(existsSync(join(shelfRoot, "files", sensitive.item_id)), false);
    assert.deepEqual(filesHolding(shelfRoot, secret), []);
    assert.match(store.readFile(single.result!.item_id).bytes.toString("utf8"), /Confidential material payload/);
    assert.match(store.readFile(multi.result!.item_id).bytes.toString("utf8"), /Companion material payload/);
    assert.equal(existsSync(join(shelfRoot, companion.relative_path)), true);
  });
});

test("C-08 cancelling a running job files nothing, and a late answer adds nothing", async () => {
  await withHome(async (home) => {
    const shelfRoot = join(home, "plugin-files", "system.shelf");
    let finish: ((value: { text: string; execution: typeof shelfTestReceipt }) => void) | undefined;
    const ai = shelfTestAi(() => new Promise((resolve) => { finish = resolve; }));
    const store = openTestShelfStore(home, { extract: extractMaterial }, ai);
    const item = await store.admit({ filename: "notes.md", bytes: Buffer.from("Material to cancel"), mime: "text/markdown" });
    const before = readdirSync(join(shelfRoot, "files"));
    const pending = store.runJob({ recipe: "summarize", item_id: item.item_id });
    for (let i = 0; i < 100 && !finish; i += 1) await setImmediate();
    assert.ok(finish);
    const running = store.snapshot().running_jobs[0]!;
    assert.ok(running);

    const cancelled = await store.cancelJob(running.job_id);
    assert.equal(cancelled.status, "cancelled");
    finish({ text: "late output", execution: shelfTestReceipt });
    await assert.rejects(pending, (error: unknown) => isShelfFailure(error) && error.code === "shelf.cancelled");
    assert.deepEqual(readdirSync(join(shelfRoot, "files")), before);
    assert.equal(store.snapshot().results.length, 0);
    await store.deleteCopy(item.item_id);
  });
});

test("C-08 a run goes on reading the version it started from: an edit and the collector leave it alone until the run ends", async () => {
  await withHome(async (home) => {
    const shelfRoot = join(home, "plugin-files", "system.shelf");
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let seen = "";
    const ai = shelfTestAi(async input => {
      started.resolve(); await release.promise;
      seen = Buffer.from(input.files.read(input.sources[0]!.relative_path)!).toString("utf8");
      return { text: "summary", execution: shelfTestReceipt };
    });
    const store = openTestShelfStore(home, {}, ai);
    const item = await store.admit({ filename: "draft.md", bytes: Buffer.from("as it was"), mime: "text/markdown" });
    const pending = store.runJob({ recipe: "summarize", item_id: item.item_id });
    await started.promise;
    await store.writeCopy(item.item_id, "edited meanwhile", hashBytes(Buffer.from("as it was")));
    await store.collectGarbage();
    assert.equal(existsSync(join(shelfRoot, item.relative_path)), true, "the collector keeps what the run reads");
    await assert.rejects(store.deleteCopy(item.item_id), { code: "shelf.busy" });
    release.resolve();
    assert.equal((await pending).job.status, "succeeded");
    assert.equal(seen, "as it was");
    assert.equal(store.readFile(item.item_id).bytes.toString("utf8"), "edited meanwhile");
    await store.collectGarbage();
    assert.equal(existsSync(join(shelfRoot, item.relative_path)), false, "and reclaims it once the run is over");
  });
});

test("an answer already paid for is filed on a second attempt when the catalog could not be saved, once and without a leftover", async () => {
  await withHome(async (home) => {
    const files = openTestShelfFiles(home);
    let failing = false;
    const flaky: PluginOwnerFilesClient = { ...files, write: run => files.write(writer => run({ ...writer, replaceFileAtomic(relative, bytes) {
      if (failing && relative === "catalog.json") { failing = false; throw new Error("disk full"); }
      writer.replaceFileAtomic(relative, bytes);
    } })) };
    let calls = 0;
    const store = openShelfService(flaky.rootPath(), flaky, {}, shelfTestAi(async () => { calls += 1; failing = true; return { text: "paid answer", execution: shelfTestReceipt }; }));
    const item = await store.admit({ filename: "notes.md", bytes: Buffer.from("material"), mime: "text/markdown" });
    const { job, result } = await store.runJob({ recipe: "summarize", item_id: item.item_id });
    assert.equal(failing, false, "the first save did fail");
    assert.equal(job.status, "succeeded"); assert.equal(calls, 1);
    assert.deepEqual(store.snapshot().results.map(row => row.item_id), [result!.item_id]);
    assert.equal(store.readFile(result!.item_id).bytes.toString("utf8"), "paid answer");
    assert.deepEqual(readdirSync(join(home, "plugin-files", "system.shelf", "files")).sort(), [item.item_id, result!.item_id].sort());
  });
});

test("a material hidden while the originals are compared is not read by the run that was about to start", async () => {
  await withHome(async (home) => {
    const comparing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    let calls = 0;
    const store = openTestShelfStore(home, { readOriginal: async () => {
      comparing.resolve(); await release.promise;
      throw Object.assign(new Error("none"), { code: "material.original.not_registered" });
    } }, shelfTestAi(async () => { calls += 1; return { text: "never", execution: shelfTestReceipt }; }));
    const item = await store.admit({ filename: "notes.md", bytes: Buffer.from("material"), mime: "text/markdown" });
    const refused = assert.rejects(store.runJob({ recipe: "summarize", item_id: item.item_id }), { code: "shelf.item_not_found" });
    await comparing.promise; await store.hide(item.item_id); release.resolve();
    await refused;
    assert.equal(calls, 0); assert.equal(store.snapshot().running_jobs.length, 0);
  });
});

test("C-08 local-mode bounded garbage collector reclaims orphaned files and obsolete versions against catalog", async () => {
  await withHome(async (home) => {
    const shelfRoot = join(home, "plugin-files", "system.shelf");
    const store = openTestShelfStore(home, { extract: extractMaterial });

    // 1. Retained edited item with obsolete original and earlier version.
    const edited = await store.admit({ filename: "edited.md", bytes: Buffer.from("old original"), mime: "text/markdown" });
    const oldOrigPath = join(shelfRoot, edited.relative_path);
    const v2 = await store.writeCopy(edited.item_id, "old v2", hashBytes(store.readFile(edited.item_id).bytes));
    const oldV2Path = join(shelfRoot, v2.relative_path);
    const oldV2Dir = join(shelfRoot, "files", edited.item_id, "versions", hashBytes(Buffer.from("old v2")));
    assert.equal(existsSync(oldV2Path), true);
    await store.writeCopy(edited.item_id, "current v3", hashBytes(store.readFile(edited.item_id).bytes));

    // 2. A material and the result of a finished run, both still on the shelf.
    const pdf = await store.admit({ filename: "kept.pdf", bytes: createExtractablePdf("Kept pdf body"), mime: "application/pdf" });
    const completed = await store.runJob({ recipe: "extract_text", item_id: pdf.item_id });

    // 3. Seed orphaned files, unknown dirs, and a symlinked orphan.
    const orphanItemDir = join(shelfRoot, "files", "item_orphan01_aaaaaaaa");
    const orphanVersionDir = join(orphanItemDir, "versions", "a".repeat(64));
    await mkdir(orphanVersionDir, { recursive: true });
    await writeFile(join(orphanItemDir, "old.md"), "orphan original");
    await writeFile(join(orphanVersionDir, "old.md"), "orphan version");

    const unknownFiles = join(shelfRoot, "files", "unknown-owner", "keep.txt");
    await mkdir(join(shelfRoot, "files", "unknown-owner"), { recursive: true });
    await writeFile(unknownFiles, "keep-files");

    const externalFile = join(home, "outside.txt");
    await writeFile(externalFile, "must-not-touch");
    const symlinkOrphanDir = join(shelfRoot, "files", "item_symlink1_eeeeeeee");
    await mkdir(symlinkOrphanDir, { recursive: true });
    await symlink(externalFile, join(symlinkOrphanDir, "escape.txt"));

    const pass = await store.collectGarbage();
    assert.equal(pass.done, true);
    assert.ok(pass.removed >= 3, `expected at least 3 reclaimed entries, got ${pass.removed}`);
    assert.equal(existsSync(orphanItemDir), false);
    assert.equal(existsSync(oldOrigPath), false);
    assert.equal(existsSync(oldV2Dir), false);
    assert.equal(store.readFile(edited.item_id).bytes.toString("utf8"), "current v3");
    assert.equal(existsSync(join(shelfRoot, pdf.relative_path)), true);
    assert.equal(existsSync(join(shelfRoot, completed.result!.relative_path!)), true);
    assert.equal(readFileSync(unknownFiles, "utf8"), "keep-files");
    assert.equal(readFileSync(externalFile, "utf8"), "must-not-touch", "symlink targets must never be modified or deleted");

    // 4. Verify bounded cap (20 removals per pass) and cursor advancement across passes.
    await rm(symlinkOrphanDir, { recursive: true, force: true });
    for (let i = 0; i < 25; i += 1) {
      const hex = i.toString(16).padStart(8, "0");
      const dir = join(shelfRoot, "files", `item_batch${String(i).padStart(2, "0")}_${hex}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "stale.txt"), `orphan ${i}`);
    }

    const firstPass = await store.collectGarbage();
    assert.equal(firstPass.removed, 20);
    assert.equal(firstPass.done, false);
    const secondPass = await store.collectGarbage();
    assert.equal(secondPass.removed, 5);
    assert.equal(secondPass.done, true);
  });

  // 5. Verify local startup (`initialize()`) automatically runs bounded GC without breaking empty/seeded behavior.
  await withHome(async (home) => {
    const shelfRoot = join(home, "plugin-files", "system.shelf");
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const sample = await store.admit({ filename: "alive.md", bytes: Buffer.from("keep me"), mime: "text/markdown" });
    const bootOrphanFile = join(shelfRoot, "files", "item_boot0001_12345678");
    await mkdir(bootOrphanFile, { recursive: true });
    await writeFile(join(bootOrphanFile, "old.txt"), "leftover");

    const reopened = openTestShelfStore(home, { extract: extractMaterial });
    await reopened.initialize();
    assert.equal(existsSync(bootOrphanFile), false);
    assert.equal(reopened.readFile(sample.item_id).bytes.toString("utf8"), "keep me");
  });
});

test("C-08 a start empties the job folders an earlier version left, read-only copies included, and never through a link", async () => {
  const leftover = async (home: string) => {
    const shelfRoot = join(home, "plugin-files", "system.shelf"), store = openTestShelfStore(home);
    const kept = await store.admit({ filename: "alive.md", bytes: Buffer.from("keep me"), mime: "text/markdown" });
    const input = join(shelfRoot, "jobs", "job_former01_aaaaaaaa", "input");
    await mkdir(input, { recursive: true });
    await writeFile(join(input, "secret.md"), "deleted long ago", { mode: 0o400 });
    return { shelfRoot, store, kept };
  };
  await withHome(async (home) => {
    const { shelfRoot, store, kept } = await leftover(home);
    await store.initialize();
    assert.deepEqual(readdirSync(join(shelfRoot, "jobs")), []);
    assert.deepEqual(filesHolding(shelfRoot, Buffer.from("deleted long ago")), []);
    assert.equal(store.readFile(kept.item_id).bytes.toString("utf8"), "keep me");
    await store.initialize();
  });
  await withHome(async (home) => {
    const { root, client } = realShelfFiles(home), outside = join(home, "outside.txt"), jobs = join(root, "jobs");
    await writeFile(outside, "must-not-touch");
    for (const name of ["job_former01_aaaaaaaa", "job_former02_bbbbbbbb", "job_former03_cccccccc"]) {
      await mkdir(join(jobs, name), { recursive: true });
      await writeFile(join(jobs, name, "copy.txt"), "deleted long ago");
    }
    await symlink(outside, join(jobs, "job_former01_aaaaaaaa", "escape"));
    let locked = "job_former02_bbbbbbbb";
    const flaky: PluginOwnerFilesClient = { ...client, write: run => client.write(writer => run({ ...writer, removeTree(relative) {
      if (locked && relative.endsWith(locked)) throw Object.assign(new Error("operation not permitted"), { code: "EPERM", syscall: "unlink" });
      writer.removeTree(relative);
    } })) };
    const store = openShelfService(root, flaky);
    await store.initialize();
    assert.deepEqual(readdirSync(jobs).sort(), ["job_former01_aaaaaaaa", "job_former02_bbbbbbbb"], "only what holds a link or is locked stays");
    locked = "";
    await store.initialize();
    assert.deepEqual(readdirSync(jobs), ["job_former01_aaaaaaaa"], "a locked one goes at the next start");
    assert.equal(readFileSync(outside, "utf8"), "must-not-touch");
    const revoked = Object.assign(new Error("revoked"), { code: "actions.forbidden" });
    await assert.rejects(openShelfService(root, { ...client, write: run => client.write(writer => run({ ...writer, list(relative) { if (relative === "jobs") throw revoked; return writer.list(relative); } })) }).initialize(),
      error => error === revoked, "lost authority is not taken for a disk problem");
    assert.equal(store.snapshot().materials.length, 1, "the shelf still starts");
  });
});

test("P1-10 / data-15 Shelf removes 30/40/2000 shortcut caps, keeps >256 KiB UTF-8 clipboard intact, and marks truncated AI output", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    // 1. Shortcuts: >30 shortcuts with >40-char name and >2000-char prompt persist without silent slicing.
    const longName = "超长快捷动作名称".repeat(8); // 64 chars > 40
    const longPrompt = "详细转换规则说明。".repeat(300); // 2700 chars > 2000
    const shortcuts = Array.from({ length: 35 }, (_, idx) => ({
      id: `sc_${idx + 1}`,
      name: idx === 34 ? longName : `动作 ${idx + 1}`,
      kinds: ["text" as const],
      prompt: idx === 34 ? longPrompt : `提示词 ${idx + 1}`,
    }));
    const actionOrder = [...store.settings().action_order, ...shortcuts.map(s => `shortcut:${s.id}`)];
    const nextActionBar = { shortcuts, action_order: actionOrder, hidden_actions: [] as string[] };
    await store.preferences.withWriteTransaction({ owner_id: "shelf", actor_id: "person", project_id: null }, tx => {
      tx.writeChange({ key: "shelf.action_bar", layer: "personal", change: { set: nextActionBar } }, false);
      const after = tx.readCurrent("shelf.action_bar");
      tx.saveReceipt({ key: "shelf.action_bar", layer: "personal", request_id: "req-a7-shortcuts" }, {
        request: { key: "shelf.action_bar", layer: "personal", request_id: "req-a7-shortcuts", change: { set: nextActionBar } },
        result: { values: [{ key: "shelf.action_bar", state: "ok", value: nextActionBar, source: "personal", revision: after.revision }] },
      });
    });
    const saved = store.settings();
    assert.equal(saved.shortcuts.length, 35, "31st-35th shortcuts must not be silently dropped");
    assert.equal(saved.shortcuts[34]!.name, longName, "shortcut name >40 chars must not be silently sliced");
    assert.equal(saved.shortcuts[34]!.prompt, longPrompt, "shortcut prompt >2000 chars must not be silently sliced");

    // 2. Clipboard: >256 KiB multi-byte UTF-8 text is kept whole without mid-character UTF-8 corruption.
    const bigUtf8 = "中🚀".repeat(50_000); // ~350 KiB > 256 KiB
    const clip = await store.addClipboard(bigUtf8);
    assert.ok(clip);
    assert.equal(clip.body, bigUtf8, ">256 KiB UTF-8 clipboard text must not be silently cut");
    assert.equal(clip.body.includes("\uFFFD"), false, "clipboard must never produce U+FFFD replacement chars");

    // 3. Shelf AI stop reason: truncated model reply surfaces explicit truncation notice in coverage and deliverable text.
    const filesMap = new Map<string, Uint8Array>([["run/note.txt", Buffer.from("原文内容")]]);
    const ai = shelfAiPorts(
      {
        choices: () => [{ provider_id: "p1", model_id: "m1", label: "Model 1", vision: false, reasoning_effort: false }],
        availability: () => ({ available: true }),
        complete: async () => ({
          text: "这是被截断的翻译前文",
          stop_reason: "max_tokens",
          truncated: true,
          validateResult: () => {},
        }),
      },
      { extract: extractMaterial },
    );
    const out = await drawShelf(() => ai.generate(
      {
        recipe: "translate",
        option_id: "zh",
        selection: { provider_id: "p1", model_id: "m1" },
        minimum_count: 1,
        sources: [{ item_id: "note", relative_path: "run/note.txt", name: "note.txt", kind: "text", mime: "text/plain" }],
        files: {
          read: (rel) => filesMap.get(rel) ?? null,
          open: (rel) => filesMap.has(rel) ? blobFromBytes(filesMap.get(rel)!) : null,
          stat: (rel) => filesMap.has(rel) ? { kind: "file", byte_length: filesMap.get(rel)!.byteLength } : null,
          list: () => [],
        },
      },
      {},
    ));
    assert.equal(out.truncated, true, "a truncated AI reply says so to whoever files it");
    assert.ok(out.text.startsWith("这是被截断的翻译前文"));
    assert.ok(out.text.includes(drawShelf(() => t("shelf.ai.material-coverage-heading"))));
    assert.ok(out.text.includes(drawShelf(() => t("shelf.ai.output-truncated"))), "deliverable text must explicitly notify truncation");
  });
});

test("Wave 2C Shelf: writeCopy reverts B->A past stale expectedContentHash, enforces L5-16 2M-char cap, and extracts Office .docx via materials.extract", async () => {
  await withHome(async (home) => {
    const store = openTestShelfStore(home, { extract: extractMaterial });
    const item = await store.admit({ filename: "draft.md", bytes: Buffer.from("alpha", "utf8"), mime: "text/markdown" });
    const hashA = hashBytes(Buffer.from("alpha", "utf8"));
    const hashB = hashBytes(Buffer.from("beta", "utf8"));

    // Edit A -> B, then revert B -> A while passing stale expected_content_hash = hashA.
    await store.writeCopy(item.item_id, "beta", hashA);
    assert.equal(store.readFile(item.item_id).bytes.toString("utf8"), "beta");
    await store.writeCopy(item.item_id, "alpha", hashA);
    assert.equal(store.readFile(item.item_id).bytes.toString("utf8"), "alpha", "reverting B -> A with expectedContentHash === hash(A) must actually write A");

    // shelfActions.edit returns the real stored content_hash from disk.
    const editHandler = createShelfActionHandlers(shelfStorePorts(() => store, () => ({ available: true }))).find(binding => binding.capability_id === shelfActions.edit.capability_id)!;
    const caller = { actor_id: "owner", project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SHELF_ACTION_PERMISSIONS, beforeEffect: async () => {} };
    const editedB = await editHandler.handle(caller, { item_id: item.item_id, text: "beta" }) as { content_hash: string };
    assert.equal(editedB.content_hash, hashB);
    const revertedA = await editHandler.handle(caller, { item_id: item.item_id, text: "alpha", expected_content_hash: hashA }) as { content_hash: string };
    assert.equal(revertedA.content_hash, hashA);
    assert.equal(store.readFile(item.item_id).bytes.toString("utf8"), "alpha");

    // L5-16: writeCopy rejects >2,000,000 characters upfront without modifying stored copy.
    await assert.rejects(
      store.writeCopy(item.item_id, "x".repeat(2_000_001)),
      (error: unknown) => isShelfFailure(error) && error.code === "shelf.too_large"
        && error.text_key === "shelf.error.text-too-long" && error.text_args?.limit === 2_000_000,
    );
    assert.equal(store.readFile(item.item_id).bytes.toString("utf8"), "alpha");

    // P2: shelfAiPorts prepareSources recognizes format.office (.docx) and passes the real filename to materials.extract.
    const extractedCalls: Array<{ file_name: string }> = [];
    let promptSeen = "";
    const ai = shelfAiPorts(
      {
        choices: () => [{ provider_id: "p1", model_id: "m1", label: "Model 1", vision: false, reasoning_effort: false }],
        availability: () => ({ available: true }),
        complete: async (prompt) => {
          promptSeen = JSON.stringify(prompt.materials);
          return { text: "# Summary\n\nOffice content summarized.", validateResult: () => {} };
        },
      },
      {
        extract: async (source) => {
          extractedCalls.push({ file_name: source.file_name });
          return {
            text: "Extracted quarterly revenue table from Word document.",
            extractor: "office-fixture",
            pages: [],
            coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] },
          };
        },
      },
    );
    const docxBytes = Buffer.from("PK\x03\x04fake-docx-zip", "binary");
    const filesMap = new Map<string, Uint8Array>([["run/proposal.docx", docxBytes]]);
    const outcome = await ai.generate(
      {
        recipe: "summarize",
        option_id: null,
        selection: { provider_id: "p1", model_id: "m1" },
        minimum_count: 1,
        sources: [{ item_id: "proposal", relative_path: "run/proposal.docx", name: "proposal.docx", kind: "file", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }],
        files: {
          read: (rel) => filesMap.get(rel) ?? null,
          open: (rel) => filesMap.has(rel) ? blobFromBytes(filesMap.get(rel)!) : null,
          stat: (rel) => filesMap.has(rel) ? { kind: "file", byte_length: filesMap.get(rel)!.byteLength } : null,
          list: () => [],
        },
      },
      {},
    );
    assert.ok(outcome.text.startsWith("# Summary\n\nOffice content summarized."));
    assert.deepEqual(extractedCalls, [{ file_name: "proposal.docx" }]);
    assert.match(promptSeen, /Extracted quarterly revenue table from Word document/);
  });
});

test("P2-8d: active shelf jobs use canonical homeSlot across path spellings and abort on Home table release", async t => {
  const base = await mkdtemp(join(tmpdir(), "molis-shelf-slot-"));
  const realHome = join(base, "real-home");
  const linkHome = join(base, "link-home");
  await mkdir(realHome, { recursive: true });
  await symlink(realHome, linkHome);
  const realFiles = openTestShelfFiles(realHome);
  const linkFiles = openTestShelfFiles(linkHome);
  t.after(async () => {
    releaseHomeTables(realFiles.rootPath());
    await rm(base, { recursive: true, force: true });
  });

  const started = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const ai = {
    status: () => ({ available: true as const, reason: null, selected: { provider_id: "p", model_id: "m" }, choices: [{ provider_id: "p", model_id: "m", label: "M", vision: false }] }),
    generate: async (_input: unknown, control: { signal?: AbortSignal }) => {
      started.resolve();
      await new Promise<void>((_, reject) => {
        const fail = () => { aborted.resolve(); reject(control.signal?.reason ?? new Error("aborted")); };
        if (control.signal?.aborted) fail();
        else control.signal?.addEventListener("abort", fail, { once: true });
      });
      return { text: "unreachable" };
    },
  };
  const realStore = openShelfService(realFiles.rootPath(), realFiles, {}, ai);
  const linkStore = openShelfService(linkFiles.rootPath(), linkFiles, {}, ai);
  await realStore.initialize();
  const item = await realStore.admitText("Active job material", "Active");

  const running = realStore.runJob({ recipe: "summarize", item_id: item.item_id });
  await started.promise;

  // Another ShelfService opened via the symlink path sees the exact same active job and busy lock.
  assert.notEqual(realFiles.rootPath(), linkFiles.rootPath());
  assert.equal(linkStore.snapshot().running_jobs.length, 1, "symlink spelling sees the active job via canonical homeSlot");
  await assert.rejects(
    linkStore.deleteCopy(item.item_id),
    (error: unknown) => isShelfFailure(error) && error.code === "shelf.busy",
    "deleting an active material via symlink path is blocked by canonical homeSlot",
  );

  // Releasing Home tables for the shelf root aborts the running job and clears the slot cleanly.
  releaseHomeTables(linkFiles.rootPath());
  await aborted.promise;
  await assert.rejects(running, (error: unknown) => isShelfFailure(error) && error.code === "shelf.cancelled");
  assert.equal(realStore.snapshot().running_jobs.length, 0);
});
