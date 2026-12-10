// Consolidated parameterized client-bundle contract test for all 16 native plugin/module browser bundles
// (replaces 16 duplicate `tests/*-client-bundle.test.ts` files with a single shared `scanTree` pass; Batch 113.1 P2-14).
// Spec IDs preserved: RAC-138..147, RAC-150..159, RAC-162..169, RAC-543..548, RAC-916-L4, RAC-1320, PCL-09, F-plugins-rest-w2-10, SLIM-15.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { HOTKEY_OCCUPIED, HOTKEY_RECORDING, SHELF_RECIPES } from "@molis-ai/molis-work-module-shelf";
import { renderShelfWorkbench, SHELF_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-module-shelf/surface";
import * as coding from "@molis-ai/molis-work-plugin-coding";
import { CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-coding";
import { COGNIA_CLIENT_FACTORY_SCRIPT, renderCogniaWorkbench } from "@molis-ai/molis-work-plugin-cognia";
import { DATASET_CLIENT_FACTORY_SCRIPT, renderDatasetWorkbench } from "@molis-ai/molis-work-plugin-dataset";
import { DIFF_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-diff";
import { FORM_CLIENT_FACTORY_SCRIPT, renderFormWorkbench } from "@molis-ai/molis-work-plugin-form";
import { GIT_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-git";
import { workbench as goalsWorkbench } from "@molis-ai/molis-work-plugin-goals/registration";
import { IMAGES_CLIENT_FACTORY_SCRIPT, renderImagesWorkbench } from "@molis-ai/molis-work-plugin-images";
import { ISSUES_CLIENT_FACTORY_SCRIPT, ISSUES_INSTRUCTIONS, issuesManifest, renderIssuesWorkbench } from "@molis-ai/molis-work-plugin-issues";
import { JELLY_ACTIONS, JELLY_CLIENT_FACTORY_SCRIPT, jellyErrors, renderJellyWorkbench } from "@molis-ai/molis-work-plugin-jelly";
import { LINGGUANG_CLIENT_FACTORY_SCRIPT, renderLingguangWorkbench } from "@molis-ai/molis-work-plugin-lingguang";
import { PAGES_CLIENT_FACTORY_SCRIPT, PAGES_TEMPLATES, renderPagesWorkbench } from "@molis-ai/molis-work-plugin-pages";
import { PPT_CLIENT_FACTORY_SCRIPT, renderPptWorkbench } from "@molis-ai/molis-work-plugin-ppt";
import { renderScheduleWorkbench, SCHEDULE_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-schedule";
import { inspectLocaleSet, installTextForTest, parseLocalePack, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderWorkflowsWorkbench, WORKFLOWS_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-workflows";
import { isProductSource, scanTree, workingTreeSnapshot } from "../scripts/gates/translations.mjs";
import { assertPageWords, pagePack, pageText, promptPlaceKeys, withPageText } from "./fixtures/page-text.js";

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gu;
const ROOT_ESBUILD = (JSON.parse(readFileSync("package.json", "utf8")) as { devDependencies: Record<string, string> }).devDependencies.esbuild;
assert.ok(ROOT_ESBUILD, "the root package.json declares esbuild");

const listTsFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listTsFiles(full);
    return name.endsWith(".ts") ? [full] : [];
  });

const SHARED_SCAN = scanTree(workingTreeSnapshot(process.cwd()), isProductSource);

interface BundleSpec {
  readonly id: string;
  readonly owner: string;
  readonly dir: string;
  readonly browserDir: string;
  readonly script: string;
  readonly scriptHeader?: RegExp;
  readonly marks: readonly string[];
  readonly forbiddenBundle?: RegExp;
  readonly checkEsbuildVersion?: boolean;
  readonly checkTypecheckScript?: boolean;
  readonly buildBundlePattern?: RegExp;
  readonly requestFile?: string;
  readonly requestPattern?: RegExp;
  readonly allowDialogRegex?: boolean;
  readonly disallowPluginIdOrRoute?: boolean;
  readonly allowedUuids?: ReadonlySet<string>;
  readonly allowedUuidFileSuffix?: string;
  readonly ignoreFetchFileSuffix?: string;
  readonly forbidForwardingL?: boolean;
  readonly renderEnglish?: () => { html: string; expectedKey?: string };
}

const BUNDLES: readonly BundleSpec[] = [
  {
    id: "RAC-543 RAC-544 RAC-545",
    owner: "coding",
    dir: "plugins/native/coding",
    browserDir: "plugins/native/coding/src/browser",
    script: CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT,
    marks: ["data-coding-workbench", "data-coding-settings"],
    forbiddenBundle: /\/api\/plugins\//u,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/workbench-factory\.ts [^&]*'--banner:js=\(host\) => \{'[^&]*--outfile=dist\/workbench-bundle\.js/u,
    requestFile: "plugins/native/coding/src/browser/main/request.ts",
    requestPattern: /molisWorkRequest/u,
    disallowPluginIdOrRoute: true,
    ignoreFetchFileSuffix: "/browser/types.ts",
  },
  {
    id: "RAC-144 RAC-145",
    owner: "cognia",
    dir: "plugins/native/cognia",
    browserDir: "plugins/native/cognia/src/browser",
    script: COGNIA_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis-work:model-ready", "webkitdirectory", "cognia.import.nothing", "/import/preview", "/directory-grants"],
    forbiddenBundle: /scope\.fetch|window\.confirm|window\.alert|window\.prompt|1057ecf4-58a6-4c70-9d49-8f55c16483f6/u,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts/,
    requestFile: "plugins/native/cognia/src/browser/request.ts",
    requestPattern: /molisWorkRequest/,
    renderEnglish: () => ({
      html: withPageText("en", ["cognia"], () => renderCogniaWorkbench({ primitives: { escape: String, text: pageText("en", "cognia") } })),
      expectedKey: "cognia.search.placeholder",
    }),
  },
  {
    id: "RAC-150 RAC-151",
    owner: "dataset",
    dir: "plugins/native/dataset",
    browserDir: "plugins/native/dataset/src/browser",
    script: DATASET_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis:placement-result", "molis:placement-changed", "molis-work:model-ready", "onRefresh", "dataset.save.saved", "dataset.conflict"],
    forbiddenBundle: /molisWorkControlHeaders|2c190cf4-acdf-4090-b805-ddfbc6327da3/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
    requestFile: "plugins/native/dataset/src/browser/request.ts",
    requestPattern: /pluginRequest/,
    disallowPluginIdOrRoute: true,
    renderEnglish: () => ({
      html: withPageText("en", ["dataset"], () => renderDatasetWorkbench({ primitives: { escape: String, text: pageText("en", "dataset") } })),
      expectedKey: "dataset.action.new",
    }),
  },
  {
    id: "RAC-169",
    owner: "diff",
    dir: "plugins/native/diff",
    browserDir: "plugins/native/diff/src/browser",
    script: DIFF_CLIENT_FACTORY_SCRIPT,
    marks: ["data-companion-refresh"],
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle.*--outfile=dist\/diff-client\.js/,
    disallowPluginIdOrRoute: true,
  },
  {
    id: "RAC-154 RAC-155",
    owner: "form",
    dir: "plugins/native/form",
    browserDir: "plugins/native/form/src/browser",
    script: FORM_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis:placement-result", "molis-work:model-ready", "form.save.saved", "form.conflict"],
    forbiddenBundle: /molisWorkControlHeaders|320281a5-951e-4d88-8059-982a0578e75e/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
    requestFile: "plugins/native/form/src/browser/request.ts",
    requestPattern: /pluginRequest/,
    disallowPluginIdOrRoute: true,
    renderEnglish: () => ({
      html: withPageText("en", ["form"], () => renderFormWorkbench({ primitives: { escape: String, text: String } })),
      expectedKey: "form.action.new",
    }),
  },
  {
    id: "RAC-167 RAC-168",
    owner: "git",
    dir: "plugins/native/git",
    browserDir: "plugins/native/git/src/browser",
    script: GIT_CLIENT_FACTORY_SCRIPT,
    scriptHeader: /^\(host, git\) => \{/u,
    marks: ["onRefresh", "/prepare-index", "/pr-support", "data-git-conflict-resolve", "git.outcome.succeeded", "<<<<<<<"],
    forbiddenBundle: /molis-commit-draft:|git\.outcome\.succeeded.*"zh"|"en":/u,
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
    disallowPluginIdOrRoute: true,
    forbidForwardingL: true,
  },
  {
    id: "PCL-09",
    owner: "goals",
    dir: "plugins/native/goals",
    browserDir: "plugins/native/goals/src/browser",
    script: goalsWorkbench.clientFactory ?? "",
    marks: ["molis-work-frame-container:", "molis-work-decision-receipt", "data-assistant-context", "goals.page-client.collapse-goal-return-canvas", "/api/board/refresh?view="],
    forbiddenBundle: /molisWorkControlHeaders/u,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/u,
    disallowPluginIdOrRoute: true,
  },
  {
    id: "RAC-142 RAC-143",
    owner: "images",
    dir: "plugins/native/images",
    browserDir: "plugins/native/images/src/browser",
    script: IMAGES_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis:placement-result", "images.status.running"],
    forbiddenBundle: /molisWorkControlHeaders|life\.fetch/u,
    requestFile: "plugins/native/images/src/browser/request.ts",
    requestPattern: /molisWorkRequest/,
    renderEnglish: () => ({
      html: withPageText("en", ["images"], () => renderImagesWorkbench({ primitives: { escape: String, text: pageText("en", "images") } })),
      expectedKey: "images.compose.example",
    }),
  },
  {
    id: "RAC-138 RAC-139",
    owner: "issues",
    dir: "plugins/native/issues",
    browserDir: "plugins/native/issues/src/browser",
    script: ISSUES_CLIENT_FACTORY_SCRIPT,
    scriptHeader: /\S/,
    marks: [".issues-row"],
    forbiddenBundle: /scope\.fetch|window\.confirm|window\.alert|window\.prompt/u,
    requestFile: "plugins/native/issues/src/browser/request.ts",
    requestPattern: /molisWorkRequest/,
    allowDialogRegex: true,
  },
  {
    id: "RAC-140 RAC-141",
    owner: "jelly",
    dir: "plugins/native/jelly",
    browserDir: "plugins/native/jelly/src/browser",
    script: JELLY_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis-work:select-item", "molis-work:item-unreadable", "jelly.note.saved"],
    forbiddenBundle: /molisWorkControlHeaders|life\.fetch|molisWorkRequest|\/api\/plugins\//u,
    requestFile: "plugins/native/jelly/src/browser/api.ts",
    requestPattern: /host\.invokeAction[<(]/u,
    renderEnglish: () => ({
      html: withPageText("en", ["jelly"], () => renderJellyWorkbench({ primitives: { escape: String, text: String } })),
      expectedKey: "jelly.load.opening",
    }),
  },
  {
    id: "RAC-146 RAC-147",
    owner: "lingguang",
    dir: "plugins/native/lingguang",
    browserDir: "plugins/native/lingguang/src/browser",
    script: LINGGUANG_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis:placement-result", "molis:placement-convert", "molis-work:select-item", "panePlugin", "lingguang.revert", "lingguang.save.saved"],
    forbiddenBundle: /molisWorkControlHeaders|life\.fetch|1664eed4-14e6-4a1d-816d-0583cff24bab/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
    requestFile: "plugins/native/lingguang/src/browser/request.ts",
    requestPattern: /pluginRequest/,
    disallowPluginIdOrRoute: true,
    renderEnglish: () => ({
      html: withPageText("en", ["lingguang"], () => renderLingguangWorkbench({ primitives: { escape: String, text: pageText("en", "lingguang") } })),
      expectedKey: "lingguang.action.capture",
    }),
  },
  {
    id: "RAC-158 RAC-159",
    owner: "pages",
    dir: "plugins/native/pages",
    browserDir: "plugins/native/pages/src/browser",
    script: PAGES_CLIENT_FACTORY_SCRIPT,
    scriptHeader: /globalThis\.MolisWorkPagesEditor = MolisWorkPagesEditor; return \(host\) => \{/u,
    marks: ["data-assistant-context", "molis:surface-focus", "molis:context-tools", "molis-work:select-item", "data-pages-back", "pages.error.no-project"],
    forbiddenBundle: /molisWorkControlHeaders/u,
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
    requestFile: "plugins/native/pages/src/browser/request.ts",
    requestPattern: /pluginRequest/,
    disallowPluginIdOrRoute: true,
    forbidForwardingL: true,
    renderEnglish: () => ({
      html: withPageText("en", ["pages"], () => renderPagesWorkbench({ primitives: { escape: String, text: pageText("en", "pages") } })),
      expectedKey: "pages.action.new-doc",
    }),
  },
  {
    id: "RAC-152 RAC-153",
    owner: "ppt",
    dir: "plugins/native/ppt",
    browserDir: "plugins/native/ppt/src/browser",
    script: PPT_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis:placement-result", "molis-work:model-ready", "ppt.save.saved", "ppt.conflict"],
    forbiddenBundle: /molisWorkControlHeaders|a1be8c16-c50b-45ea-9235-3bc9a4df9e89/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
    requestFile: "plugins/native/ppt/src/browser/request.ts",
    requestPattern: /pluginRequest/,
    disallowPluginIdOrRoute: true,
    renderEnglish: () => ({
      html: withPageText("en", ["ppt"], () => renderPptWorkbench({ primitives: { escape: String, text: pageText("en", "ppt") } })),
      expectedKey: "ppt.action.new",
    }),
  },
  {
    id: "RAC-162 RAC-163",
    owner: "schedule",
    dir: "plugins/native/schedule",
    browserDir: "plugins/native/schedule/src/browser",
    script: SCHEDULE_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "data-schedule-operation-decision", "mw-schedule-open", "molis-work:model-ready", "schedule.error.restore-operation"],
    forbiddenBundle: /molisWorkControlHeaders|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/u,
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
    requestFile: "plugins/native/schedule/src/browser/request.ts",
    requestPattern: /molisWorkRequest/,
    disallowPluginIdOrRoute: true,
    forbidForwardingL: true,
    renderEnglish: () => ({
      html: withPageText("en", ["schedule"], () => renderScheduleWorkbench({ route_prefix: "/p", jobs: [], tasks: [], primitives: { escape: String, icon: name => name, text: String, formatDate: String } })),
      expectedKey: "schedule.action.new",
    }),
  },
  {
    id: "RAC-164 RAC-165",
    owner: "shelf",
    dir: "modules/shelf",
    browserDir: "modules/shelf/src/surface/browser",
    script: SHELF_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "application/x-molis-shelf", "data-shelf-act-rule", "molis:shelf-refresh", "molis:placement-request", "shelf.request.shelf-request-failed"],
    forbiddenBundle: /molisWorkControlHeaders|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/u,
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/surface\/browser\/factory\.ts --bundle/,
    requestFile: "modules/shelf/src/surface/browser/request.ts",
    requestPattern: /molisWorkRequest/,
    disallowPluginIdOrRoute: true,
    forbidForwardingL: true,
    renderEnglish: () => ({
      html: withPageText("en", ["shelf"], () => renderShelfWorkbench({ materials: [], results: [], clipboard: [], selected_id: null, primitives: { escape: String, text: pageText("en", "shelf") } })),
      expectedKey: "shelf.ui.clipboard-history",
    }),
  },
  {
    id: "RAC-156 RAC-157",
    owner: "workflows",
    dir: "plugins/native/workflows",
    browserDir: "plugins/native/workflows/src/browser",
    script: WORKFLOWS_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis-work:model-ready", "molis-work:select-item", "molis-work:item-unreadable", "workflows.save.failed", "data-wf-chain"],
    forbiddenBundle: /molisWorkControlHeaders|738c293f-f4f6-4752-9526-2580d65c2ae4/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
    requestFile: "plugins/native/workflows/src/browser/request.ts",
    requestPattern: /import \{ pluginRequest \} from "@molis-ai\/molis-work-plugin-sdk\/browser";/u,
    disallowPluginIdOrRoute: true,
    forbidForwardingL: true,
    renderEnglish: () => ({
      html: withPageText("en", ["workflows"], () => renderWorkflowsWorkbench({ primitives: { escape: String, text: String } })),
      expectedKey: "workflows.ui.new-flow",
    }),
  },
];

test("SLIM-15 all 16 plugin/module browser bundles satisfy typed esbuild, Host request, i18n and hygiene contracts", () => {
  assert.deepEqual(SHARED_SCAN.problems, [], "shared translation scan reports zero problems");
  for (const spec of BUNDLES) {
    const files = listTsFiles(spec.browserDir);
    assert.ok(files.length > 0, `${spec.owner}: has browser TypeScript files`);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (!spec.ignoreFetchFileSuffix || !file.endsWith(spec.ignoreFetchFileSuffix)) {
        assert.doesNotMatch(source, /(^|[^.\w])fetch\(/u, `${file} calls fetch directly`);
      }
      assert.doesNotMatch(source, /:\s*any\b|as any\b|as unknown as|catch\s*(\([^)]*\))?\s*\{\s*\}/u, `${file} has an untyped escape or empty catch`);
      if (!spec.allowDialogRegex) {
        assert.doesNotMatch(source, /window\.(confirm|alert|prompt)\(/u, `${file} opens a native browser dialog`);
      }
      if (spec.disallowPluginIdOrRoute) {
        assert.doesNotMatch(source, /\/api\/plugins\//u, `${file} hardcodes /api/plugins/`);
        const uuids = [...source.matchAll(UUID_PATTERN)]
          .map(match => match[0])
          .filter(uuid => !(spec.allowedUuidFileSuffix && file.endsWith(spec.allowedUuidFileSuffix) && spec.allowedUuids?.has(uuid)));
        assert.deepEqual(uuids, [], `${file} hardcodes a plugin UUID`);
      }
      if (spec.forbidForwardingL) {
        const bad = source.split("\n").filter(line => /\bL\((?!["'`])/u.test(line));
        assert.deepEqual(bad, [], `${file} forwards a non-literal value to translator L()`);
      }
    }
    if (spec.requestFile && spec.requestPattern) {
      assert.match(readFileSync(spec.requestFile, "utf8"), spec.requestPattern, `${spec.owner}: shared request helper`);
    }
    const pkg = JSON.parse(readFileSync(join(spec.dir, "package.json"), "utf8")) as { scripts: Record<string, string>; devDependencies?: Record<string, string> };
    assert.match(pkg.scripts.build, /tsc -p tsconfig\.browser\.json/u, `${spec.owner}: build type-checks tsconfig.browser.json`);
    if (spec.buildBundlePattern) assert.match(pkg.scripts.build, spec.buildBundlePattern, `${spec.owner}: build bundles browser client`);
    if (spec.checkTypecheckScript) assert.match(pkg.scripts.typecheck, /tsc -p tsconfig\.browser\.json/u, `${spec.owner}: typecheck checks tsconfig.browser.json`);
    if (spec.checkEsbuildVersion) assert.equal(pkg.devDependencies?.esbuild, ROOT_ESBUILD, `${spec.owner}: esbuild matches root devDependency`);
    assert.doesNotThrow(() => new Function(`return ${spec.script}`), `${spec.owner}: bundle parses as a function expression`);
    assert.match(spec.script, spec.scriptHeader ?? /^\(host\) => \{/u, `${spec.owner}: bundle header matches factory contract`);
    for (const mark of spec.marks) assert.ok(spec.script.includes(mark), `${spec.owner}: bundle carries ${mark}`);
    if (spec.forbiddenBundle) assert.doesNotMatch(spec.script, spec.forbiddenBundle, `${spec.owner}: bundle avoids forbidden pattern`);
    if (spec.renderEnglish) {
      const { html, expectedKey } = spec.renderEnglish();
      if (expectedKey) assert.ok(html.includes(pageText("en", spec.owner)(expectedKey)), `${spec.owner}: server-drawn English includes ${expectedKey}`);
      assert.doesNotMatch(html, /[一-鿿]/u, `${spec.owner}: server-drawn English contains no CJK`);
    }
  }
});

test("RAC-138..169 RAC-543 PCL-09 all 16 plugin/module pages use stable translation keys with both languages", () => {
  const SHARED_IMAGES_PHRASES = ["来自 {source}", "可以在 Shelf 里用于项目"];
  const checkScanOwner = (owner: string, owns: (file: string) => boolean, opts: {
    allowDynamic?: (call: { file: string; line: number }) => boolean;
    allowHan?: (key: string) => boolean;
    extraKeys?: readonly string[];
  } = {}) => {
    const calls = SHARED_SCAN.calls.filter(call => owns(call.file));
    assert.ok(calls.length > 0, `${owner}: translation scanner sees calls`);
    assert.deepEqual(calls.filter(call => /\p{Script=Han}/u.test(call.key) && !opts.allowHan?.(call.key)), [], `${owner}: no Chinese translation key`);
    const dynamic = SHARED_SCAN.dynamicCalls.filter(call => owns(call.file) && !opts.allowDynamic?.(call));
    assert.deepEqual(dynamic, [], `${owner}: no unenumerated dynamic translation key`);
    assertPageWords(owner, [...calls.map(call => call.key).filter(key => !opts.allowHan?.(key)), ...(opts.extraKeys ?? [])]);
  };

  checkScanOwner("coding", f => f.startsWith("plugins/native/coding/src/browser/"), {
    extraKeys: ["planner", "reader", "reviewer", "coordinator", "writers", "builder", "writer", "coding-reader", "coding-reviewer", "coding-builder"].map(r => `coding.role.${r}`),
  });
  checkScanOwner("cognia", f => f === "plugins/native/cognia/src/ui.ts" || f.startsWith("plugins/native/cognia/src/browser/"));
  checkScanOwner("dataset", f => f === "plugins/native/dataset/src/ui.ts" || f.startsWith("plugins/native/dataset/src/browser/"));
  checkScanOwner("diff", f => f.startsWith("plugins/native/diff/src/browser/"));
  checkScanOwner("form", f => f === "plugins/native/form/src/ui.ts" || f.startsWith("plugins/native/form/src/browser/"));
  checkScanOwner("git", f => f.startsWith("plugins/native/git/src/browser/"));
  checkScanOwner("goals", f => f.startsWith("plugins/native/goals/src/browser/"), {
    allowDynamic: call => readFileSync(call.file, "utf8").split("\n")[call.line - 1]?.includes("t.text(relationWordKey(") ?? false,
  });
  checkScanOwner("images", f => f === "plugins/native/images/src/ui.ts" || f.startsWith("plugins/native/images/src/browser/"), {
    allowHan: key => SHARED_IMAGES_PHRASES.includes(key),
  });
  checkScanOwner("lingguang", f => f === "plugins/native/lingguang/src/ui.ts" || f.startsWith("plugins/native/lingguang/src/browser/"));
  checkScanOwner("pages", f => [
    "plugins/native/pages/src/ui.ts", "plugins/native/pages/src/comment-side-view.ts",
    "plugins/native/pages/src/comment-side-client.ts", "plugins/native/pages/src/comment-editor-client.ts", "plugins/native/pages/src/landing-editor.ts",
  ].includes(f) || f.startsWith("plugins/native/pages/src/browser/"), {
    extraKeys: PAGES_TEMPLATES.flatMap(t => [`pages.template.${t.id}.title`, `pages.template.${t.id}.summary`]),
  });
  checkScanOwner("ppt", f => f === "plugins/native/ppt/src/ui.ts" || f.startsWith("plugins/native/ppt/src/browser/"));
  checkScanOwner("schedule", f => ["plugins/native/schedule/src/ui.ts", "plugins/native/schedule/src/operation-ui.ts"].includes(f) || f.startsWith("plugins/native/schedule/src/browser/"));
  checkScanOwner("shelf", f => ["modules/shelf/src/surface/ui.ts", "modules/shelf/src/surface/recipe-text.ts"].includes(f) || f.startsWith("modules/shelf/src/surface/browser/"));
  checkScanOwner("workflows", f => f === "plugins/native/workflows/src/ui.ts" || f.startsWith("plugins/native/workflows/src/browser/"));

  // Jelly literal key + no Chinese strings check (RAC-140)
  const jellyUsed = new Set<string>();
  for (const file of ["plugins/native/jelly/src/ui.ts", ...listTsFiles("plugins/native/jelly/src/browser")]) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/"(jelly(?:\.[a-z0-9_-]+)+)"/gu)) jellyUsed.add(match[1]!);
    assert.deepEqual([...source.matchAll(/"([^"\n]*[一-鿿][^"\n]*)"/gu)].map(m => m[1]!), [], `${file} writes a Chinese string where a stable key belongs`);
  }
  for (const def of JELLY_ACTIONS) jellyUsed.delete(def.capability_id);
  for (const reason of Object.keys(jellyErrors)) jellyUsed.delete(`jelly.${reason}`);
  assertPageWords("jelly", jellyUsed);

  // Issues manifest + prompt + help complete locale pack check (RAC-138)
  const places = promptPlaceKeys(ISSUES_INSTRUCTIONS);
  assertPageWords("issues", places);
  const issuesUsed = new Set(places.filter(key => key.startsWith("issues.")));
  for (const file of ["plugins/native/issues/src/ui.ts", "plugins/native/issues/src/naming.ts", ...listTsFiles("plugins/native/issues/src/browser")]) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /data-issue-i18n|\bt(?:\.text)?\(["'][^"']*\p{Script=Han}/u, `${file} must draw with stable keys`);
    for (const match of source.matchAll(/"(issues\.[a-z][\w.-]+)"/gu)) issuesUsed.add(match[1]!);
  }
  // Refusals name their words by key too (plugins-10): an issues.error.* key anywhere in the plugin's sources counts.
  for (const file of listTsFiles("plugins/native/issues/src")) {
    for (const match of readFileSync(file, "utf8").matchAll(/["'](issues\.error\.[a-z][\w.-]+)["']/gu)) issuesUsed.add(match[1]!);
  }
  if (issuesManifest.summary_text && "key" in issuesManifest.summary_text) issuesUsed.add(issuesManifest.summary_text.key);
  for (const skill of issuesManifest.methods ?? []) for (const field of ["name", "description", "when_to_use", "when_not_to_use"] as const) {
    if (skill[field]) issuesUsed.add(`issues.skill.${skill.skill_id}.${field.replaceAll("_", "-")}`);
  }
  for (const prompt of ISSUES_INSTRUCTIONS) {
    const id = prompt.prompt_id.replaceAll(".", "-");
    issuesUsed.add(`issues.agent-prompt.${id}.title`);
    issuesUsed.add(`issues.agent-prompt.${id}.purpose`);
  }
  const addRef = (ref: unknown) => {
    if (ref && typeof ref === "object" && "key" in ref && typeof ref.key === "string" && ref.key.startsWith("issues.")) issuesUsed.add(ref.key);
  };
  for (const permission of issuesManifest.permissions ?? []) addRef(permission.reason_text);
  for (const action of issuesManifest.actions ?? []) {
    if (["issues.create", "issues.delete"].includes(action.capability_id)) issuesUsed.add(`issues.capability-library.${action.capability_id.replaceAll(".", "-")}.title`);
    addRef(action.action.title_text);
    addRef(action.action.description_text);
  }
  for (const topic of issuesManifest.ui.help?.topics ?? []) {
    addRef(topic.title);
    addRef(topic.first_visit_tip);
    for (const section of topic.sections) {
      addRef(section.heading);
      addRef(section.body);
      addRef(section.summary);
      for (const item of section.items ?? []) addRef(item);
    }
  }
  const issuesPacks = ["zh", "en", "ja"].map(locale => {
    const read = parseLocalePack(readFileSync(join("plugins/native/issues/locales", `${locale}.json`), "utf8"), { owner: pluginTextOwner(issuesManifest) });
    if (!read.ok) throw new Error(JSON.stringify(read.problems));
    return read.value;
  });
  assert.deepEqual(inspectLocaleSet(issuesPacks, { default: "zh" }), []);
  assert.deepEqual([...issuesUsed].filter(key => !Object.hasOwn(issuesPacks[0]!.messages, key)), [], "every Issues key is defined");
  assert.deepEqual(Object.keys(issuesPacks[0]!.messages).filter(key => !issuesUsed.has(key)), [], "every defined Issues key is used");
  const withdraw = installTextForTest({ packs: issuesPacks, locale: "en", owners: [pluginTextOwner(issuesManifest)] });
  try {
    const html = renderIssuesWorkbench();
    assert.match(html, /placeholder="What went wrong\?/u);
    assert.doesNotMatch(html, /[一-鿿]/u);
  } finally { withdraw(); }
});

test("RAC-546 RAC-547 RAC-548 Coding rootless mount, piece factories and mount order", () => {
  assert.equal(existsSync("plugins/native/coding/src/client.ts"), false);
  assert.equal("CODING_CLIENT_FACTORY_SCRIPT" in coding, false);
  assert.equal("CODING_SETTINGS_CLIENT_SCRIPT" in coding, false);
  const factory = new Function(`return ${CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT}`)() as (host: unknown) => unknown;
  Object.assign(globalThis, { document: { querySelector: () => null } });
  try {
    assert.doesNotThrow(() => factory({ root: { matches: () => false, querySelector: () => null }, clients: {}, translate: (key: string) => key, mountPluginClient: () => assert.fail("mounted without its root") }));
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
  const mount = readFileSync("plugins/native/coding/src/browser/main/mount.ts", "utf8");
  const order = [...mount.matchAll(/^  (mount\w+)\(page\);$/gmu)].map(match => match[1]);
  assert.deepEqual(order, ["mountFoundations", "mountComposerParts", "mountBoard", "mountWork", "mountSessionEvents", "mountControlEvents", "mountForms", "mountComposer", "mountRefresh"]);
  const composer = readFileSync("plugins/native/coding/src/browser/main/mount-composer.ts", "utf8");
  assert.ok(composer.indexOf("  mountDraft(page);") < composer.indexOf("  mountRoundParts(page);"));
});

test("RAC-144 Cognia English parity and retired source-word dictionary", () => {
  assert.throws(() => readFileSync("plugins/native/cognia/src/en.ts"), { code: "ENOENT" });
  const words = pagePack("cognia", "en").messages;
  for (const moved of ["导入知识库", "添加材料", "新建领域", "审阅草稿", "检索问答", "Cognia 请求失败"]) {
    assert.equal(moved in words, false, `${moved} must stay out of cognia en pack`);
  }
  const L = pageText("en", "cognia");
  assert.equal(L("cognia.status.update"), "Update");
  assert.equal(L("cognia.reading.heading"), "Materials");
  assert.equal(L("cognia.selection.count", { count: 2 }), "Selected 2 / 5");
  assert.equal(pageText("zh", "cognia")("cognia.selection.count", { count: 2 }), "已选 2 / 5");
});

test("RAC-168 PCL-09 RAC-916-L4 RAC-166 RAC-1320 Git/Goals/Pages/Shelf unique bundle contracts", () => {
  // Git rootless mount returns null
  const gitFactory = new Function(`return ${GIT_CLIENT_FACTORY_SCRIPT}`)() as (host: unknown, git?: unknown) => unknown;
  assert.equal(gitFactory({ root: { querySelector: () => null }, translate: (key: string) => key, route: (p: string) => p, pluginRoute: (p: string) => p, reviews: { show: async () => {} } }), null);
  // Goals has no legacy pageClient
  assert.equal("pageClient" in goalsWorkbench, false);
  // Pages comment side client uses pluginRoute and ships both oversize keys
  const ports = readFileSync("plugins/native/pages/src/comment-browser-types.ts", "utf8").split("export interface CommentDraft")[0]!;
  assert.doesNotMatch(ports, /\broute\(/u);
  for (const key of ["pages.comments.draft-too-long", "pages.comments.saved-offer-too-long"]) {
    assert.ok(PAGES_CLIENT_FACTORY_SCRIPT.includes(key));
    assertPageWords("pages", [key]);
  }
  // Shelf recipes, hotkeys, settings bridge, and no @xterm deps
  assert.equal(pageText("zh", "shelf")("shelf.settings.hotkey-occupied"), HOTKEY_OCCUPIED);
  assert.equal(pageText("zh", "shelf")("shelf.settings.hotkey-recording"), HOTKEY_RECORDING);
  assert.ok(SHELF_RECIPES.length > 0);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /molisShelfSettingsBridge/u);
  assert.match(SHELF_CLIENT_FACTORY_SCRIPT, /data-shelf-settings/u);
  const shelfPkg = JSON.parse(readFileSync("modules/shelf/package.json", "utf8")) as { dependencies?: Record<string, string>; "molis-work"?: { extraDependencies?: Record<string, string> } };
  assert.deepEqual(Object.keys(shelfPkg.dependencies ?? {}).filter(n => n.startsWith("@xterm/")), []);
  assert.deepEqual(Object.keys(shelfPkg["molis-work"]?.extraDependencies ?? {}).filter(n => n.startsWith("@xterm/")), []);
});

test("F-plugins-rest-w2-10: Diff client resets stale change_index to 0 when a newer turn shrinks to a single file", async () => {
  class StubElement {
    disabled = false;
    hidden = false;
    textContent = "";
    innerHTML = "";
    dataset: Record<string, string> = {};
    private readonly attrs = new Map<string, string>();
    constructor(private readonly selector?: string, private readonly children: Record<string, StubElement> = {}) {}
    matches(query: string) { return query === this.selector; }
    querySelector(query: string) { return this.children[query] ?? null; }
    querySelectorAll() { return []; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    replaceChildren() { this.innerHTML = ""; }
    append() {}
    closest(query: string) { return query === this.selector ? this : null; }
  }
  const spin = new StubElement(".mw-spinner");
  const reload = new StubElement("[data-companion-refresh]", { ".mw-spinner": spin });
  const body = new StubElement("[data-companion-content]");
  const note = new StubElement("[data-companion-status]");
  const root = new StubElement("[data-companion]", {
    "[data-companion-refresh]": reload, "[data-companion-content]": body, "[data-companion-status]": note,
  });
  const listeners = new Map<string, (event: unknown) => void>();
  const requested: string[] = [];
  let singleFile = false;
  let deliver!: (event: RefreshEvent) => void | Promise<void>;
  let late: Promise<void> | undefined;
  const savedGlobals = {
    HTMLElement: globalThis.HTMLElement,
    document: globalThis.document,
    t: (globalThis as Record<string, unknown>).t,
    molisWorkRequest: (globalThis as Record<string, unknown>).molisWorkRequest,
  };
  Object.assign(globalThis, {
    HTMLElement: StubElement,
    document: { createTextNode: (v: string) => v },
    t: { text: (key: string) => key },
    molisWorkRequest: Object.assign(async (url: string) => {
      requested.push(url);
      if (late) { await late; return { html: "<div>stale</div>" }; }
      if (singleFile && url.endsWith("change_index=1")) {
        return { view: { phase: "unavailable", group: "change-set", files: [{ path: "only.ts" }] }, html: "<div>unavailable</div>" };
      }
      return {
        view: { phase: "ready", group: "change-set", files: singleFile ? [{ path: "only.ts" }] : [{ path: "a.ts" }, { path: "b.ts" }] },
        html: singleFile ? "<div>only.ts diff</div>" : `<div>${url}</div>`,
      };
    }, { show() {} }),
  });
  try {
    const factory = new Function(`return ${DIFF_CLIENT_FACTORY_SCRIPT}`)() as (host: unknown) => unknown;
    factory({
      root,
      onRefresh: (handler: typeof deliver) => { deliver = handler; return () => {}; },
      pluginRoute: (path: string) => path,
      mountPluginClient: () => ({
        alive: true, visible: true,
        listen: (target: unknown, name: string, cb: (event: unknown) => void) => { if (target === root) listeners.set(name, cb); },
        whenVisible: (start: (signal: AbortSignal) => void) => { start(new AbortController().signal); return () => {}; },
        own() {},
        assertCurrent(signal?: AbortSignal) { signal?.throwIfAborted(); },
      }),
    });
    await new Promise(resolve => setImmediate(resolve));
    const fileBtn = new StubElement('[data-action="code.show-file"]');
    fileBtn.dataset.changeIndex = "1";
    listeners.get("click")?.({ target: fileBtn });
    await new Promise(resolve => setImmediate(resolve));
    singleFile = true;
    listeners.get("click")?.({ target: reload });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requested, ["/state?change_index=0", "/state?change_index=1", "/state?change_index=1", "/state?change_index=0"]);
    assert.equal(body.innerHTML, "<div>only.ts diff</div>");
    const signal = new AbortController().signal;
    await deliver({ trigger: "invalidated", target: { topics: ["view:comparison"] }, signal });
    assert.equal(requested.at(-1), "/state?change_index=0");
    const held = Promise.withResolvers<void>(), revoked = new AbortController();
    late = held.promise;
    const pending = deliver({ trigger: "invalidated", signal: revoked.signal });
    revoked.abort(); held.resolve(); await pending;
    assert.equal(body.innerHTML, "<div>only.ts diff</div>", "a late comparison cannot repaint after revocation");
    late = undefined;
    await deliver({ trigger: "manual", signal });
    assert.equal(reload.disabled, false);
  } finally {
    for (const [key, value] of Object.entries(savedGlobals)) {
      if (value === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.assign(globalThis, { [key]: value });
    }
  }
});
