import { assertPageWords } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isProductSource, scanTree, workingTreeSnapshot } from "../scripts/gates/translations.mjs";

import { GIT_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-git";

const SRC = "plugins/native/git/src";
const BROWSER = join(SRC, "browser");
const browserFiles = () => readdirSync(BROWSER).map(file => join(BROWSER, file));

test("RAC-167 every word the Git page says has a stable key with both languages", () => {
  const scan = scanTree(workingTreeSnapshot(process.cwd()), isProductSource);
  const owns = (file: string) => file.startsWith(SRC + "/");
  const calls = scan.calls.filter(call => owns(call.file));
  assert.ok(calls.some(call => call.file.startsWith(BROWSER + "/")), "the actual scanner sees browser words");
  assert.ok(calls.some(call => call.file === join(SRC, "ui.ts")), "the actual scanner sees server-drawn words");
  assert.deepEqual(calls.filter(call => /\p{Script=Han}/u.test(call.key)), [], "no Chinese key: every word the page says is a stable key");
  // (The Host's sentences are said from a table by `say.ts` and `ui.ts`, which hand the translator what the table finds: those few calls are dynamic by design.)
  assert.deepEqual(scan.dynamicCalls.filter(call => call.file.startsWith(BROWSER + "/")), [], "all dynamic stable-key choices in the browser code are enumerated by the real scanner");
  // The words that are not chosen from the table are data: a refusal or a sentence the Host or an action wrote. They reach the
  // translator in one place, `S` of the page, so a new site that forwards something else cannot hide among them.
  const forwarding = browserFiles().flatMap(file => readFileSync(file, "utf8").split("\n").map((text, index) => ({ file, line: index + 1, text })))
    .filter(({ text }) => /\bL\((?!["'`])|\bsayHostSentence\(/u.test(text));
  assert.deepEqual(forwarding.map(({ file, text }) => `${file}: ${text.trim()}`), [], "raw Host words stay as written");
  const used = new Set<string>(calls.map(call => call.key));
  assertPageWords("git", used);
  assert.deepEqual(scan.files.filter(file => owns(file.file)).flatMap(file => file.retired), []);
});

test("RAC-168 the Git page's client is typed browser code bundled by esbuild, asks the Host only in request.ts and names no plugin route", () => {
  for (const file of browserFiles()) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /\bfetch\(/u, `${file} calls fetch directly`);
    assert.doesNotMatch(source, /:\s*any\b|as any\b|as unknown as|catch\s*(\([^)]*\))?\s*\{\s*\}/u, `${file} has an untyped escape or an empty catch`);
    assert.doesNotMatch(source, /window\.(confirm|alert|prompt)\(/u, `${file} opens a browser dialog`);
    assert.doesNotMatch(source, /\/api\/plugins\/|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/u, `${file} writes a plugin route or id: the Host gives the route (host.pluginRoute)`);
    if (!file.endsWith("/request.ts")) assert.doesNotMatch(source, /molisWorkRequest/u, `${file} asks the Host itself: request.ts owns the requests`);
    assert.doesNotMatch(source, /\.toLocaleString\(\)/u, `${file} shows a time in the browser's language, not the page's`);
  }
  assert.match(readFileSync(join(BROWSER, "page.ts"), "utf8"), /format\.date\(value, "datetime-with-seconds"\)/u, "the page formats its times with its own language and seconds");
  const pkg = JSON.parse(readFileSync("plugins/native/git/package.json", "utf8")) as { scripts: Record<string, string>; devDependencies?: Record<string, string> };
  assert.match(pkg.scripts.build, /tsc -p tsconfig\.browser\.json/, "the build type-checks the browser code");
  assert.match(pkg.scripts.build, /esbuild src\/browser\/factory\.ts --bundle/, "and bundles it");
  assert.match(pkg.scripts.typecheck, /tsc -p tsconfig\.browser\.json/, "and so does the type check");
  const root = JSON.parse(readFileSync("package.json", "utf8")) as { devDependencies: Record<string, string> };
  assert.equal(pkg.devDependencies?.esbuild, root.devDependencies.esbuild, "esbuild is the package's own dev dependency, at the root's version");
  assert.doesNotThrow(() => new Function(`return ${GIT_CLIENT_FACTORY_SCRIPT}`), "the bundle is a function expression");
  assert.match(GIT_CLIENT_FACTORY_SCRIPT, /^\(host, git\) => \{/u, "it takes the host and its embed port");
  for (const mark of ["/view-revision", "/prepare-index", "/pr-support", "offerCommitDraft", "data-git-conflict-resolve", "git.outcome.succeeded", "<<<<<<<"]) {
    assert.ok(GIT_CLIENT_FACTORY_SCRIPT.includes(mark), `the bundle carries ${mark}`);
  }
  assert.doesNotMatch(GIT_CLIENT_FACTORY_SCRIPT, /molis-commit-draft:/u, "handoff uses the public client, not a shared raw storage key");
  assert.doesNotMatch(GIT_CLIENT_FACTORY_SCRIPT, /git\.outcome\.succeeded.*"zh"|"en":/u, "the bundle carries no dictionary");
  // Hand it a root without Git's elements: it mounts nothing and hands back nothing.
  const factory = new Function(`return ${GIT_CLIENT_FACTORY_SCRIPT}`)() as (host: unknown, git?: unknown) => unknown;
  assert.equal(factory({ root: { querySelector: () => null }, translate: (key: string) => key, openResult() {}, closeResult() {}, route: (path: string) => path, pluginRoute: (path: string) => path, reviews: { show: async () => {} } }), null);
});
