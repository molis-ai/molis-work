import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BASELINE_REGISTRY, INTER_VARIABLE_ASSET_PATH, interVariableFontFilePath, NOTO_SANS_SC_500_ASSET_PATH, NOTO_SANS_SC_600_ASSET_PATH, NOTO_SANS_SC_ASSET_PATH, notoSansSc500FontFilePath, notoSansSc600FontFilePath, notoSansScFontFilePath } from "@molis-ai/molis-work-design-system";
import { inspectLocaleSet, parseUiLanguageCatalog } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantBoardSamples, parseAssistantFrame } from "@molis-ai/molis-work-app-workbench/board";
import { withPageText } from "./fixtures/page-text.js";
import { createLocalWebAssets } from "@molis-ai/molis-work-app-local-host/testing";
import { parseShippedLanguageFile } from "./fixtures/shipped-language-file.js";

// The one table of what ships with the product (specs/font-and-skin-system/a-section-contract.md §1.3, §3.6). What a row says of a file, and that nothing ships without a row.

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PACKAGE_DIRECTORIES: Readonly<Record<string, string>> = { "@molis-ai/molis-work-design-system": "packages/design-system", "@molis-ai/molis-work-app-workbench": "apps/workbench" };
const NOT_REGISTERED = new Set(["packages/design-system/fonts/README.md", "packages/design-system/resources/registry.json"]);
const directoryOf = (name: string) => PACKAGE_DIRECTORIES[name] ?? assert.fail(`登记表的包 ${name} 不认识，在 PACKAGE_DIRECTORIES 加上它`);
const RESOURCES = BASELINE_REGISTRY.resources;
const FOLIO_ASSET_IDS = ["font.folio-nunito-latin", ...[400, 500, 600, 700].flatMap(weight =>
  [`font.folio-rounded-${weight}-common`, `font.folio-rounded-${weight}-tail`])];

function filesBelow(directory: string): string[] {
  return readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesBelow(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]));
}

test("Assistant board samples follow the frame language unless a body preview is selected", () => {
  for (const lang of ["zh", "en", "ja"]) withPageText(lang, [], () => {
    const { messages } = JSON.parse(readFileSync(path.join(ROOT, "apps/workbench/resources/locales/catalog", lang + ".json"), "utf8"));
    const frame = parseAssistantFrame(new URLSearchParams({ lang }));
    assert.equal(frame.text, lang);
    const samples = assistantBoardSamples(0, frame.text);
    assert.equal(samples.views["board-plan"]!.work.title, messages["workbench.catalog.assistant.plan"]);
    assert.equal(samples.views["board-reply"]!.rounds[0]!.awaiting_input[0]!.prompt, messages["workbench.catalog.assistant.clarify"]);
    assert.deepEqual(samples.notifications.items.find(one => one.work_id === "board-plan")!.text, { literal: messages["workbench.catalog.assistant.notice-plan"] });
    assert.equal(assistantBoardSamples(0, "mixed").views["board-plan"]!.work.title, messages["workbench.catalog.assistant-mixed.plan"]);
  });
});

test("FSS-58 every row's file or directory is there", () => {
  assert.ok(RESOURCES.length >= 5);
  for (const row of RESOURCES) {
    const file = path.join(ROOT, directoryOf(row.package), row.path);
    assert.ok(existsSync(file), `${row.id}: ${row.path}`);
    assert.equal(statSync(file).isDirectory(), row.kind === "locale", `${row.id}: a locale row is a language directory, any other a file`);
  }
});

test("FSS-58 a third party's binary matches the digest in its row and has its licence", () => {
  const binaries = RESOURCES.filter((row) => row.kind === "font" || row.kind === "asset");
  assert.deepEqual(binaries.map((row) => row.id).sort(), ["font.inter-latin-variable", "font.noto-sans-sc-400", "font.noto-sans-sc-500-common", "font.noto-sans-sc-600-common", ...FOLIO_ASSET_IDS].sort());
  for (const row of binaries) {
    if (row.kind !== "font" && row.kind !== "asset") continue;
    const directory = directoryOf(row.package);
    assert.equal(createHash("sha256").update(readFileSync(path.join(ROOT, directory, row.path))).digest("hex"), row.sha256, `${row.path} was replaced: if on purpose, update its sha256`);
    assert.ok(row.license.spdx && row.license.source, row.id);
    if (row.license.notice_path !== undefined) assert.ok(existsSync(path.join(ROOT, directory, row.license.notice_path)), row.license.notice_path);
  }
});

test("FSS-58 nothing sits under resources/ or fonts/ without a row", () => {
  for (const directory of new Set(RESOURCES.map((row) => directoryOf(row.package)))) {
    const registered = RESOURCES.filter((row) => directoryOf(row.package) === directory).flatMap(row => [
      `${directory}/${row.path}`,
      ...(row.kind === "locale" && row.owner === "workbench" ? [`${directory}/${path.dirname(row.path)}/languages.json`] : []),
      ...((row.kind === "font" || row.kind === "asset") && row.license.notice_path ? [`${directory}/${row.license.notice_path}`] : []),
    ]);
    for (const file of ["resources", "fonts"].flatMap((name) => (existsSync(path.join(ROOT, directory, name)) ? filesBelow(`${directory}/${name}`) : []))) {
      if (NOT_REGISTERED.has(file)) continue;
      assert.ok(registered.some((entry) => file === entry || file.startsWith(`${entry}/`)), `${file} ships without a row in resources/registry.json`);
    }
  }
});

test("FSS-58 the package's files cover every row, so a release carries them", () => {
  for (const row of RESOURCES) {
    const { files } = JSON.parse(readFileSync(path.join(ROOT, directoryOf(row.package), "package.json"), "utf8")) as { files: string[] };
    assert.ok(files.includes(row.path.split("/")[0]!), `${row.package} 的 files 没有 ${row.path}`);
  }
});

const serve = (pathname: string): Promise<{ status: number; type: string; body: Buffer }> => new Promise((resolve, reject) => {
  const assets = createLocalWebAssets({ ptyClientFilePath: () => "/missing-pty-client.js", renderer: {
    renderMolisWorkWorkbenchClientScript: () => "", renderMolisWorkWorkbenchStylesheet: () => "", renderMolisWorkArrivalStylesheet: () => "", renderMolisWorkSettingsStylesheet: () => "" } });
  const server = createServer((request, response) => { if (!assets.serveWorkbenchAsset(request, response, pathname)) { response.statusCode = 404; response.end(); } });
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; }
    fetch(`http://127.0.0.1:${address.port}/`).then(async (response) => {
      const body = Buffer.from(await response.arrayBuffer());
      server.close(() => resolve({ status: response.status, type: response.headers.get("content-type") ?? "", body }));
    }).catch((error) => server.close(() => reject(error)));
  });
});

test("FSS-58 Local Host serves each row's route with the row's own file", async () => {
  const routed = RESOURCES.filter((row) => row.route !== undefined);
  const folioRoutes = FOLIO_ASSET_IDS.map(id => `/assets/${id.slice("font.".length)}.woff2`);
  assert.deepEqual(routed.map((row) => row.route!).sort(), [INTER_VARIABLE_ASSET_PATH, NOTO_SANS_SC_ASSET_PATH, NOTO_SANS_SC_500_ASSET_PATH, NOTO_SANS_SC_600_ASSET_PATH, ...folioRoutes].sort());
  for (const row of routed) {
    const served = await serve(row.route!);
    assert.equal(served.status, 200, row.route);
    assert.equal(served.type, "font/woff2", row.route);
    if (row.kind === "font" || row.kind === "asset") assert.equal(createHash("sha256").update(served.body).digest("hex"), row.sha256, `${row.route} serves ${row.path}`);
  }
});

test("FSS-58 the two font rows keep Local Host off the path the release does not have", () => {
  // The files on disk come from the rows' path as the routes come from their route (#1976 review ② item 5).
  const fileOf = (id: string) => path.join(ROOT, directoryOf(RESOURCES.find((row) => row.id === id)!.package), RESOURCES.find((row) => row.id === id)!.path);
  assert.equal(interVariableFontFilePath(), fileOf("font.inter-latin-variable"));
  assert.equal(notoSansScFontFilePath(), fileOf("font.noto-sans-sc-400"));
  assert.equal(notoSansSc500FontFilePath(), fileOf("font.noto-sans-sc-500-common"));
  assert.equal(notoSansSc600FontFilePath(), fileOf("font.noto-sans-sc-600-common"));
});

test("FSS-58 a language directory's files parse, are the row's owner's, and agree with each other", () => {
  const rows = RESOURCES.filter((row) => row.kind === "locale");
  assert.deepEqual(rows.map((row) => row.owner), ["workbench"]);
  const catalog = parseUiLanguageCatalog(readFileSync(path.join(ROOT, "apps/workbench/resources/languages.json"), "utf8"));
  assert.ok(catalog.ok);
  for (const row of rows) {
    const directory = path.join(ROOT, directoryOf(row.package), row.path);
    function readPacks(directory: string, files: readonly string[]) {
      const packs = files.map(name => {
        const file = path.join(directory, name);
        const parsed = parseShippedLanguageFile(file);
        assert.ok(parsed.ok, `${file}: ${JSON.stringify(parsed.ok ? null : parsed.problems)}`);
        assert.equal(parsed.value.owner, row.owner, `${file}: the owner is the row's`);
        assert.equal(`${parsed.value.locale}.json`, name, `${file}: the file is named for its language`);
        return parsed.value;
      });
      assert.ok(catalog.ok);
      assert.deepEqual(inspectLocaleSet(packs, { default: catalog.value.default, directory }), [], directory);
      return packs;
    }
    const files = readdirSync(directory).sort();
    if (row.owner === "workbench") {
      const locales = catalog.value.languages.map(language => language.tag).sort();
      const packs = readPacks(directory, files.filter(name => name !== "catalog"));
      assert.deepEqual(packs.map(pack => pack.locale), locales);
      const startupKeys = new Set(packs.flatMap(pack => Object.keys(pack.messages)));
      for (const pack of packs) {
        assert.ok(pack.messages["workbench.scene.pending-owner-unavailable"]);
        assert.ok(pack.messages["workbench.scene.pending-owner-replaced"]);
      }
      const catalogDir = path.join(directory, "catalog");
      const catalogPacks = readPacks(catalogDir, readdirSync(catalogDir).sort());
      assert.deepEqual(catalogPacks.map(pack => pack.locale), locales);
      const boardKey = /^workbench\.(?:catalog[.-]|collab-specimens\.|assistant-board-(?:frame|samples|specimens)\.)/u;
      for (const key of startupKeys) assert.ok(!boardKey.test(key), `${key}: absent from the startup pack`);
      for (const pack of catalogPacks) {
        for (const key of Object.keys(pack.messages)) {
          assert.ok(
            boardKey.test(key) && !startupKeys.has(key),
            `${key}: belongs only to catalog board`,
          );
        }
      }
    } else {
      const packs = readPacks(directory, files);
      assert.deepEqual(packs.map(pack => pack.locale), ["en", "ja", "zh"], "the shipped discussion packs include its default, English, and Japanese words");
    }
  }
});

test("FSS-34 the same Workbench build discovers and serves a language added only in its registered resources", () => {
  const source = path.join(ROOT, "apps/workbench"), scratch = mkdtempSync(path.join(tmpdir(), "workbench-language-catalog-"));
  try {
    for (const item of ["package.json", "dist", "resources"]) cpSync(path.join(source, item), path.join(scratch, item), { recursive: true });
    symlinkSync(path.join(source, "node_modules"), path.join(scratch, "node_modules"));
    const catalogPath = path.join(scratch, "resources/languages.json"), packPath = path.join(scratch, "resources/locales/en-GB.json");
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
    const pack = JSON.parse(readFileSync(path.join(scratch, "resources/locales/en.json"), "utf8"));
    const descriptor = { tag: "en-GB", html_lang: "en-GB", intl: "en-GB", direction: "ltr", name: "English (UK)" };
    const probe = (escapedWord = "") => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", String.raw`
      import assert from "node:assert/strict";
      import { readFileSync } from "node:fs";
      import { runInNewContext } from "node:vm";
      import { WEB_LOCALES, createWorkbenchLocale, workbenchLanguageResource, workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
      import { renderWorkbenchDocument } from "@molis-ai/molis-work-app-workbench/testing";
      const word = "workbench.language.retry", escapedWord = process.argv[1];
      // Only the best-saving fragments of the whole pack get a marker (there are 47), so this one is long enough to stay among them as the shared dictionary grows.
      const keyFragment = "repeatedkeyfragment1234567890abcdefghij";
      const fragmentWords = Object.fromEntries(["language", "settings-appearance", "client-render", "context-onboarding", "fixture-one", "fixture-two"].map((group, index) => [
        "workbench." + group + "." + keyFragment + "_" + keyFragment + "-" + keyFragment, "Fragment example " + index,
      ]));
      const repeatedWords = { [word]: escapedWord, "workbench.settings-appearance.try-again": escapedWord, ...fragmentWords };
      if (escapedWord) {
        // The registered reader has already validated the files. Exercise script escaping at the serialization boundary.
        const read = workbenchPlatformText.pack;
        workbenchPlatformText.pack = tag => {
          const pack = read(tag);
          return tag === "en-GB" && pack ? { ...pack, messages: { ...pack.messages, ...repeatedWords } } : pack;
        };
      }
      const catalog = JSON.parse(readFileSync("./resources/languages.json", "utf8"));
      const assetFor = tag => {
        const document = renderWorkbenchDocument({ lang: tag, title: "probe", body_html: "" });
        const href = document.match(/data-ui-language-resource[^>]*src="([^"]+)/)?.[1];
        assert.ok(href);
        const asset = workbenchLanguageResource(href);
        assert.equal(asset?.href, href);
        const pack = JSON.parse(readFileSync("./resources/locales/" + tag + ".json", "utf8"));
        if (escapedWord && tag === "en-GB") {
          Object.assign(pack.messages, repeatedWords);
          assert.ok(!asset.body.includes(escapedWord));
          const literal = JSON.stringify(escapedWord).replaceAll("<", "\\u003c");
          assert.equal(asset.body.split(literal).length - 1, 1, "both groups share one escaped string");
          assert.equal(asset.body.split(keyFragment).length - 1, 1, "the suffixes share a single copy of the repeated fragment");
        }
        const received = [];
        runInNewContext(asset.body, { molisWorkLanguageAsset: value => received.push(value) }, { filename: href });
        assert.equal(received.length, 1, tag);
        assert.equal(Object.getPrototypeOf(received[0].pack.messages), null, tag);
        assert.deepEqual(JSON.parse(JSON.stringify(received[0])), { catalog, pack }, tag);
        return asset;
      };
      const web = createWorkbenchLocale(() => "en-GB");
      const { href } = assetFor("en-GB");
      for (const tag of WEB_LOCALES) if (tag !== "en-GB") assetFor(tag);
      process.stdout.write(JSON.stringify({ languages: WEB_LOCALES, system: web.resolveWebLocaleChoice(undefined, "en-GB,en;q=0.8").tag,
        cookie: web.resolveWebLocaleChoice("molis_work_locale=en-GB", "zh").tag, rejected: web.resolveWebLocaleChoice("molis_work_locale=fr", "en").tag,
        href, served: workbenchLanguageResource(href)?.href === href, word: workbenchPlatformText.pack("en-GB")?.messages[word], html: web.htmlLang(),
        intl: web.dateTimeLocale() }));
    `, escapedWord], { cwd: scratch, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    // Check only startup. A later fixture read can also fail, and execFileSync echoes its entire script in a thrown error.
    const startupFailure = () => execFileSync(process.execPath, ["--input-type=module", "-e", `
      try { await import("@molis-ai/molis-work-app-workbench"); }
      catch (error) { process.stdout.write(error.message); }
    `], { cwd: scratch, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const text = "Try that again";
    writeFileSync(catalogPath, JSON.stringify({ ...catalog, languages: [...catalog.languages, descriptor] }));
    assert.match(startupFailure(), /en-GB\.json/, "a declared platform language with no pack stops startup");
    const registeredPack = { ...pack, locale: descriptor.tag, direction: descriptor.direction, messages: { ...pack.messages, "workbench.language.retry": text } };
    const escaped = "Try <again>";
    writeFileSync(packPath, JSON.stringify({ ...registeredPack, messages: { ...registeredPack.messages, "workbench.language.retry": escaped } }));
    assert.match(startupFailure(), /en-GB\.json.*workbench\.language\.retry/, "markup is still refused in a registered Workbench pack");
    writeFileSync(packPath, JSON.stringify(registeredPack));
    // Normal SSR and all three startup assets work before the component board is ever opened.
    const boardDirectory = path.join(scratch, "resources/locales/catalog");
    renameSync(boardDirectory, boardDirectory + ".held");
    const first = probe();
    renameSync(boardDirectory + ".held", boardDirectory);
    assert.deepEqual(first, { languages: ["zh", "en", "ja", "en-GB"], system: "en-GB", cookie: "en-GB", rejected: "en", href: first.href,
      served: true, word: text, html: "en-GB", intl: "en-GB" });
    assert.match(first.href, /^\/assets\/locale\/workbench\.en-GB\.[a-f0-9]{24}\.js$/u);
    assert.equal(probe(escaped).word, escaped);
    writeFileSync(catalogPath, JSON.stringify({ ...catalog, languages: [...catalog.languages, { ...descriptor, name: "British English" }] }));
    const renamed = probe();
    assert.notEqual(renamed.href, first.href, "a description-only change invalidates the exact asset");
    writeFileSync(packPath, JSON.stringify({ ...registeredPack, messages: { ...registeredPack.messages, "workbench.language.retry": "Retry the request" } }));
    const replaced = probe();
    assert.equal(replaced.word, "Retry the request");
    assert.notEqual(replaced.href, renamed.href, "the same binary serves edited words after reopening");
    const hostSource = path.join(ROOT, "apps/local-host"), host = path.join(scratch, "host");
    for (const item of ["package.json", "dist", "prompts", "node_modules"]) cpSync(path.join(hostSource, item), path.join(host, item), { recursive: true });
    const workbench = path.join(host, "node_modules/@molis-ai/molis-work-app-workbench");
    rmSync(workbench); symlinkSync(scratch, workbench);
    const authority = () => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { replyLanguage } from "./host/dist/product-home.js";
      process.stdout.write(JSON.stringify(replyLanguage("en-GB")));
    `], { cwd: scratch, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    assert.deepEqual(authority(), { locale: "en-GB", name: "British English" }, "a registered language is one to reply in, by its own name, with no text of its own to write");
    const messages = { ...registeredPack.messages }; delete messages["workbench.language.retry"];
    writeFileSync(packPath, JSON.stringify({ ...registeredPack, messages }));
    assert.match(startupFailure(), /en-GB\.json.*workbench\.language\.retry/, "an incomplete selected platform pack is refused");
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test("FSS-34 a platform language descriptor refuses malformed values while ignoring unknown fields and format_version", () => {
  const row = { tag: "en", html_lang: "en", intl: "en-US", direction: "ltr", name: "English" };
  const catalog = { format_version: 1, default: "en", languages: [row] };
  assert.ok(parseUiLanguageCatalog(JSON.stringify({ ...catalog, format_version: 2 })).ok);
  assert.ok(parseUiLanguageCatalog(JSON.stringify({ ...catalog, path: "unregistered" })).ok);
  assert.ok(parseUiLanguageCatalog(JSON.stringify(catalog).padEnd(70_000)).ok);
  for (const [source, code] of [
    [JSON.stringify({ ...catalog, default: "fr" }), "ui.language_default"],
    [JSON.stringify({ ...catalog, languages: [row, row] }), "ui.language_tag"],
    [JSON.stringify({ ...catalog, languages: [{ ...row, tag: "../en" }] }), "ui.language_tag"],
    [JSON.stringify({ ...catalog, languages: [{ ...row, intl: "zz-ZZ" }] }), "ui.language_intl"],
    [JSON.stringify({ ...catalog, languages: [{ ...row, direction: "auto" }] }), "ui.language_direction"],
    [JSON.stringify({ ...catalog, languages: [{ ...row, name: "<English>" }] }), "ui.language_name"],
  ]) {
    const parsed = parseUiLanguageCatalog(source);
    assert.ok(!parsed.ok && parsed.problems.some(problem => problem.code === code), code);
  }
});
