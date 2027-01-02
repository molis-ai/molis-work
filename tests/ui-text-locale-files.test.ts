import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, defineArtifactPreviewAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { HOST_FRAMED_SURFACES } from "@molis-ai/molis-work-app-workbench";
import { PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions, readKeptPackage } from "@molis-ai/molis-work-app-local-host/testing";
import { packPluginProject, runPluginCli, validatePluginLocaleFiles, validatePluginManifestFile } from "@molis-ai/molis-work-plugin-cli";
import { assertPluginLocales, inspectPluginLocales, loadDevelopmentLocalePacks, parsePluginPackage, pluginLocaleFilePaths, pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { assertPluginLocales as validateAuthorLocales, createTextReader, inspectLocaleSet, parseLocalePack, pluginTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { scanTree } from "../scripts/gates/translations.mjs";
import { declarationManifest } from "./fixtures/declaration-manifest.js";
import { packageAuthor, packageFiles, payloadOf, codeBundle, type PackageFiles } from "./fixtures/code-package.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";

// A plugin's language files: one reading function for every source (specs/font-and-skin-system/a-section-contract.md §6.2). `T7` in §10.

const PLUGIN_ID = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9";
const LOCALES = { default: "en", available: ["en", "zh"], text_prefix: "notes" };

const manifestOf = (parts: Record<string, unknown> = {}, locales: unknown = LOCALES) =>
  declarationManifest({ plugin_uuid: PLUGIN_ID, ui: { contributions: [], locales }, ...parts }) as unknown as PluginManifest;
const packText = (locale: string, messages: Record<string, unknown>, parts: Record<string, unknown> = {}) =>
  JSON.stringify({ format_version: 1, owner: PLUGIN_ID, locale, messages, ...parts });
/** Whose files they are, as the platform reads it from the Manifest: never from a language file. */
const WORDS = pluginTextOwner(manifestOf());
const GOOD: Record<string, string> = {
  "locales/en.json": packText("en", { "notes.main.saved": "Saved {count}" }),
  "locales/zh.json": packText("zh", { "notes.main.saved": "已保存 {count}" }),
};
const reader = (files: Record<string, string>) => (name: string) => files[name] ?? null;
const codes = (manifest: PluginManifest, files: Record<string, string>) => inspectPluginLocales(manifest, reader(files)).map((problem) => problem.code);

test("FSS-35 FSS-38 Artifact title words require a default short line and use the default when another language lacks it", () => {
  const key = "notes.artifacts.type-title";
  const action = defineArtifactPreviewAction("notes.artifacts.preview", "Preview", []);
  const manifest = parsePluginManifest(manifestOf({ actions: [action], artifacts: { produces: [
    { artifact_type_id: "035522cd-33c9-4d5f-ae3e-8fc03e5baf87", schema_version: 1, title: "Original note", title_text: { key }, preview: { capability_id: action.capability_id } },
  ], consumes: [] } }));
  assert.ok(inspectPluginLocales(manifest, reader(GOOD)).some(issue => issue.blocking && issue.file === "locales/en.json"
    && issue.key === key && issue.code === "ui.locale_directory_word" && issue.reason.includes("the default language cannot lack it")));
  assert.throws(() => validateAuthorLocales(manifest, reader(GOOD)), {
    code: "plugin.package_invalid", text_key: "common.error.invalid", message: /locales\/en\.json notes\.artifacts\.type-title.*ui\.locale_directory_word/u,
  });
  const withTitle = (value: unknown) => ({ ...GOOD, "locales/en.json": packText("en", { "notes.main.saved": "Saved {count}", [key]: value }) });
  for (const invalid of ["{count} notes", { plural_arg: "count", forms: { one: "One note", other: "Several notes" } }, "Two\nlines"]) {
    assert.throws(() => validateAuthorLocales(manifest, reader(withTitle(invalid))), {
      code: "plugin.package_invalid", text_key: "common.error.invalid", message: /notes\.artifacts\.type-title/u,
    });
  }
  assert.doesNotThrow(() => validateAuthorLocales(manifest, reader(withTitle("x".repeat(801)))));
  const files = withTitle("Saved note");
  assert.deepEqual(validateAuthorLocales(manifest, reader(files)).map(({ code, key, blocking }) => [code, key, blocking]),
    [["ui.locale_missing_key", key, false]]);
  const owner = pluginLocaleReader(manifest, reader(files))!;
  const title = createTextReader({ locale: "zh", packs: [owner.pack("en")!, owner.pack("zh")!] });
  assert.equal(title.text({ owner: PLUGIN_ID, key }), "Saved note");
});

test("FSS-53 a good set of files has nothing to say, and a Manifest without ui.locales reads nothing", () => {
  assert.deepEqual(inspectPluginLocales(manifestOf(), reader(GOOD)), []);
  const read = () => assert.fail("nothing is declared, so nothing is read");
  assert.deepEqual(inspectPluginLocales(declarationManifest({ plugin_uuid: PLUGIN_ID }) as unknown as PluginManifest, read), []);
  assert.equal(pluginLocaleReader(declarationManifest({ plugin_uuid: PLUGIN_ID }) as unknown as PluginManifest, read), null);
  assert.deepEqual(pluginLocaleFilePaths(manifestOf()), ["locales/en.json", "locales/zh.json"]);
});

test("FSS-53 a declared language without its file is refused, and says which", () => {
  const [problem] = inspectPluginLocales(manifestOf(), reader({ "locales/en.json": GOOD["locales/en.json"]! }));
  assert.equal(problem!.code, "ui.locale_file_missing");
  assert.equal(problem!.file, "locales/zh.json");
  assert.equal(problem!.blocking, true);
  assert.throws(() => assertPluginLocales(manifestOf(), reader({ "locales/en.json": GOOD["locales/en.json"]! })), { code: "plugin.package_invalid", text_key: "common.error.invalid", message: /locales\/zh\.json/u });
});

test("FSS-53 pack.owner and pack.locale have to match the declaration: a file says nothing of its own", () => {
  assert.deepEqual(codes(manifestOf(), { ...GOOD, "locales/zh.json": packText("zh", { "notes.main.saved": "x" }, { owner: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" }) }), ["ui.locale_owner"]);
  assert.deepEqual(codes(manifestOf(), { ...GOOD, "locales/zh.json": packText("en", { "notes.main.saved": "x {count}" }) }), ["ui.locale_file_mismatch"]);
});

test("FSS-53 the languages are compared with each other: the default short of a key and differing arguments block, a language short of one only tells", () => {
  assert.deepEqual(codes(manifestOf(), { ...GOOD, "locales/zh.json": packText("zh", { "notes.main.saved": "已保存 {total}" }) }), ["ui.locale_args"]);
  assert.deepEqual(codes(manifestOf(), { ...GOOD, "locales/zh.json": packText("zh", { "notes.main.saved": "已保存 {count}", "notes.main.extra": "多" }) }), ["ui.locale_extra_key"]);
  const short = inspectPluginLocales(manifestOf(), reader({ "locales/en.json": packText("en", { "notes.main.saved": "Saved {count}", "notes.main.more": "More" }), "locales/zh.json": GOOD["locales/zh.json"]! }));
  assert.deepEqual(short.map(({ code, blocking }) => [code, blocking]), [["ui.locale_missing_key", false]]);
});

test("FSS-53 a language nobody asks for is not read, and one that was read is not read again", () => {
  const reads: string[] = [];
  const locales = pluginLocaleReader(manifestOf(), (name) => { reads.push(name); return GOOD[name] ?? null; })!;
  assert.equal(locales.owner, PLUGIN_ID);
  assert.equal(locales.default, "en");
  assert.deepEqual(reads, [], "making the reader reads nothing");
  assert.equal(locales.pack("en")!.messages["notes.main.saved"], "Saved {count}");
  assert.equal(locales.pack("en")!.locale, "en");
  assert.deepEqual(reads, ["locales/en.json"]);
  assert.equal(locales.pack("fr"), null, "not declared, so not looked for");
  assert.deepEqual(reads, ["locales/en.json"]);
});

test("FSS-53 reading a bad file while running does not throw: no pack, and the problem is there to see", () => {
  const locales = pluginLocaleReader(manifestOf(), reader({ ...GOOD, "locales/zh.json": "{" }))!;
  assert.equal(locales.pack("zh"), null);
  assert.equal(locales.pack("zh"), null, "and it is not read twice");
  assert.deepEqual(locales.problems().map((problem) => problem.code), ["ui.json_syntax"]);
  assert.ok(locales.pack("en"));
});

test("FSS-70 a plugin's words are strict unless its parsed Manifest is a content pack: the language file has no say, and neither does a caller", () => {
  const withMarkup = { ...GOOD, "locales/en.json": packText("en", { "notes.main.saved": "<b> {count}" }) };
  assert.deepEqual(codes(manifestOf(), withMarkup), ["ui.locale_markup"]);
  const marked = { ...GOOD, "locales/en.json": packText("en", { "notes.main.saved": "<b> {count}" }, { contentPack: true }) };
  assert.deepEqual(codes(manifestOf(), marked), ["ui.locale_markup"], "a language file cannot claim to be a content pack: its words are still checked for markup");
  assert.deepEqual(codes(manifestOf({ entrypoints: [] }), withMarkup), [], "the manifest of a content pack");
  assert.equal(pluginLocaleReader(manifestOf(), reader(withMarkup))!.pack("en"), null, "the running side has the same rule");
  assert.ok(pluginLocaleReader(manifestOf({ entrypoints: [] }), reader(withMarkup))!.pack("en"));
});

test("FSS-70 a content pack's word goes through createTextReader escaped once, and .text gives it as written", () => {
  const files = { ...GOOD, "locales/en.json": packText("en", { "notes.main.saved": "R&D {count}", "notes.main.pic": "<img onerror=x>" }), "locales/zh.json": packText("zh", { "notes.main.saved": "研发 {count}", "notes.main.pic": "图" }) };
  const pack = pluginLocaleReader(manifestOf({ entrypoints: [] }), reader(files))!.pack("en")!;
  const say = createTextReader({ packs: [pack], locale: "en" });
  const picture = tryOwnedTextRef({ key: "notes.main.pic" }, WORDS)!;
  assert.equal(say(picture), "&lt;img onerror=x&gt;");
  assert.equal(say.text(picture), "<img onerror=x>");
});

test("FSS-70 a package with a placeholder that is no name is refused for a content pack too", () => {
  assert.deepEqual(codes(manifestOf({ entrypoints: [] }), { ...GOOD, "locales/zh.json": packText("zh", { "notes.main.saved": "{foo bar}" }) }), ["ui.locale_placeholder"]);
});

// Everything below reads a real project directory.
function withProject(run: (directory: string) => void | Promise<void>): () => Promise<void> {
  return async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "molis-locale-files-"));
    try { await run(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
  };
}

function writeProject(directory: string, manifest: PluginManifest, files: Record<string, string> = GOOD): void {
  // The install format's entry is `index.mjs` (`PLUGIN_PACKAGE_FILES.entry`); the project's Manifest names it.
  const entrypoints = [{ deployment: "local", entrypoint: "./" + PLUGIN_PACKAGE_FILES.entry }];
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({ ...manifest, entrypoints }, null, 2));
  writeFileSync(path.join(directory, PLUGIN_PACKAGE_FILES.entry), "export default {};\n");
  mkdirSync(path.join(directory, "locales"), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(directory, name), text);
}

const outputOf = () => { const lines: string[] = []; return { lines, stdout: (line: string) => lines.push(line), stderr: (line: string) => lines.push(line) }; };

test("FSS-53 pack brings the declared language files without the author listing them, and parsePluginPackage holds it to them", withProject(async (directory) => {
  writeProject(directory, manifestOf());
  const bundle = await packPluginProject(directory, path.join(directory, "out.json"));
  const packed = bundle.payload.files.map((file) => file.path);
  assert.ok(packed.includes("locales/en.json") && packed.includes("locales/zh.json"), packed.join());
  const withoutOne = { ...bundle.payload, files: bundle.payload.files.filter((file) => file.path !== "locales/zh.json") };
  assert.deepEqual(pluginLocaleFilePaths(withoutOne.manifest).filter(path => !withoutOne.files.some(file => file.path === path)), ["locales/zh.json"]);
  assert.throws(() => parsePluginPackage({ payload: withoutOne }), { code: "plugin.package_invalid", text_key: "common.error.invalid", message: /locale file.*missing/i });
}));

test("FSS-53 pack reads only the install format's files: a package.json or any other file beside them is not packed", withProject(async (directory) => {
  writeProject(directory, manifestOf());
  writeFileSync(path.join(directory, "package.json"), JSON.stringify({ name: "notes", files: ["manifest.json", "index.mjs", "secret.txt"] }));
  writeFileSync(path.join(directory, "secret.txt"), "not for the package");
  const bundle = await packPluginProject(directory, path.join(directory, "out.json"));
  assert.deepEqual(bundle.payload.files.map((file) => file.path).sort(), ["index.mjs", "locales/en.json", "locales/zh.json", "manifest.json"]);
}));

function localeRefusal(code: string, value?: string) {
  return (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "plugin.package_invalid");
    assert.equal(error.text_key, "workbench.plugin-cli.error.translations");
    const problems = error.details?.locale_problems;
    assert.ok(Array.isArray(problems));
    const issue = problems.find(item => item.file === "locales/zh.json" && item.code === code);
    assert.ok(issue);
    if (value !== undefined) assert.ok(issue.reason.includes(value));
    return true;
  };
}

test("FSS-53 pack refuses a missing file, a wrong owner and a wrong language, and writes nothing", withProject(async (directory) => {
  const output = path.join(directory, "out.json");
  writeProject(directory, manifestOf(), { "locales/en.json": GOOD["locales/en.json"]! });
  await assert.rejects(packPluginProject(directory, output), localeRefusal("ui.locale_file_missing"));
  writeProject(directory, manifestOf(), { ...GOOD, "locales/zh.json": packText("zh", { "notes.a": "x" }, { owner: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" }) });
  await assert.rejects(packPluginProject(directory, output), localeRefusal("ui.locale_owner", "e09bb1cc-e709-492a-a1f8-b27ed89514c8"));
  writeProject(directory, manifestOf(), { ...GOOD, "locales/zh.json": packText("en", { "notes.main.saved": "x {count}" }) });
  await assert.rejects(packPluginProject(directory, output), localeRefusal("ui.locale_file_mismatch", "en"));
  assert.throws(() => lstatSync(output), { code: "ENOENT" });
}));

test("FSS-53 pack does not follow a symbolic link out of the project", withProject(async (directory) => {
  const outside = path.join(directory, "outside");
  const project = path.join(directory, "project");
  mkdirSync(outside);
  mkdirSync(project);
  writeProject(project, manifestOf());
  rmSync(path.join(project, "locales/zh.json"));
  writeFileSync(path.join(outside, "secret.json"), GOOD["locales/zh.json"]!);
  symlinkSync(path.join(outside, "secret.json"), path.join(project, "locales/zh.json"));
  await assert.rejects(packPluginProject(project, path.join(directory, "out.json")), { code: "plugin.package_invalid", text_key: "workbench.plugin-cli.error.regular-file", text_args: { file: "locales/zh.json" } });
}));

type LocaleIssue = { code: string; key: string | null; locale: string; file: string; line?: number; blocking: boolean };

test("pack checks JS calls, forwarded keys, ownership and language arguments before writing", withProject(async directory => {
  writeProject(directory, manifestOf());
  const file = path.join(directory, "packed.json");
  const entry = path.join(directory, "index.mjs");
  const source = (key: string, call = "label(labels[state])") => [
    'import { t as translate } from "@molis-ai/molis-work-plugin-sdk/ui";',
    'const label = key => translate.text(key);',
    'const labels = Object.freeze({ saved: "notes.main.saved", other: "' + key + '" });',
    `export const render = state => ${call};`,
  ].join("\n");
  writeFileSync(entry, source("notes.main.saved", 'translate("notes.main.absent")'));
  const output = outputOf();
  assert.equal(await runPluginCli(["pack", directory, file], output), 1);
  const refused = JSON.parse(output.lines[0]!);
  assert.equal(refused.packed, false);
  assert.equal(refused.code, "plugin.package_invalid");
  assert.deepEqual(refused.details.locale_problems.map((issue: LocaleIssue) => [issue.code, issue.file, issue.line, issue.key]),
    [["ui.locale_missing_key", "index.mjs", 4, "notes.main.absent"]]);
  assert.throws(() => lstatSync(file), { code: "ENOENT" });

  writeFileSync(entry, source("notes.main.maybe", 'translate(labels[state] ?? "notes.main.typo")'));
  const fallback = outputOf();
  assert.equal(await runPluginCli(["pack", directory, file], fallback), 1);
  assert.deepEqual(JSON.parse(fallback.lines[0]!).details.locale_problems.map(({ key, blocking }: LocaleIssue) => [key, blocking]),
    [["notes.main.typo", true]]);

  writeFileSync(entry, source("notes.main.absent"));
  const inferred = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "inferred.json")], inferred), 0);
  assert.deepEqual(JSON.parse(inferred.lines[0]!).locale_notes.map(({ code, key, blocking }: LocaleIssue) => [code, key, blocking]),
    [["ui.locale_missing_key", "notes.main.absent", false]]);

  writeFileSync(entry, source("workbench.private.title"));
  const foreign = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "foreign.json")], foreign), 0);
  assert.deepEqual(JSON.parse(foreign.lines[0]!).locale_notes.map(({ code, key, blocking }: LocaleIssue) => [code, key, blocking]),
    [["ui.locale_key_owner", "workbench.private.title", false]]);

  writeFileSync(entry, source("common.error.internal"));
  const zh = path.join(directory, "locales/zh.json");
  writeFileSync(zh, packText("zh", { "notes.main.saved": "已保存 {total}" }));
  const mismatch = outputOf();
  assert.equal(await runPluginCli(["pack", directory, file], mismatch), 1);
  const failure = JSON.parse(mismatch.lines[0]!);
  assert.equal(failure.code, "plugin.package_invalid");
  assert.deepEqual(failure.details.locale_problems.map(({ code, key }: LocaleIssue) => [code, key]), [["ui.locale_args", "notes.main.saved"]]);
  assert.throws(() => lstatSync(file), { code: "ENOENT" });

  writeFileSync(zh, GOOD["locales/zh.json"]!);
  const clean = outputOf();
  assert.equal(await runPluginCli(["pack", directory, file], clean), 0, clean.lines.join());
  assert.equal(JSON.parse(clean.lines[0]!).locale_notes, undefined);
  assert.equal(parsePluginPackage(JSON.parse(readFileSync(file, "utf8"))).payload.manifest.plugin_uuid, PLUGIN_ID);
}));

test("pack only follows SDK translators and ignores repository conventions and unrelated text in tables", withProject(async directory => {
  writeProject(directory, manifestOf());
  writeFileSync(path.join(directory, "index.mjs"), [
    'import { readFile } from "node:fs/promises";',
    'import { t as translate } from "@molis-ai/molis-work-plugin-sdk/ui";',
    'const readText = path => readFile(path); readText("data/seed.txt");',
    'globalThis.t("notes.unrelated.global");',
    'function useOther(translate) { translate("notes.unrelated.shadow"); }',
    'const VIEW = { title: "notes.main.saved", route: "notes.home-view" };',
    'translate(VIEW.title, { count: 1 }); translate(VIEW["title"], { count: 1 });',
    'const rows = ["notes.main.saved", "保存", "Save"];',
    'export const label = i => translate(rows[i], { count: i });',
  ].join("\n"));
  writeFileSync(path.join(directory, "format.ts"), 'const format: (a: string, b: Record<string, number|string>) => string = a => a; format("notes.other.format", {});');
  const output = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out.json")], output), 0, output.lines.join());
  assert.equal(JSON.parse(output.lines[0]!).locale_notes, undefined);
}));

test("pack reports a possible key in a forwarded parameter without refusing an ordinary id", withProject(async directory => {
  writeProject(directory, manifestOf());
  writeFileSync(path.join(directory, "index.mjs"), [
    'import { t } from "@molis-ai/molis-work-plugin-sdk/ui";',
    'const label = (value, isKey) => isKey ? t(value) : value;',
    'label("notes.raw-id", false); label("notes.main.saved", true);',
  ].join("\n"));
  const output = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out.json")], output), 0);
  assert.deepEqual(JSON.parse(output.lines[0]!).locale_notes.map(({ code, key, blocking }: LocaleIssue) => [code, key, blocking]),
    [["ui.locale_missing_key", "notes.raw-id", false]]);
}));

test("pack skips test and story sources and reports oversized source outside the bundle", withProject(async directory => {
  writeProject(directory, manifestOf());
  const source = 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; t("notes.test.fake");';
  for (const name of ["page.spec.ts", "page.test.js", "page.stories.jsx", "__tests__/page.ts", "stories/page.ts"]) {
    mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
    writeFileSync(path.join(directory, name), source);
  }
  mkdirSync(path.join(directory, "generated"));
  const large = "generated/unused.js";
  writeFileSync(path.join(directory, large), "");
  truncateSync(path.join(directory, large), 65 * 1024 * 1024);
  const file = path.join(directory, "out.json"), output = outputOf();
  assert.equal(await runPluginCli(["pack", directory, file], output), 0, output.lines.join());
  const notes: LocaleIssue[] = JSON.parse(output.lines[0]!).locale_notes;
  assert.ok(notes.some(note => note.code === "ui.locale_scan_limit" && note.file === large && !note.blocking));
  assert.ok(!parsePluginPackage(JSON.parse(readFileSync(file, "utf8"))).payload.files.some(item => item.path === large));
}));

test("pack checks JSX, CJS and CTS source calls", withProject(async directory => {
  writeProject(directory, manifestOf());
  writeFileSync(path.join(directory, "labels.jsx"), 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; export const page = <p>{t("notes.main.absent")}</p>;');
  writeFileSync(path.join(directory, "labels.cjs"), 'const { t: say } = require("@molis-ai/molis-work-plugin-sdk/ui"); say("notes.main.absent");');
  writeFileSync(path.join(directory, "labels.cts"), 'import * as ui from "@molis-ai/molis-work-plugin-sdk/ui"; ui.t("notes.main.absent");');
  const output = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out.json")], output), 1);
  const problems: LocaleIssue[] = JSON.parse(output.lines[0]!).details.locale_problems;
  assert.deepEqual(problems.map(issue => issue.file).sort(), ["labels.cjs", "labels.cts", "labels.jsx"]);
}));

test("content pack rejects missing translations and argument mismatches, then packs tag examples with notes", withProject(async directory => {
  const file = path.join(directory, "out.json");
  mkdirSync(path.join(directory, "skills/guide"), { recursive: true });
  writeFileSync(path.join(directory, "skills/guide/SKILL.md"), "---\nname: guide\ndescription: A guide.\napplies_to: both\n---\n\nRead this guide.\n");
  writeFileSync(path.join(directory, "pack-content.json"), JSON.stringify({ plugin_uuid: PLUGIN_ID, name: "Notes", publisher_id: "example", locales: LOCALES }));
  mkdirSync(path.join(directory, "locales"));
  const skill = { "notes.skill.guide.description": "A", "notes.skill.guide.when-not-to-use": "B" };
  writeFileSync(path.join(directory, "locales/en.json"), packText("en", { ...skill, "notes.main.title": "<b>Notes</b>", "notes.main.saved": "Saved {count}" }));
  const zh = path.join(directory, "locales/zh.json");
  for (const [code, messages] of [
    ["ui.locale_missing_key", { "notes.main.saved": "已保存 {count}" }],
    ["ui.locale_args", { "notes.main.title": "笔记", "notes.main.saved": "已保存 {total}" }],
  ] as const) {
    writeFileSync(zh, packText("zh", { ...skill, ...messages }));
    const output = outputOf();
    assert.equal(await runPluginCli(["pack", directory, file], output), 1, output.lines.join());
    assert.deepEqual(JSON.parse(output.lines[0]!).details.locale_problems.map((issue: LocaleIssue) => [issue.code, issue.locale]), [[code, "zh"]]);
    assert.throws(() => lstatSync(file), { code: "ENOENT" });
  }
  writeFileSync(zh, packText("zh", { ...skill, "notes.main.title": "笔记", "notes.main.saved": "已保存 {count}" }));
  const clean = outputOf();
  assert.equal(await runPluginCli(["pack", directory, file], clean), 0, clean.lines.join());
  const notes: LocaleIssue[] = JSON.parse(clean.lines[0]!).locale_notes;
  assert.deepEqual(notes.filter(issue => issue.code === "ui.locale_unreferenced_key").map(issue => issue.key).sort(),
    ["notes.main.saved", "notes.main.title", "notes.skill.guide.when-not-to-use"]);
  const bundle = parsePluginPackage(JSON.parse(readFileSync(file, "utf8")));
  assert.deepEqual(bundle.payload.manifest.entrypoints, []);
  assert.ok(bundle.payload.files.some(item => item.path === "locales/zh.json"));
}));

test("an entrypoint-free manifest packs literal tag examples under runtime locale rules", withProject(async directory => {
  const manifest = manifestOf({ entrypoints: [], methods: [{
    skill_id: "guide", name: "Guide", description: "A guide.", summary: "A guide.", tools: [], applies_to: "both", body: "skills/guide/SKILL.md",
  }] });
  mkdirSync(path.join(directory, "skills/guide"), { recursive: true });
  writeFileSync(path.join(directory, "skills/guide/SKILL.md"), "Read this guide.");
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest));
  mkdirSync(path.join(directory, "locales"));
  const files = { ...GOOD, "locales/en.json": packText("en", { "notes.main.saved": "Use <b> {count}" }) };
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(directory, name), text);
  assert.deepEqual(inspectPluginLocales(manifest, reader(files)), []);
  const bundle = await packPluginProject(directory, path.join(directory, "out.json"));
  assert.deepEqual(bundle.payload.manifest.entrypoints, []);
}));

test("dev accepts in-project links for locales and manifest while pack refuses each link", withProject(async directory => {
  writeProject(directory, manifestOf());
  const file = path.join(directory, "manifest.json");
  for (const name of ["locales", "manifest.json"]) {
    const link = path.join(directory, name), target = link + ".source";
    renameSync(link, target);
    symlinkSync(target, link);
    const manifest = await validatePluginManifestFile(file);
    assert.ok((await loadDevelopmentLocalePacks(directory, manifest))!.pack("zh"));
    assert.ok((await validatePluginLocaleFiles(file, manifest)).every(issue => !issue.blocking));
    await assert.rejects(packPluginProject(directory, path.join(directory, "out.json")), { code: "plugin.package_invalid" });
    rmSync(link);
    renameSync(target, link);
  }
}));

test("pack checks TypeScript against only the languages the plugin declares", withProject(async directory => {
  writeProject(directory, manifestOf({}, { ...LOCALES, default: "zh", available: ["zh"] }), { "locales/zh.json": GOOD["locales/zh.json"]! });
  const source = 'import * as ui from "@molis-ai/molis-work-plugin-sdk/ui"; export const word = () => ui.t("notes.main.saved", { count: 1 });';
  writeFileSync(path.join(directory, "labels.ts"), source);
  writeFileSync(path.join(directory, "labels.test.ts"), 'globalThis.t("notes.test.only");');
  const output = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out.json")], output), 0, output.lines.join());
  assert.equal(JSON.parse(output.lines[0]!).locale_notes, undefined);

  // Omitting a required placeholder argument surfaces a non-blocking locale_notes advisory in plugin CLI mode.
  writeFileSync(path.join(directory, "labels.ts"), 'import * as ui from "@molis-ai/molis-work-plugin-sdk/ui"; export const word = () => ui.t("notes.main.saved");');
  const missingArg = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out-note.json")], missingArg), 0, missingArg.lines.join());
  assert.deepEqual(
    JSON.parse(missingArg.lines[0]!).locale_notes.map(({ code, key, blocking }: LocaleIssue) => [code, key, blocking]),
    [["ui.locale_missing_args", "notes.main.saved", false]],
  );
}));

test("pack reports a spliced key and an unused word while counting Manifest references", withProject(async directory => {
  const title = "notes.main.title";
  writeProject(directory, manifestOf({ name_text: { key: title } }), {
    "locales/en.json": packText("en", { [title]: "Notes", "notes.main.unused": "Old" }),
    "locales/zh.json": packText("zh", { [title]: "笔记", "notes.main.unused": "旧" }),
  });
  mkdirSync(path.join(directory, "src"));
  writeFileSync(path.join(directory, "src/labels.js"), 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; export const label = state => t("notes.main." + state);');
  writeFileSync(path.join(directory, "index.mjs"), 'export { label } from "./src/labels.js";');
  const output = outputOf(), file = path.join(directory, "out.json");
  assert.equal(await runPluginCli(["pack", directory, file], output), 0, output.lines.join());
  const notes: LocaleIssue[] = JSON.parse(output.lines[0]!).locale_notes;
  assert.deepEqual(notes.map(note => [note.code, note.key, note.file, note.blocking]), [
    ["ui.locale_unreferenced_key", "notes.main.unused", "locales/en.json", false],
    ["ui.locale_dynamic_key", null, "src/labels.js", false],
  ]);
  assert.ok(lstatSync(file).isFile());
}));

test("dev rejects a missing key in TSX before the Host starts, including without a locale declaration", withProject(async directory => {
  let started = false;
  const host = {
    async runDevelopment() { started = true; throw new Error("unexpected development run"); },
    async install() { return {}; },
  };
  for (const manifest of [manifestOf(), manifestOf({ ui: { contributions: [] } })]) {
    writeProject(directory, manifest);
    writeFileSync(path.join(directory, "page.tsx"), 'import { t } from "@molis-ai/molis-work-plugin-sdk/ui"; export const page = <p>{t("notes.main.absent")}</p>;');
    const output = outputOf();
    assert.equal(await runPluginCli(["dev", directory], output, host), 1);
    const error = JSON.parse(output.lines[0]!);
    assert.equal(error.code, "plugin.package_invalid");
    assert.equal(error.details.locale_problems[0].key, "notes.main.absent");
    if (!manifest.ui.locales) assert.ok(error.details.locale_problems[0].fix.includes("ui.locales"));
    assert.equal(started, false);
  }
}));

test("FSS-53 the CLI's pack reads the language files beside the Manifest: both a bad placeholder and a missing translation refuse packing", withProject(async (directory) => {
  const file = path.join(directory, "manifest.json");
  writeProject(directory, manifestOf());
  let output = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out-1.json")], output), 0, output.lines.join());
  assert.equal(JSON.parse(output.lines[0]!).packed, true);
  writeFileSync(path.join(directory, "locales/zh.json"), packText("zh", { "notes.main.saved": "已保存 {标题}" }));
  output = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out-2.json")], output), 1);
  const refused = JSON.parse(output.lines[0]!);
  assert.equal(refused.packed, false);
  assert.equal(refused.code, "plugin.package_invalid");
  assert.equal(refused.text_key, "workbench.plugin-cli.error.translations");
  assert.ok(refused.details.locale_problems.some((issue: LocaleIssue & { reason: string }) =>
    issue.file === "locales/zh.json" && issue.code === "ui.locale_placeholder" && issue.reason.includes("{标题}")));
  writeFileSync(path.join(directory, "locales/en.json"), packText("en", { "notes.main.saved": "Saved {count}", "notes.main.more": "More" }));
  writeFileSync(path.join(directory, "locales/zh.json"), GOOD["locales/zh.json"]!);
  output = outputOf();
  const partial = path.join(directory, "out-3.json");
  assert.equal(await runPluginCli(["pack", directory, partial], output), 1);
  const missing = JSON.parse(output.lines[0]!);
  assert.equal(missing.code, "plugin.package_invalid");
  assert.deepEqual(missing.details.locale_problems.map(({ code, key, locale }: LocaleIssue) => [code, key, locale]),
    [["ui.locale_missing_key", "notes.main.more", "zh"]]);
  assert.throws(() => lstatSync(partial), { code: "ENOENT" });
  // Validation only reads data.
  assert.equal((await validatePluginManifestFile(file)).plugin_uuid, PLUGIN_ID);
}));

test("FSS-53 a development project's languages read from its directory, a language not used is not read even when it is broken", withProject(async (directory) => {
  writeProject(directory, manifestOf(), { ...GOOD, "locales/zh.json": "{ not read" });
  const locales = await loadDevelopmentLocalePacks(directory, manifestOf());
  assert.equal(locales!.pack("en")!.messages["notes.main.saved"], "Saved {count}");
  assert.deepEqual(locales!.problems(), []);
  assert.equal(await loadDevelopmentLocalePacks(directory, declarationManifest({ plugin_uuid: PLUGIN_ID }) as unknown as PluginManifest), null);
}));

test("FSS-53 a development project's language file that is a symbolic link out of the project is refused, and one that is not there says so", withProject(async (directory) => {
  const outside = path.join(directory, "outside");
  const project = path.join(directory, "project");
  mkdirSync(outside);
  mkdirSync(project);
  writeProject(project, manifestOf());
  writeFileSync(path.join(outside, "zh.json"), GOOD["locales/zh.json"]!);
  rmSync(path.join(project, "locales/zh.json"));
  assert.deepEqual(pluginLocaleFilePaths(manifestOf()).filter(file => !existsSync(path.join(project, file))), ["locales/zh.json"]);
  await assert.rejects(loadDevelopmentLocalePacks(project, manifestOf()), { code: "plugin.package_invalid", text_key: "common.error.invalid", message: /locale file.*missing/i });
  symlinkSync(path.join(outside, "zh.json"), path.join(project, "locales/zh.json"));
  await assert.rejects(loadDevelopmentLocalePacks(project, manifestOf()), { code: "plugin.package_invalid", text_key: "common.error.invalid", message: /locale file.*escapes.*project/i });
  await assert.rejects(validatePluginLocaleFiles(path.join(project, "manifest.json"), manifestOf()), { code: "plugin.package_invalid" });
  // A link inside the project is the author's own layout.
  rmSync(path.join(project, "locales/zh.json"));
  writeFileSync(path.join(project, "zh-source.json"), GOOD["locales/zh.json"]!);
  symlinkSync(path.join(project, "zh-source.json"), path.join(project, "locales/zh.json"));
  assert.ok((await loadDevelopmentLocalePacks(project, manifestOf()))!.pack("zh"));
}));

function bilingualPackage(files: PackageFiles, manifest: PluginManifest): void {
  manifest.ui = { ...manifest.ui, locales: LOCALES };
  Object.assign(files, GOOD);
}

const unsigned = (payload: ReturnType<typeof payloadOf>) => ({ payload });

test("FSS-53 FSS-70 a code package carries the declared words and the Host refuses mismatched, missing or out-of-package words", () => {
  const publisher = packageAuthor();
  const { files, manifest } = packageFiles(publisher.label, bilingualPackage, { pluginId: PLUGIN_ID });
  files["locales/en.json"] = packText("en", { "notes.main.saved": "Saved {count}", "notes.main.title": "Notes" });
  files["locales/zh.json"] = packText("zh", { "notes.main.saved": "已保存 {count}", "notes.main.title": "笔记" });
  function rejectsLocale(declared: PluginManifest, input: PackageFiles, code: string, field: string) {
    const issues = inspectPluginLocales(declared, path => input[path] ?? null);
    assert.ok(issues.some(issue => issue.blocking && issue.code === code && (issue.key === field || issue.file === field)), JSON.stringify(issues));
    assert.throws(() => readKeptPackage(payloadOf(declared, input)), { code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: /locale files/i });
  }
  rejectsLocale({ ...manifest, name_text: { key: "notes.main.saved" } }, files, "ui.locale_directory_word", "notes.main.saved");
  const named: PluginManifest = { ...manifest, name_text: { key: "notes.main.title" } };
  const bundle = unsigned(payloadOf(named, files));
  const read = readKeptPackage(parsePluginPackage(bundle).payload);
  assert.deepEqual(read.manifest.name_text, { key: "notes.main.title" });
  assert.equal(read.localePacks?.pack("en")?.messages["notes.main.saved"], "Saved {count}");
  assert.equal(read.localePacks?.pack("zh")?.messages["notes.main.saved"], "已保存 {count}");
  const tampered = structuredClone(bundle);
  tampered.payload.files.find(item => item.path === "locales/zh.json")!.content_base64 = Buffer.from("changed").toString("base64");
  assert.throws(() => readKeptPackage(tampered.payload).localePacks?.pack("zh"), { code: "plugin.declaration_invalid" }, "the changed language file must still be valid");
  rejectsLocale(named, { ...files, "locales/zh.json": undefined }, "ui.locale_file_missing", "locales/zh.json");
  rejectsLocale(named, { ...files, "locales/zh.json": packText("zh", { "notes.main.saved": "x" }, { owner: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" }) }, "ui.locale_owner", "locales/zh.json");
  rejectsLocale(named, { ...files, "locales/en.json": packText("en", { "notes.main.saved": "<b>" }) }, "ui.locale_markup", "locales/en.json");
  assert.throws(() => readKeptPackage(payloadOf(named, { ...files, "../zh.json": "{}" })), {
    code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: /"\.\.\/zh\.json"/u,
    details: { problems: [{ path: "../zh.json", reason: "插件包的格式里没有这个文件" }] },
  });
  // The Manifest the package is read by is the one its manifest.json says, word for word: an altered one is refused.
  const altered: PluginManifest = { ...named, ui: { ...named.ui, locales: { ...LOCALES, default: "zh" } } };
  assert.throws(() => readKeptPackage({ ...payloadOf(named, files), manifest: altered }), { code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: /manifest\.json.*does not match/u });
});

test("FSS-53 FSS-60 a real bundle installation serves its words to its own authorized page", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Signed bilingual package");
  const prefix = `/projects/${project.project_id}`;
  const bundle = codeBundle(packageAuthor(), (files, manifest) => {
    bilingualPackage(files, manifest);
  }, { pluginId: PLUGIN_ID });
  const client = f.host.actionClient(project.reference);
  const caller = { ...person(PLUGIN_INSTALL_PERMISSIONS, project.project_id), user_action: { source: "management" as const, conversation_ref: "locale:install", message_ref: "locale:confirm" } };
  const preview = await client.invoke(caller, pluginInstallActions.preview, { bundle }) as { preview_id: string };
  await client.invoke(caller, pluginInstallActions.confirm, { preview_id: preview.preview_id, consent: true });
  const shell = await fetch(f.origin + prefix + "/");
  const cookie = shell.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await shell.text())?.[1];
  assert.ok(cookie && proof);
  const headers = { cookie, "x-molis-work-page-session": proof };
  const mount = await f.request(prefix + "/api/host/plugin-pages", { authorized: false, headers, method: "POST", body: { plugin_id: PLUGIN_ID } });
  assert.equal(mount.status, 200, await mount.clone().text());
  const { page_id } = await mount.json() as { page_id: string };
  for (const [locale, text] of [["en", "Saved {count}"], ["zh", "已保存 {count}"]]) {
    const pack = await f.request(prefix + "/api/ui/locales?" + new URLSearchParams({ locale: locale!, page: page_id }), { authorized: false, headers });
    assert.equal(pack.status, 200, await pack.clone().text());
    const response = await pack.json();
    assert.equal(response.owners[0].owner, PLUGIN_ID);
    assert.equal(response.owners[0].packs.find((item: { locale: string }) => item.locale === locale).messages["notes.main.saved"], text);
  }
});

test("FSS-53 built-in registrations use the same declared language files as a plugin project", () => {
  // The platform's framed surfaces (the studio, 47-1 C; Shelf, 44B) declare their files the same way, each in its own package.
  const SURFACE_PACKAGES: Record<string, string> = { "plugin-builder": "horizontal/plugin-studio", shelf: "modules/shelf" };
  const entries = [...PAGE_REGISTRATIONS.map(entry => ({ entry, directory: path.join("plugins/native", entry.manifest.ui.locales!.text_prefix!) })),
    ...HOST_FRAMED_SURFACES.map(entry => ({ entry, directory: SURFACE_PACKAGES[entry.manifest.ui.locales!.text_prefix!]! }))];
  assert.ok(entries.length > 1);
  assert.deepEqual(HOST_FRAMED_SURFACES.map(entry => entry.manifest.ui.locales!.text_prefix!).sort(), Object.keys(SURFACE_PACKAGES).sort(), "a new platform surface names its package here");
  for (const { entry, directory } of entries) {
    assert.ok(entry.manifest.ui.locales, entry.manifest.plugin_uuid);
    const available = new Set(entry.manifest.ui.locales.available);
    assert.ok(available.has("zh") && available.has("en"), entry.manifest.plugin_uuid);
    for (const tag of available) assert.ok(["zh", "en", "ja"].includes(tag), `${entry.manifest.plugin_uuid}: ${tag}`);
    assert.deepEqual(inspectPluginLocales(entry.manifest, file => readFileSync(path.join(directory, file), "utf8")), [], entry.manifest.plugin_uuid);
  }
});

test("FSS-53 a package with no ui.locales is what it always was: no language file is asked for", withProject(async (directory) => {
  const manifest = declarationManifest({ plugin_uuid: PLUGIN_ID }) as unknown as PluginManifest;
  writeProject(directory, manifest, {});
  const bundle = await packPluginProject(directory, path.join(directory, "out.json"));
  assert.deepEqual(bundle.payload.files.map((one) => one.path).sort(), ["index.mjs", "manifest.json"]);
  assert.equal(readFileSync(path.join(directory, "out.json"), "utf8").includes("locales/"), false);
}));

test("plugin validate and assertPluginLocales enforce default-locale single-line limits for permission, read-group and action *_text", withProject(async (directory) => {
  const query = {
    capability_id: "notes.items.list",
    operation: "query" as const,
    action: {
      title: "列出笔记",
      title_text: { key: "notes.action.list.title" },
      description: "读取项目笔记",
      description_text: { key: "notes.action.list.description" },
      kind: "query" as const, effect: "read" as const,
      scope: "project" as const,
      permissions: ["notes:read"],
      subject_kinds: [],
      audiences: ["user", "agent"] as const,
      input_schema: { type: "object" },
    },
  };
  const manifest = parsePluginManifest(manifestOf({
    permissions: [{ permission: "notes:read", reason: "读取笔记", reason_text: { key: "notes.perm.read" } }],
    actions: [query],
    read_groups: [{
      group_id: "notes",
      title: "笔记",
      title_text: { key: "notes.rg.title" },
      description: "项目里的笔记",
      description_text: { key: "notes.rg.desc" },
      actions: ["notes.items.list"],
    }],
  }));
  const fullEn = {
    "notes.main.saved": "Saved {count}",
    "notes.perm.read": "Read notes in this project",
    "notes.rg.title": "Notes",
    "notes.rg.desc": "Notes in this project",
    "notes.action.list.title": "List notes",
    "notes.action.list.description": "Read notes stored in this project",
  };
  // Missing default-locale keys block CLI packing.
  writeProject(directory, manifest, GOOD);
  let out = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out-missing.json")], out), 1);
  const refused = JSON.parse(out.lines[0]!);
  assert.equal(refused.code, "plugin.package_invalid");
  assert.equal(refused.text_key, "workbench.plugin-cli.error.translations");
  assert.ok(refused.details.locale_problems.some((issue: LocaleIssue) => issue.code === "ui.locale_directory_word" && issue.key === "notes.perm.read"));

  // A word used only through a Manifest declaration must also be translated.
  writeProject(directory, manifest, { ...GOOD, "locales/en.json": packText("en", fullEn) });
  out = outputOf();
  assert.equal(await runPluginCli(["pack", directory, path.join(directory, "out-partial.json")], out), 1);
  const problems: LocaleIssue[] = JSON.parse(out.lines[0]!).details.locale_problems;
  assert.deepEqual(problems.filter(item => item.code === "ui.locale_missing_key").map(item => item.key),
    Object.keys(fullEn).filter(key => key !== "notes.main.saved"));

  // Args, plurals and multiline strings in any locale block validation.
  for (const [badKey, badVal] of [
    ["notes.perm.read", "Read {count} notes"],
    ["notes.rg.title", "Two\nlines"],
    ["notes.rg.desc", { plural_arg: "count", forms: { one: "One", other: "{count} notes" } }],
  ] as const) {
    assert.throws(() => validateAuthorLocales(manifest, reader({
      ...GOOD,
      "locales/en.json": packText("en", { ...fullEn, [badKey]: badVal }),
    })), { code: "plugin.package_invalid" }, `${badKey}: ${JSON.stringify(badVal)}`);
  }
}));

test("readKeptPackage validates each declared permission's reason_text against the default locale pack", () => {
  const publisher = packageAuthor();
  const { files, manifest } = packageFiles(publisher.label, (pkgFiles, pkgManifest) => {
    pkgFiles["locales/en.json"] = packText("en", { "notes.main.saved": "Saved {count}", "notes.perm.storage": "Save notes", "notes.perm.network": "Reach api.example.com" });
    pkgFiles["locales/zh.json"] = packText("zh", { "notes.main.saved": "已保存 {count}", "notes.perm.storage": "保存笔记", "notes.perm.network": "访问 api.example.com" });
    return {
      ...pkgManifest,
      permissions: [
        ...pkgManifest.permissions.map(row => row.permission === "storage:private" ? { ...row, reason_text: { key: "notes.perm.storage" } } : row),
        { permission: "network:api.example.com", reason: "Reach api.example.com", reason_text: { key: "notes.perm.network" } },
      ],
      ui: { ...pkgManifest.ui, locales: LOCALES },
    };
  }, { pluginId: PLUGIN_ID });
  const bundle = unsigned(payloadOf(manifest, files));
  const loaded = readKeptPackage(parsePluginPackage(bundle).payload);
  assert.deepEqual(loaded.manifest.permissions[0]?.reason_text, { key: "notes.perm.storage" });
  // Dropping a declared permission's key from the default locale is refused.
  const missingDeclared = { ...files, "locales/en.json": packText("en", { "notes.main.saved": "Saved {count}", "notes.perm.storage": "Save notes" }) };
  assert.ok(inspectPluginLocales(loaded.manifest, reader(missingDeclared)).some(issue => issue.blocking && issue.key === "notes.perm.network"));
  assert.throws(() => readKeptPackage(payloadOf(loaded.manifest, missingDeclared)), { code: "plugin.declaration_invalid", text_key: "common.error.invalid", message: /locale files/i });
});

test("FSS-53 ja parseLocalePack and inspectLocaleSet validate trilingual packs, plural forms, placeholders and markup", () => {
  const trilingualManifest = manifestOf({}, { default: "zh", available: ["zh", "en", "ja"], text_prefix: "notes" });
  const zhRaw = packText("zh", {
    "notes.main.saved": { plural_arg: "count", forms: { other: "已保存 {count} 条" } },
    "notes.main.title": "笔记",
  });
  const enRaw = packText("en", {
    "notes.main.saved": { plural_arg: "count", forms: { one: "Saved {count} note", other: "Saved {count} notes" } },
    "notes.main.title": "Notes",
  });
  const jaRaw = packText("ja", {
    "notes.main.saved": { plural_arg: "count", forms: { other: "{count} 件保存しました" } },
    "notes.main.title": "ノート",
  });

  const zhPack = parseLocalePack(zhRaw, { file: "locales/zh.json", owner: WORDS });
  const enPack = parseLocalePack(enRaw, { file: "locales/en.json", owner: WORDS });
  const jaPack = parseLocalePack(jaRaw, { file: "locales/ja.json", owner: WORDS });
  assert.equal(zhPack.ok, true);
  assert.equal(enPack.ok, true);
  assert.equal(jaPack.ok, true);
  if (zhPack.ok && enPack.ok && jaPack.ok) {
    assert.deepEqual(inspectLocaleSet([zhPack.value, enPack.value, jaPack.value], { default: "zh" }), []);
  }
  assert.deepEqual(inspectPluginLocales(trilingualManifest, reader({
    "locales/zh.json": zhRaw,
    "locales/en.json": enRaw,
    "locales/ja.json": jaRaw,
  })), []);

  // Raw markup in ja is refused by parseLocalePack.
  const jaMarkup = parseLocalePack(packText("ja", { "notes.main.title": "ノート <raw>" }), { file: "locales/ja.json", owner: WORDS });
  assert.equal(jaMarkup.ok, false);
  if (!jaMarkup.ok) {
    assert.equal(jaMarkup.problems[0]?.code, "ui.locale_markup");
  }

  // Placeholder mismatch in ja blocks inspectLocaleSet; missing key reports ui.locale_missing_key for ja.
  const jaBadArgs = parseLocalePack(packText("ja", {
    "notes.main.saved": { plural_arg: "total", forms: { other: "{total} 件保存しました" } },
    "notes.main.title": "ノート",
  }), { file: "locales/ja.json", owner: WORDS });
  assert.equal(jaBadArgs.ok, true);
  if (zhPack.ok && enPack.ok && jaBadArgs.ok) {
    const problems = inspectLocaleSet([zhPack.value, enPack.value, jaBadArgs.value], { default: "zh" });
    assert.ok(problems.some(issue => issue.locale === "ja" && issue.code === "ui.locale_args" && issue.blocking));
  }
  const jaMissingKey = parseLocalePack(packText("ja", {
    "notes.main.saved": { plural_arg: "count", forms: { other: "{count} 件保存しました" } },
  }), { file: "locales/ja.json", owner: WORDS });
  assert.equal(jaMissingKey.ok, true);
  if (zhPack.ok && enPack.ok && jaMissingKey.ok) {
    const problems = inspectLocaleSet([zhPack.value, enPack.value, jaMissingKey.value], { default: "zh" });
    assert.ok(problems.some(issue => issue.locale === "ja" && issue.code === "ui.locale_missing_key" && issue.key === "notes.main.title"));
  }
});

test("FSS-53 translations.mjs enforces 0 missing keys and arg parity across all declared languages and nested workbench sub-packs", () => {
  // A language file names only its owner; the prefix its keys start with is its Manifest's (a platform owner's is its own name).
  const pack = (owner: string, locale: string, messages: Record<string, string>) =>
    JSON.stringify({ owner, locale, messages });
  const registry = "packages/design-system/resources/registry.json";
  const baseFiles: Record<string, string> = {
    [registry]: JSON.stringify({ resources: [{ kind: "locale", owner: "workbench", package: "@molis/wb", path: "resources/locales" }] }),
    "apps/workbench/package.json": JSON.stringify({ name: "@molis/wb" }),
    "apps/workbench/resources/languages.json": JSON.stringify({
      format_version: 1,
      default: "zh",
      languages: [
        { tag: "zh", html_lang: "zh-CN", intl: "zh-CN", direction: "ltr", name: "简体中文" },
        { tag: "en", html_lang: "en", intl: "en-US", direction: "ltr", name: "English" },
        { tag: "ja", html_lang: "ja", intl: "ja-JP", direction: "ltr", name: "日本語" },
      ],
    }),
    "apps/workbench/resources/locales/zh.json": pack("workbench", "zh", { "workbench.shell.ok": "好" }),
    "apps/workbench/resources/locales/en.json": pack("workbench", "en", { "workbench.shell.ok": "OK" }),
    "apps/workbench/resources/locales/ja.json": pack("workbench", "ja", { "workbench.shell.ok": "OK" }),
    "apps/workbench/resources/locales/catalog/zh.json": pack("workbench", "zh", { "workbench.catalog-board.title": "标题 {n}" }),
    "apps/workbench/resources/locales/catalog/en.json": pack("workbench", "en", { "workbench.catalog-board.title": "Title {n}" }),
    "apps/workbench/resources/locales/catalog/ja.json": pack("workbench", "ja", { "workbench.catalog-board.title": "タイトル {n}" }),
    "plugins/native/tri/src/manifest.ts": 'export const manifest = { plugin_uuid: "97d453dc-ec76-4b37-b48b-16c638666355", ui: { contributions: [], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "tri" } } };',
    "plugins/native/tri/locales/zh.json": pack("97d453dc-ec76-4b37-b48b-16c638666355", "zh", { "tri.main.hello": "你好 {name}", "tri.main.done": "完成" }),
    "plugins/native/tri/locales/en.json": pack("97d453dc-ec76-4b37-b48b-16c638666355", "en", { "tri.main.hello": "Hello {name}", "tri.main.done": "Done" }),
    "plugins/native/tri/locales/ja.json": pack("97d453dc-ec76-4b37-b48b-16c638666355", "ja", { "tri.main.hello": "こんにちは {name}", "tri.main.done": "完了" }),
    "plugins/native/bi/src/manifest.ts": 'export const manifest = { plugin_uuid: "8fc3f349-9acb-4608-88b2-f4d152ba8cad", ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "bi" } } };',
    "plugins/native/bi/locales/zh.json": pack("8fc3f349-9acb-4608-88b2-f4d152ba8cad", "zh", { "bi.main.ok": "好" }),
    "plugins/native/bi/locales/en.json": pack("8fc3f349-9acb-4608-88b2-f4d152ba8cad", "en", { "bi.main.ok": "OK" }),
  };
  const scan = (files: Record<string, string>) => scanTree({ files: Object.keys(files), read: file => files[file] ?? null });

  // Clean trilingual + bilingual (shelf-like) + nested catalog sub-pack pass with 0 problems.
  assert.deepEqual(scan(baseFiles).problems, []);

  // Missing key in plugin ja.json fails.
  const missingJaKey = scan({
    ...baseFiles,
    "plugins/native/tri/locales/ja.json": pack("97d453dc-ec76-4b37-b48b-16c638666355", "ja", { "tri.main.hello": "こんにちは {name}" }),
  });
  assert.ok(missingJaKey.problems.some(item => item.includes("plugins/native/tri/locales/ja.json") && item.includes("ui.locale_missing_key tri.main.done")));

  // Arg mismatch in plugin ja.json fails.
  const badJaArgs = scan({
    ...baseFiles,
    "plugins/native/tri/locales/ja.json": pack("97d453dc-ec76-4b37-b48b-16c638666355", "ja", { "tri.main.hello": "こんにちは {user}", "tri.main.done": "完了" }),
  });
  assert.ok(badJaArgs.problems.some(item => item.includes("plugins/native/tri/locales/ja.json") && item.includes("ui.locale_args tri.main.hello")));

  // Missing ja.json in nested catalog sub-pack fails.
  const withoutCatalogJa = { ...baseFiles };
  delete withoutCatalogJa["apps/workbench/resources/locales/catalog/ja.json"];
  assert.ok(scan(withoutCatalogJa).problems.some(item => item.includes("apps/workbench/resources/locales/catalog/ja.json: declared file missing")));

  // Duplicate key between main workbench pack and nested catalog sub-pack fails.
  const dupCatalogKey = scan({
    ...baseFiles,
    "apps/workbench/resources/locales/catalog/zh.json": pack("workbench", "zh", { "workbench.shell.ok": "重复" }),
    "apps/workbench/resources/locales/catalog/en.json": pack("workbench", "en", { "workbench.shell.ok": "Dup" }),
    "apps/workbench/resources/locales/catalog/ja.json": pack("workbench", "ja", { "workbench.shell.ok": "重複" }),
  });
  assert.ok(dupCatalogKey.problems.some(item => item.includes("duplicate owner of workbench.shell.ok")));

  // Undeclared nested sub-pack file fails.
  const rogueNested = scan({
    ...baseFiles,
    "apps/workbench/resources/locales/rogue/zh.json": pack("workbench", "zh", { "workbench.rogue.x": "好" }),
  });
  assert.ok(rogueNested.problems.some(item => item.includes("apps/workbench/resources/locales/rogue/zh.json: no locale declaration reaches this file")));
});

test("audit-ui-copy.mjs enforces tightened zh rules, cross-language en/ja leak checks, and source multi-locale hygiene", async t => {
  type AuditFinding = { file: string; key: string; rule: string; label: string; text: string };
  const auditModule = (await import(new URL("../scripts/audit-ui-copy.mjs", import.meta.url).href)) as {
    auditRepositoryCopy: (root: string, options?: { includeCatalog?: boolean }) => AuditFinding[];
    auditLocaleText: (input: { file: string; locale: string; key: string; text: string; categoryFilter?: string | null }) => AuditFinding[];
    auditSourceText: (file: string, source: string, options?: { category?: string | null }) => AuditFinding[];
  };
  const localeRules = (file: string, locale: string, key: string, text: string) =>
    auditModule.auditLocaleText({ file, locale, key, text }).map((item) => item.rule);

  // D-1: both deployed Workbench packs are scanned, even if a product label refers to a specimen,
  // while intentional mixed-script typography specimens in locales/catalog/* are exempt unless --include-catalog is set,
  // and flat (unwrapped) locale JSON files are explicitly flagged as locale.unwrapped-pack.
  const root = mkdtempSync(path.join(tmpdir(), "molis-copy-packs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const locales = path.join(root, "apps/workbench/resources/locales");
  mkdirSync(path.join(locales, "catalog"), { recursive: true });
  mkdirSync(path.join(root, "modules/demo/public/locales"), { recursive: true });
  const sharedKey = "workbench.appearance-picker.in-the-specimen", boardKey = "workbench.catalog-board.example";
  const mixedKey = "workbench.catalog.assistant-mixed.reply";
  writeFileSync(path.join(locales, "zh.json"), packText("zh", { [sharedKey]: "数据已落盘" }));
  writeFileSync(path.join(locales, "catalog/zh.json"), packText("zh", { [boardKey]: "数据已落盘" }));
  writeFileSync(path.join(locales, "catalog/en.json"), packText("en", { [mixedKey]: "Mixed 中文 typography specimen", "workbench.catalog-board.en-leak": "Save 笔记" }));
  writeFileSync(path.join(root, "modules/demo/public/locales/en.json"), JSON.stringify({ title: "Flat island" }));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  execFileSync("git", ["add", "apps", "modules"], { cwd: root });
  const defaultFindings = auditModule.auditRepositoryCopy(root);
  assert.deepEqual(defaultFindings.filter(finding => finding.rule === "zh.arch-jargon")
    .map(finding => finding.key).sort(), [sharedKey, boardKey]);
  assert.deepEqual(defaultFindings.filter(finding => finding.rule === "en.cjk-leak")
    .map(finding => finding.key), ["workbench.catalog-board.en-leak"]);
  assert.deepEqual(defaultFindings.filter(finding => finding.rule === "locale.unwrapped-pack")
    .map(finding => finding.file), ["modules/demo/public/locales/en.json"]);
  assert.ok(auditModule.auditRepositoryCopy(root, { includeCatalog: true }).some(
    finding => finding.rule === "en.cjk-leak" && finding.key === mixedKey,
  ));

  // Tightened Chinese rules.
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.a", "数据已写入并落盘").includes("zh.arch-jargon"));
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.b", "刷新游标位置").includes("zh.arch-jargon"));
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.c", "通过门禁 G1 后继续").includes("zh.arch-jargon"));
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.d", "检查父子 Contract").includes("zh.arch-jargon"));
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.e", "查看 Runtime payload").includes("zh.arch-jargon"));
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.f", "打开能力板").includes("zh.retired-term"));
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.g", "由提供方决定").includes("zh.beginner-jargon"));
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.h", "选择一个 Character").includes("zh.retired-term"));
  assert.deepEqual(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.mcp-access.provider", "提供方"), []);
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.discussion.demo-thread", "新建 Thread").includes("zh.im-thread-term"));
  assert.ok(localeRules("apps/workbench/resources/locales/zh.json", "zh", "workbench.demo.i", "未能完成操作，已被拒绝，不予予以处理").includes("zh.bureaucratic-tone"));

  // English CJK leak rule + narrow allowlist.
  assert.ok(localeRules("apps/workbench/resources/locales/en.json", "en", "workbench.demo.leak", "Save 笔记").includes("en.cjk-leak"));
  assert.deepEqual(localeRules("modules/shelf/locales/en.json", "en", "shelf.recipe.translate.choice.ja", "日本語"), []);
  assert.deepEqual(localeRules("apps/workbench/resources/locales/en.json", "en", "workbench.catalog-appearance.on-4-november-2026-1-284-notes", "Longer passages read more easily, and 中\u2060文 mixed with English should sit on one baseline."), []);

  // Japanese Simplified-Chinese leak, markup, and quote rules.
  assert.ok(localeRules("apps/workbench/resources/locales/ja.json", "ja", "workbench.demo.sc1", "请重试").includes("ja.simplified-chinese-leak"));
  assert.ok(localeRules("apps/workbench/resources/locales/ja.json", "ja", "workbench.demo.sc2", "这里没找到对应的结果吗").includes("ja.simplified-chinese-leak"));
  assert.ok(localeRules("apps/workbench/resources/locales/ja.json", "ja", "workbench.demo.sc3", "您的保存记录").includes("ja.simplified-chinese-leak"));
  assert.ok(localeRules("apps/workbench/resources/locales/ja.json", "ja", "workbench.demo.markup", "保存 <b>終了").includes("ja.raw-markup"));
  assert.ok(localeRules("apps/workbench/resources/locales/ja.json", "ja", "workbench.demo.quotes", "“保存”しました").includes("ja.bent-quotes"));
  assert.deepEqual(localeRules("apps/workbench/resources/locales/ja.json", "ja", "workbench.demo.good", "具体的な目的を自動的に日没前に確認します。「保存」完了です。"), []);

  // Production source multi-locale hygiene rules.
  const srcRules = (file: string, code: string) => auditModule.auditSourceText(file, code).map((item) => item.rule);
  assert.deepEqual(srcRules("apps/desktop/adapters/tauri/src/tray.rs", "static ENGLISH: AtomicBool = AtomicBool::new(false);"), ["src.binary-locale-flag"]);
  assert.deepEqual(srcRules("apps/desktop/adapters/tauri/src/tray.rs", "// static ENGLISH: AtomicBool = AtomicBool::new(false);"), []);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'const x = locale === "en" ? "Save" : "保存";'), ["src.binary-locale-switch"]);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'const x = lang.startsWith("en") ? "Save" : "保存";'), ["src.binary-locale-switch"]);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'const useEn = (locale: string) => !locale.toLowerCase().startsWith("zh");'), ["src.binary-locale-switch"]);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'const x = !locale.toLowerCase().startsWith("zh") ? "Save" : "保存";'), ["src.binary-locale-switch"]);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'const en = document.documentElement.lang === "en";'), ["src.binary-locale-switch"]);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'const x = locale === "en" ? "Save" : locale === "ja" ? "保存" : "保存";'), []);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'new Intl.DateTimeFormat("zh-CN").format(now);'), ["src.hardcoded-intl-zh"]);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'new Intl.DateTimeFormat("en-US").format(now);'), ["src.hardcoded-intl-zh"]);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'new Intl.NumberFormat("ja-JP").format(count);'), ["src.hardcoded-intl-zh"]);
  assert.deepEqual(srcRules("packages/plugin-sdk/src/action-cards.ts", 'new Intl.DateTimeFormat("en-CA").format(now);'), []);
  assert.deepEqual(srcRules("modules/shelf/src/extract.ts", 'const langs = ["zh-Hans", "en-US"];'), []);
  assert.deepEqual(srcRules("apps/workbench/src/page.ts", 'const doc = `<!doctype html><html lang="zh-CN"><body></body></html>`;'), ["src.hardcoded-html-lang-zh"]);
  assert.deepEqual(srcRules("apps/workbench/src/page.ts", 'const doc = `<!doctype html><html lang="en-US"><body></body></html>`;'), ["src.hardcoded-html-lang-zh"]);
  assert.deepEqual(srcRules("apps/workbench/src/page.ts", '// <html lang="zh-CN">\nconst doc = `<html lang="${htmlLang()}">`;'), []);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'const label = count.toLocaleString("en-US");'), ["src.bare-to-locale-string"]);
  assert.deepEqual(srcRules("apps/workbench/src/sample.ts", 'const label = count.toLocaleString(activeLocale);'), []);
  assert.deepEqual(srcRules("apps/local-host/src/sample.ts", 'const label = count.toLocaleString();'), ["src.bare-to-locale-string"]);
  assert.deepEqual(srcRules("server/src/sample.ts", 'const label = count.toLocaleString("zh-CN");'), ["src.bare-to-locale-string"]);
});
