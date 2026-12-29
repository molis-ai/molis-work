import { buildSync, transformSync } from "esbuild";
import { runInNewContext } from "node:vm";
import { pageClientScript } from "./fixtures/page-client-script.js";
// Consolidated parameterized client-bundle contract test for all 16 native plugin/module browser bundles
// (replaces 16 duplicate `tests/*-client-bundle.test.ts` files with a single shared `scanTree` pass; Batch 113.1 P2-14).
// Spec IDs preserved: RAC-138..147, RAC-150..159, RAC-162..169, RAC-543..548, RAC-916-L4, RAC-1320, PCL-09, F-plugins-rest-w2-10, SLIM-15.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { HOTKEY_OCCUPIED, HOTKEY_RECORDING, SHELF_BUTTONS } from "@molis-ai/molis-work-module-shelf";
import { renderShelfWorkbench, SHELF_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-module-shelf/surface";
import * as coding from "@molis-ai/molis-work-plugin-coding";
import { AGENT_QUESTION_UNAVAILABLE_CODES } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { workbench as goalsWorkbench } from "@molis-ai/molis-work-plugin-goals/registration";
import { PAGES_TEMPLATES } from "@molis-ai/molis-work-plugin-pages";
import { issuesManifest } from "@molis-ai/molis-work-plugin-issues";
import { inspectLocaleSet, parseLocalePack, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isProductSource, scanTree, workingTreeSnapshot } from "../scripts/gates/translations.mjs";
import { assertPageWords, pagePack, pageText, pageTextScript, promptPlaceKeys, withPageText } from "./fixtures/page-text.js";

const ROOT_ESBUILD = (JSON.parse(readFileSync("package.json", "utf8")) as { devDependencies: Record<string, string> }).devDependencies.esbuild;
assert.ok(ROOT_ESBUILD, "the root package.json declares esbuild");

const SHARED_SCAN = scanTree(workingTreeSnapshot(process.cwd()), isProductSource);

interface BundleSpec {
  readonly id: string;
  readonly owner: string;
  readonly dir: string;
  readonly script: string;
  readonly module?: boolean;
  readonly scriptHeader?: RegExp;
  readonly marks: readonly string[];
  readonly forbiddenBundle?: RegExp;
  readonly checkEsbuildVersion?: boolean;
  readonly checkTypecheckScript?: boolean;
  readonly buildBundlePattern?: RegExp;
  readonly renderEnglish?: () => { html: string; expectedKey?: string };
}

const BUNDLES: readonly BundleSpec[] = [
  {
    id: "RAC-543 RAC-544 RAC-545",
    owner: "coding",
    dir: "plugins/native/coding",
    script: readFileSync("plugins/native/coding/dist/client.mjs", "utf8"),
    module: true,
    marks: ["codingWorkbench", "data-coding-settings"],
    forbiddenBundle: /\/api\/plugins\//u,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/workbench-factory\.ts/,
  },
  {
    id: "RAC-144 RAC-145",
    owner: "cognia",
    dir: "plugins/native/cognia",
    script: readFileSync("plugins/native/cognia/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis-work:model-ready", "webkitdirectory", "cognia.import.nothing", "/import/preview", "/directory-grants"],
    forbiddenBundle: /scope\.fetch|window\.confirm|window\.alert|window\.prompt|1057ecf4-58a6-4c70-9d49-8f55c16483f6/u,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts/,
  },
  {
    id: "RAC-150 RAC-151",
    owner: "dataset",
    dir: "plugins/native/dataset",
    script: readFileSync("plugins/native/dataset/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis:placement-result", "molis:placement-changed", "molis-work:model-ready", "onRefresh", "dataset.save.saved", "dataset.conflict"],
    forbiddenBundle: /molisWorkControlHeaders|2c190cf4-acdf-4090-b805-ddfbc6327da3/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
  },
  {
    id: "RAC-169",
    owner: "diff",
    dir: "plugins/native/diff",
    script: readFileSync("plugins/native/diff/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-companion-refresh"],
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle.*--outfile=dist\/client\.mjs/,
  },
  {
    id: "RAC-154 RAC-155",
    owner: "form",
    dir: "plugins/native/form",
    script: readFileSync("plugins/native/form/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis:placement-result", "molis-work:model-ready", "form.save.saved", "form.conflict"],
    forbiddenBundle: /molisWorkControlHeaders|320281a5-951e-4d88-8059-982a0578e75e/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
  },
  {
    id: "RAC-167 RAC-168",
    owner: "git",
    dir: "plugins/native/git",
    script: readFileSync("plugins/native/git/dist/client.mjs", "utf8"),
    module: true,
    // SLIM-15 exercises marker widths in the shipped editor in git-edit-staging-reviews.e2e.test.ts.
    marks: ["onRefresh", "/prepare-index", "/pulls/sends", "data-git-conflict-resolve", "git.outcome.succeeded", "data-git-conflict-places"],
    forbiddenBundle: /molis-commit-draft:|git\.outcome\.succeeded.*"zh"|"en":/u,
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
  },
  {
    id: "PCL-09",
    owner: "goals",
    dir: "plugins/native/goals",
    script: readFileSync(goalsWorkbench.clientFactory as URL, "utf8"),
    module: true,
    marks: ["molis-work-frame-container:", "molis-work-decision-receipt", "data-assistant-context", "goals.chrome.back-to", "readData"],
    forbiddenBundle: /molisWorkControlHeaders/u,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/u,
  },
  {
    id: "RAC-142 RAC-143",
    owner: "images",
    dir: "plugins/native/images",
    script: readFileSync("plugins/native/images/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis:placement-result", "images.status.running"],
    forbiddenBundle: /molisWorkControlHeaders|life\.fetch/u,
  },
  {
    id: "RAC-138 RAC-139",
    owner: "issues",
    dir: "plugins/native/issues",
    script: readFileSync("plugins/native/issues/dist/client.mjs", "utf8"),
    module: true,
    marks: [".issues-row"],
    forbiddenBundle: /scope\.fetch|window\.confirm|window\.alert|window\.prompt/u,
  },
  {
    id: "RAC-140 RAC-141",
    owner: "jelly",
    dir: "plugins/native/jelly",
    script: readFileSync("plugins/native/jelly/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis-work:select-item", "molis-work:item-unreadable", "jelly.note.saved", "molisWorkRequest.show(", "molisWorkRequest.toast("],
    // Jelly still sends every request through invokeAction. Only rendering a failure can use the page request global.
    forbiddenBundle: /molisWorkControlHeaders|life\.fetch|molisWorkRequest(?!\.(?:show|toast)\()|\/api\/plugins\//u,
  },
  {
    id: "RAC-146 RAC-147",
    owner: "lingguang",
    dir: "plugins/native/lingguang",
    script: readFileSync("plugins/native/lingguang/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis:placement-result", "molis:placement-convert", "molis-work:select-item", "onOpenRecord", "lingguang.revert", "lingguang.save.saved"],
    forbiddenBundle: /molisWorkControlHeaders|life\.fetch|1664eed4-14e6-4a1d-816d-0583cff24bab/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
  },
  {
    id: "RAC-158 RAC-159",
    owner: "pages",
    dir: "plugins/native/pages",
    script: readFileSync("plugins/native/pages/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis:surface-focus", "molis:context-tools", "molis-work:select-item", "data-pages-back", "pages.error.no-project"],
    forbiddenBundle: /molisWorkControlHeaders/u,
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
  },
  {
    id: "RAC-152 RAC-153",
    owner: "ppt",
    dir: "plugins/native/ppt",
    script: readFileSync("plugins/native/ppt/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis:placement-result", "molis-work:model-ready", "ppt.save.saved", "ppt.conflict"],
    forbiddenBundle: /molisWorkControlHeaders|a1be8c16-c50b-45ea-9235-3bc9a4df9e89/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
  },
  {
    id: "RAC-162 RAC-163",
    owner: "schedule",
    dir: "plugins/native/schedule",
    script: readFileSync("plugins/native/schedule/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "data-schedule-row", "molis:assistant-open", "schedule.no-model.ready"],
    forbiddenBundle: /molisWorkControlHeaders|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/u,
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
  },
  {
    id: "RAC-164 RAC-165",
    owner: "shelf",
    dir: "modules/shelf",
    script: SHELF_CLIENT_FACTORY_SCRIPT,
    marks: ["data-assistant-context", "molis:surface-put", "data-shelf-more-menu", "data-shelf-pager", "molis:shelf-refresh", "shelf.request.shelf-request-failed"],
    forbiddenBundle: /molisWorkControlHeaders|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/u,
    checkEsbuildVersion: true,
    checkTypecheckScript: true,
    buildBundlePattern: /esbuild src\/surface\/browser\/factory\.ts --bundle/,
    renderEnglish: () => ({
      html: withPageText("en", ["shelf"], () => renderShelfWorkbench({ materials: [], results: [], clipboard: [], selected_id: null, primitives: { escape: String, text: pageText("en", "shelf") } })),
      expectedKey: "shelf.ui.clipboard-history",
    }),
  },
  {
    id: "RAC-156 RAC-157",
    owner: "workflows",
    dir: "plugins/native/workflows",
    script: readFileSync("plugins/native/workflows/dist/client.mjs", "utf8"),
    module: true,
    marks: ["data-assistant-context", "molis-work:model-ready", "molis-work:select-item", "data-wf-step"],
    forbiddenBundle: /molisWorkControlHeaders|738c293f-f4f6-4752-9526-2580d65c2ae4/u,
    checkEsbuildVersion: true,
    buildBundlePattern: /esbuild src\/browser\/factory\.ts --bundle/,
  },
];

test("SLIM-15 all 16 plugin/module browser bundles satisfy typed esbuild, factory and i18n contracts", () => {
  assert.deepEqual(SHARED_SCAN.problems, [], "shared translation scan reports zero problems");
  for (const spec of BUNDLES) {
    const pkg = JSON.parse(readFileSync(join(spec.dir, "package.json"), "utf8")) as { scripts: Record<string, string>; devDependencies?: Record<string, string> };
    assert.match(pkg.scripts.build, /tsc -p tsconfig\.browser\.json/u, `${spec.owner}: build type-checks tsconfig.browser.json`);
    if (spec.buildBundlePattern) assert.match(pkg.scripts.build, spec.buildBundlePattern, `${spec.owner}: build bundles browser client`);
    if (spec.checkTypecheckScript) assert.match(pkg.scripts.typecheck, /tsc -p tsconfig\.browser\.json/u, `${spec.owner}: typecheck checks tsconfig.browser.json`);
    if (spec.checkEsbuildVersion) assert.equal(pkg.devDependencies?.esbuild, ROOT_ESBUILD, `${spec.owner}: esbuild matches root devDependency`);
    if (spec.module) {
      assert.doesNotThrow(() => transformSync(spec.script, { format: "esm" }), `${spec.owner}: browser module parses`);
    } else {
      assert.doesNotThrow(() => new Function(`return ${spec.script}`), `${spec.owner}: bundle parses as a function expression`);
      assert.match(spec.script, spec.scriptHeader ?? /^\(host\) => \{/u, `${spec.owner}: bundle header matches factory contract`);
    }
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
  const checkScanOwner = (owner: string, owns: (file: string) => boolean, opts: {
    allowDynamic?: (call: (typeof SHARED_SCAN.dynamicCalls)[number]) => boolean;
    extraKeys?: readonly string[];
  } = {}) => {
    const calls = SHARED_SCAN.calls.filter(call => owns(call.file));
    assert.ok(calls.length > 0, `${owner}: translation scanner sees calls`);
    assert.deepEqual(calls.filter(call => /\p{Script=Han}/u.test(call.key)), [], `${owner}: no Chinese translation key`);
    const dynamic = SHARED_SCAN.dynamicCalls.filter(call => owns(call.file) && !opts.allowDynamic?.(call));
    assert.deepEqual(dynamic, [], `${owner}: no unenumerated dynamic translation key`);
    assertPageWords(owner, [...calls.map(call => call.key), ...(opts.extraKeys ?? [])]);
  };

  checkScanOwner("coding", f => f.startsWith("plugins/native/coding/src/browser/"), {
    allowDynamic: call => call.file === "plugins/native/coding/src/browser/main/questions.ts" && call.prefix === "common.agent.question.",
    extraKeys: [
      ...["planner", "reader", "reviewer", "builder"].map(r => `coding.role.${r}`),
      ...AGENT_QUESTION_UNAVAILABLE_CODES.map(code => `common.agent.question.${code}`),
    ],
  });
  checkScanOwner("cognia", f => f === "plugins/native/cognia/src/ui.ts" || f.startsWith("plugins/native/cognia/src/browser/"));
  checkScanOwner("dataset", f => f === "plugins/native/dataset/src/ui.ts" || f.startsWith("plugins/native/dataset/src/browser/"));
  checkScanOwner("diff", f => f.startsWith("plugins/native/diff/src/browser/"));
  checkScanOwner("form", f => f === "plugins/native/form/src/ui.ts" || f.startsWith("plugins/native/form/src/browser/"));
  checkScanOwner("git", f => f.startsWith("plugins/native/git/src/browser/"));
  const goalSources = new Set(Object.keys(buildSync({
    entryPoints: ["plugins/native/goals/src/browser/factory.ts"], bundle: true, platform: "browser", format: "esm", metafile: true, write: false,
  }).metafile.inputs));
  checkScanOwner("goals", f => f.startsWith("plugins/native/goals/src/") && (goalSources.has(f) ||
    f.startsWith("plugins/native/goals/src/browser/") || f === "plugins/native/goals/src/event-history-keys.ts"));
  checkScanOwner("images", f => f === "plugins/native/images/src/ui.ts" || f.startsWith("plugins/native/images/src/browser/"));
  checkScanOwner("lingguang", f => f === "plugins/native/lingguang/src/ui.ts" || f.startsWith("plugins/native/lingguang/src/browser/"));
  checkScanOwner("pages", f => [
    "plugins/native/pages/src/ui.ts", "plugins/native/pages/src/template-cards.ts",
    "plugins/native/pages/src/comment-side-client.ts", "plugins/native/pages/src/comment-editor-client.ts", "plugins/native/pages/src/landing-editor.ts",
  ].includes(f) || f.startsWith("plugins/native/pages/src/browser/"), {
    extraKeys: PAGES_TEMPLATES.flatMap(t => [`pages.template.${t.id}.title`, `pages.template.${t.id}.summary`]),
  });
  checkScanOwner("ppt", f => f === "plugins/native/ppt/src/ui.ts" || f.startsWith("plugins/native/ppt/src/browser/"));
  checkScanOwner("schedule", f => f.startsWith("plugins/native/schedule/src/browser/"));
  checkScanOwner("shelf", f => ["modules/shelf/src/surface/ui.ts", "modules/shelf/src/buttons.ts"].includes(f) || f.startsWith("modules/shelf/src/surface/browser/"), {
    extraKeys: SHELF_BUTTONS.flatMap(button => [button.label, button.short_title, button.blurb, button.choice_label,
      ...(button.choice_hint ? [button.choice_hint] : []), ...button.choices.map(choice => choice.title)].map(ref => ref.key)),
  });
  checkScanOwner("workflows", f => f === "plugins/native/workflows/src/ui.ts" || f.startsWith("plugins/native/workflows/src/browser/"));

  // Issues manifest + prompt + help complete locale pack check (RAC-138)
  const places = promptPlaceKeys(issuesManifest.prompts!);
  assertPageWords("issues", places);
  const issuesUsed = new Set(places.filter(key => key.startsWith("issues.")));
  if (issuesManifest.summary_text && "key" in issuesManifest.summary_text) issuesUsed.add(issuesManifest.summary_text.key);
  for (const skill of issuesManifest.methods ?? []) for (const field of ["name", "description", "when_to_use", "when_not_to_use"] as const) {
    if (skill[field]) issuesUsed.add(`issues.skill.${skill.skill_id}.${field.replaceAll("_", "-")}`);
  }
  for (const prompt of issuesManifest.prompts!) {
    const id = prompt.prompt_id.replaceAll(".", "-");
    issuesUsed.add(`issues.agent-prompt.${id}.title`);
    issuesUsed.add(`issues.agent-prompt.${id}.purpose`);
  }
  const addRef = (ref: unknown) => {
    if (ref && typeof ref === "object" && "key" in ref && typeof ref.key === "string" && ref.key.startsWith("issues.")) issuesUsed.add(ref.key);
  };
  for (const permission of issuesManifest.permissions ?? []) addRef(permission.reason_text);
  for (const action of issuesManifest.actions ?? []) {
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
  // The translated controls are exercised on their real frame in issue-page.e2e.test.ts.
});

test("PFT-02 RAC-546 RAC-547 RAC-548 Coding rootless mount and piece factories", () => {
  assert.equal("CODING_CLIENT_FACTORY_SCRIPT" in coding, false);
  assert.equal("CODING_SETTINGS_CLIENT_SCRIPT" in coding, false);
  assert.equal("CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT" in coding, false);
  const factory = runInNewContext(pageClientScript("coding"), { HTMLElement: class {}, document: { createElement: () => ({}) } });
  assert.doesNotThrow(() => factory({ root: null, mountPluginClient: () => assert.fail("mounted without its root") }));
});

test("PFT-01 a built-in client shares the frame's language tools and follows the active language without changing escaping", () => {
  const client = buildSync({
    stdin: { contents: 'export { t, say, format } from "@molis-ai/molis-work-plugin-sdk/ui";', resolveDir: process.cwd() },
    platform: "browser", format: "iife", globalName: "client", conditions: ["molis-work-frame"], bundle: true, write: false,
  }).outputFiles[0]!.text;
  const context = { document: { documentElement: {} } };
  runInNewContext(pageTextScript("zh", "goals") + "\n" + client, context);
  // Live delegation: replacing the frame's global tools immediately routes through the new implementations.
  assert.equal(runInNewContext(`(() => {
    const origT = t, origSay = say, origFormat = format;
    const calls = [];
    globalThis.t = Object.assign((k, a) => { calls.push(["t", k]); return origT(k, a); }, { text: (k, a) => { calls.push(["t.text", k]); return origT.text(k, a); } });
    globalThis.say = Object.assign((r, o) => { calls.push(["say"]); return origSay(r, o); }, { text: (r, o) => { calls.push(["say.text"]); return origSay.text(r, o); } });
    globalThis.format = {
      date: (at, s, o) => { calls.push(["format.date"]); return origFormat.date(at, s, o); },
      number: (v, s) => { calls.push(["format.number"]); return origFormat.number(v, s); },
      list: Object.assign(xs => { calls.push(["format.list"]); return origFormat.list(xs); }, { text: xs => { calls.push(["format.list.text"]); return origFormat.list.text(xs); } }),
    };
    try {
      client.t("goals.tree-ui.new-goal");
      client.t.text("goals.tree-ui.new-goal");
      client.say({ literal: "A&B" });
      client.say.text({ literal: "A&B" });
      client.format.date("2026-12-26", "date");
      client.format.number(12);
      client.format.list(["A", "B"]);
      client.format.list.text(["A", "B"]);
      return calls.map(c => c[0]).join(",");
    } finally {
      globalThis.t = origT; globalThis.say = origSay; globalThis.format = origFormat;
    }
  })()`, context), "t,t.text,say,say.text,format.date,format.number,format.list,format.list.text");
  for (const [locale, label] of [["zh", "新建目标"], ["en", "New goal"], ["ja", "新しい目標"]] as const) {
    runInNewContext(pageTextScript(locale, "goals"), context);
    assert.equal(runInNewContext("client.t('goals.tree-ui.new-goal')", context), label);
    assert.equal(runInNewContext("client.t.text('goals.tree-ui.new-goal')", context), label);
    assert.equal(runInNewContext("client.say({ literal: 'R&D' })", context), "R&amp;D");
    assert.equal(runInNewContext("client.say.text({ literal: 'R&D' })", context), "R&D");
    assert.equal(runInNewContext("client.format.list.text(['A', 'B'])", context), new Intl.ListFormat(locale, { style: "narrow" }).format(["A", "B"]));
  }
});

test("PFT-02 a built-in client loads before installLanguageText without reading globals early, then delegates once installed", () => {
  const client = buildSync({
    stdin: { contents: 'export { t, say, format } from "@molis-ai/molis-work-plugin-sdk/ui";', resolveDir: process.cwd() },
    platform: "browser", format: "iife", globalName: "client", conditions: ["molis-work-frame"], bundle: true, write: false,
  }).outputFiles[0]!.text;
  let earlyReads = 0;
  const slots = new Map<string, unknown>();
  const context: Record<string, unknown> = { document: { documentElement: {} } };
  for (const name of ["t", "say", "format"]) {
    Object.defineProperty(context, name, {
      configurable: true,
      enumerable: true,
      get() {
        if (!slots.has(name)) earlyReads += 1;
        return slots.get(name);
      },
      set(value: unknown) {
        slots.set(name, value);
      },
    });
  }
  runInNewContext(client, context);
  assert.equal(earlyReads, 0, "loading a built-in client before installLanguageText must not read globalThis.{t,say,format}");
  assert.throws(() => runInNewContext("client.t('goals.tree-ui.new-goal')", context), { name: "TypeError" }, "calling t before install throws without fabricating fallback copy");
  for (const [locale, label] of [["zh", "新建目标"], ["en", "New goal"], ["ja", "新しい目標"]] as const) {
    runInNewContext(pageTextScript(locale, "goals"), context);
    assert.equal(runInNewContext("client.t.text('goals.tree-ui.new-goal')", context), label);
    assert.equal(runInNewContext("client.say({ literal: 'A<B' })", context), "A&lt;B");
    assert.equal(runInNewContext("client.say.text({ literal: 'A<B' })", context), "A<B");
    assert.equal(runInNewContext("client.format.number(1234)", context), new Intl.NumberFormat(locale).format(1234));
    assert.equal(runInNewContext("client.format.list(['A&B', 'C'])", context), new Intl.ListFormat(locale, { style: "narrow" }).format(["A&B", "C"]).replaceAll("&", "&amp;"));
    assert.equal(runInNewContext("client.format.list.text(['A&B', 'C'])", context), new Intl.ListFormat(locale, { style: "narrow" }).format(["A&B", "C"]));
  }
});

test("RAC-144 Cognia English parity and retired source-word dictionary", () => {
  const words = pagePack("cognia", "en").messages;
  for (const moved of ["导入知识库", "添加材料", "新建领域", "审阅草稿", "检索问答", "Cognia 请求失败"]) {
    assert.equal(moved in words, false, `${moved} must stay out of cognia en pack`);
  }
  const parity = ["cognia.status.update", "cognia.reading.heading", "cognia.selection.count"];
  assertPageWords("cognia", parity);
  const en = pageText("en", "cognia");
  const zh = pageText("zh", "cognia");
  for (const key of ["cognia.status.update", "cognia.reading.heading"]) assert.notEqual(en(key), zh(key), `${key} has its own English wording`);
  const two = en("cognia.selection.count", { count: 2 });
  assert.notEqual(two, zh("cognia.selection.count", { count: 2 }));
  assert.ok(two.includes("2") && !two.includes("{count}"), `count is filled in: ${two}`);
  assert.notEqual(en("cognia.selection.count", { count: 3 }), two, "a different count reads differently");
});

test("RAC-168 PCL-09 RAC-916-L4 RAC-166 RAC-1320 Git/Goals/Pages/Shelf unique bundle contracts", () => {
  const mountGit = runInNewContext(pageClientScript("git"), { HTMLElement: class {} });
  assert.equal(mountGit({ root: null }), null);
  // Goals has no legacy pageClient
  assert.equal("pageClient" in goalsWorkbench, false);
  // Shelf recipes, hotkeys, settings bridge, and no @xterm deps
  assert.equal(pageText("zh", "shelf")("shelf.settings.hotkey-occupied"), HOTKEY_OCCUPIED);
  assert.equal(pageText("zh", "shelf")("shelf.settings.hotkey-recording"), HOTKEY_RECORDING);
  assert.ok(SHELF_BUTTONS.length > 0);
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
    addEventListener() {}
    closest(query: string) { return query === this.selector ? this : null; }
  }
  const reload = new StubElement("[data-companion-refresh]");
  const body = new StubElement("[data-companion-content]");
  const note = new StubElement("[data-companion-status]");
  const root = new StubElement("[data-companion]", {
    "[data-companion-list]": new StubElement("[data-companion-list]"),
    "[data-companion-refresh]": reload, "[data-companion-content]": body, "[data-companion-status]": note, "[data-diff-sources]": new StubElement("[data-diff-sources]"),
  });
  const listeners = new Map<string, (event: unknown) => void>();
  const requested: string[] = [];
  let singleFile = false;
  let deliver!: (event: RefreshEvent) => void | Promise<void>;
  let late: Promise<void> | undefined;
  const request = async (url: string) => {
    requested.push(url);
    if (late) {
      await late;
      return { view: { phase: "ready", group: "change-set", files: [], rows: [], message: "stale" } };
    }
    const params = new URL(url, "https://work.test").searchParams;
    const unavailable = singleFile && params.get("change_index") === "1";
    const files = (singleFile ? ["only.ts"] : ["a.ts", "b.ts"]).map(path => ({ path, kind: "modified", added_lines: 1, removed_lines: 0 }));
    return { sources: [{ group: "change-set", ready: true, pinned: ["changeset"] }], view: {
      phase: unavailable ? "unavailable" : "ready", group: "change-set", files,
      message: unavailable ? "unavailable" : "", mode: "unified",
      rows: unavailable ? [] : [{ kind: "insert", after_number: 1, text: files[Number(params.get("change_index"))]!.path + " diff" }],
    } };
  };
  const factory = runInNewContext(pageTextScript("zh", "diff") + "\n" + pageClientScript("diff"), {
    AbortSignal, HTMLElement: StubElement, window: {}, setTimeout, clearTimeout,
    document: { documentElement: { lang: "zh" }, createTextNode: (v: string) => v },
    molisWorkRequest: Object.assign(request, { show(_node: unknown, error: unknown) { throw error; } }),
  });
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
  assert.ok(body.innerHTML.includes("b.ts diff"));
  singleFile = true;
  listeners.get("click")?.({ target: reload });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const second = "/state?change_index=1&group=change-set";
  const first = "/state?change_index=0&group=change-set";
  assert.deepEqual(requested, ["/state?change_index=0", second, second, first]);
  assert.ok(body.innerHTML.includes("only.ts diff"));
  const current = body.innerHTML;
  const signal = new AbortController().signal;
  await deliver({ trigger: "invalidated", target: { topics: ["view:comparison"] }, signal });
  assert.equal(requested.at(-1), first);
  const held = Promise.withResolvers<void>(), revoked = new AbortController();
  late = held.promise;
  const pending = deliver({ trigger: "invalidated", signal: revoked.signal });
  revoked.abort(); held.resolve(); await pending;
  assert.equal(body.innerHTML, current, "a late comparison cannot repaint after revocation");
  late = undefined;
  await deliver({ trigger: "manual", signal });
  assert.equal(reload.disabled, false);
});
