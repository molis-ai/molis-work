import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isTimeZone, redactSecrets, wallClockIn, zonedParts } from "@molis-ai/molis-work-plugin-sdk";
import * as diffView from "@molis-ai/molis-work-plugin-sdk/diff-view";
import * as highlight from "@molis-ai/molis-work-plugin-sdk/highlight";

// specs/coding-plugin/spec.md §K (PG-062, C7): code colouring, rich text and secret redaction live once, in the plugin SDK, so a
// third-party plugin gets what Coding, Feed, the workbench, the Host and the desktop shell use. These tests read the SDK as a plugin
// gets it: the built files its package.json declares.
const root = fileURLToPath(new URL("..", import.meta.url));
const sdkDirectory = join(root, "packages/plugin-sdk");
type Manifest = {
  exports: Record<string, { import: string }>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};
const manifest = JSON.parse(readFileSync(join(sdkDirectory, "package.json"), "utf8")) as Manifest;
const built = (subpath: string) => readFileSync(join(sdkDirectory, manifest.exports[subpath]!.import), "utf8");
const IMPORT = /^\s*import[\s{*"']|\bimport\s*\(|\brequire\s*\(|^\s*export\s[^;]*?\bfrom\s*["']/mu;

test("BSH-09 zoned calendar parts keep midnight, seconds and short offsets across DST", () => {
  assert.equal(isTimeZone("America/Los_Angeles"), true);
  assert.equal(isTimeZone("Not/AZone"), false);
  assert.equal(isTimeZone(""), false);
  const parts = zonedParts("America/Los_Angeles", { seconds: true, shortOffset: true });
  const before = parts(Date.parse("2026-11-01T07:00:05.123Z"));
  const after = parts(new Date("2026-11-02T08:00:05.123Z"));
  assert.deepEqual([before.day, before.hour, before.second, before.timeZoneName], ["01", "00", "05", "GMT-7"]);
  assert.deepEqual([after.day, after.hour, after.second, after.timeZoneName], ["02", "00", "05", "GMT-8"]);
  assert.deepEqual(wallClockIn(Date.parse("2026-11-02T08:00:05.123Z"), "America/Los_Angeles"), {
    day: "2026-11-02", time: "00:00", offset: "GMT-8", utc: Date.parse("2026-11-02T00:00:00Z"),
  });
});

test("W5-01-CODING-60: /highlight imports nothing and each function runs alone from its source, as a page script carries it", () => {
  assert.doesNotMatch(built("./highlight"), IMPORT);
  assert.doesNotMatch(built("./whole-units"), IMPORT);
  // What Coding's client.ts does: each function's source pasted into the page script, with the tokenizer passed in.
  const alone = <T>(fn: T): T => new Function(`return (${String(fn)});`)() as T;
  const tokens = alone(highlight.codeTokens), grow = alone(highlight.growCodeTokens), rows = alone(highlight.diffRowTokens), language = alone(highlight.codeLanguage);
  const samples: Array<[string, string]> = [
    ["ts", "// note\nexport function add(a: number, b = 2): number {\n  return a + b; /* open\n still */\n}\nconst s = `x${1}`;\n"],
    ["py", "def greet(name):\n    \"\"\"Say hi.\"\"\"\n    return f\"hi {name}\"  # done\n"],
    ["html", "<a href=\"https://example.com\" title='x'>link</a>\n<!-- c -->\n"],
    ["json", "{ \"a\": [1, 2.5, true, null], \"b\": \"s\" }\n"],
    ["diff", "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n same\n"],
  ];
  for (const [lang, text] of samples) {
    assert.deepEqual(tokens(text, lang), highlight.codeTokens(text, lang), lang);
    const first = grow(null, text.slice(0, text.length >> 1), lang, tokens);
    assert.deepEqual(grow(first, text, lang, tokens), highlight.growCodeTokens(highlight.growCodeTokens(null, text.slice(0, text.length >> 1), lang, highlight.codeTokens), text, lang, highlight.codeTokens), lang);
  }
  const diff = [{ text: "/* begins", kind: "delete" }, { text: "still comment */ code()", kind: "delete" }, { text: "plain()", kind: "insert" }];
  assert.deepEqual(rows(diff, "ts", tokens), highlight.diffRowTokens(diff, "ts", highlight.codeTokens));
  for (const hint of ["src/app.tsx", "language-python", "Dockerfile", "notes.md"]) assert.equal(language(hint), highlight.codeLanguage(hint), hint);
});

/** What `/rich-text` loads besides the SDK (B27SRC: Micromark with GFM replaced Marked, so a fenced block keeps its code as written). */
const PEERS = ["micromark", "micromark-extension-gfm", "sanitize-html"];

test("W5-01-CODING-61 B27SRC-03: only /rich-text loads the Markdown parser and sanitizer, which the SDK takes as optional peers", () => {
  const parsers = /["'](?:micromark|micromark-extension-gfm|sanitize-html)["']/u;
  assert.match(built("./rich-text"), parsers);
  // Every other built file of the SDK, the root entry and /highlight among them, loads neither.
  const dist = join(sdkDirectory, "dist");
  const others = readdirSync(dist).filter(name => name.endsWith(".js") && name !== "rich-text.js");
  assert.ok(others.includes("index.js") && others.includes("highlight.js"));
  for (const name of others) assert.doesNotMatch(readFileSync(join(dist, name), "utf8"), parsers, name);
  // A plugin author's project installs contracts and the SDK alone (tests/plugin-sample.e2e.test.ts installs them offline from an
  // empty cache); a runtime dependency on the parsers would make that install fetch them. A plugin that renders rich text adds them.
  assert.deepEqual(Object.keys(manifest.dependencies ?? {}), ["@molis-ai/molis-work-contracts"]);
  for (const name of PEERS) {
    assert.ok(manifest.peerDependencies?.[name], `${name} is a peer of the SDK`);
    assert.equal(manifest.peerDependenciesMeta?.[name]?.optional, true, `${name} is an optional peer`);
  }
  // The README tells such a plugin what to add, with the peer ranges; every package of the repository that imports /rich-text adds
  // the same ranges (Feed and Coding, PG-062).
  const readme = readFileSync(join(sdkDirectory, "README.md"), "utf8");
  // The workspace's package roots, as pnpm-workspace.yaml lists them.
  const packages = [...["apps", "packages", "modules", "horizontal", "plugins/native", "plugins/official-integrations"].flatMap(group =>
    readdirSync(join(root, group), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => `${group}/${entry.name}`)), "server", "tooling/plugin-cli"];
  const consumers = packages.filter(directory => directory !== "packages/plugin-sdk" && existsSync(join(root, directory, "src"))
    && readdirSync(join(root, directory, "src"), { recursive: true, encoding: "utf8" }).some(name => name.endsWith(".ts")
      && readFileSync(join(root, directory, "src", name), "utf8").includes("@molis-ai/molis-work-plugin-sdk/rich-text")));
  assert.ok(consumers.includes("plugins/native/feed") && consumers.includes("plugins/native/coding"), consumers.join(", "));
  for (const name of PEERS) {
    const range = manifest.peerDependencies![name]!;
    assert.ok(readme.includes(`\`${name}@${range}\``), `the README names ${name}@${range}`);
    for (const consumer of consumers) {
      const declared = (JSON.parse(readFileSync(join(root, consumer, "package.json"), "utf8")) as Manifest).dependencies?.[name];
      assert.equal(declared, range, `${consumer} imports /rich-text and declares ${name} in the SDK's peer range`);
    }
  }
});

test("W5-01-CODING-62: redactSecrets masks copied credentials and leaves the rest of the text as it was", () => {
  // Fixtures are assembled at run time, as in tests/secret-scan.test.ts, so the repository's own secret scan does not flag them.
  const jwt = `eyJ${"a".repeat(12)}.${"b".repeat(12)}.${"c".repeat(12)}`;
  const pem = (edge: string) => `-----${edge} RSA PRIVATE KEY-----`;
  const text = [
    "Deploy notes for Friday.",
    `${pem("BEGIN")}\nMIIEow\n${pem("END")}`,
    "Authorization: Bearer abc.def",
    "Cookie: session=1",
    "api_key=abcd1234 and \"password\": \"hunter2\"",
    `token ghp_${"x".repeat(24)} and sk-${"y".repeat(24)} and AKIA${"Z".repeat(16)}`,
    `jwt ${jwt}`,
  ].join("\n");
  const redacted = redactSecrets(text);
  for (const secret of ["MIIEow", "Bearer abc.def", "session=1", "abcd1234", "hunter2", `ghp_${"x".repeat(24)}`, `sk-${"y".repeat(24)}`, `AKIA${"Z".repeat(16)}`, jwt]) {
    assert.ok(!redacted.includes(secret), secret);
  }
  assert.match(redacted, /^Deploy notes for Friday\.\n\[REDACTED PRIVATE KEY\]\nAuthorization: \[REDACTED\]\nCookie: \[REDACTED\]\n/u);
  assert.match(redacted, /api_key=\[REDACTED\] and "password": \[REDACTED\]/u);
  assert.equal(redactSecrets("plain words, no secrets: 42"), "plain words, no secrets: 42");
});

test("W5-01-CODING-63: there is one copy: Coding and Feed hold and export none of it", () => {
  for (const gone of ["plugins/native/coding/src/highlight.ts", "plugins/native/feed/src/rich-content.ts", "plugins/native/feed/src/context.ts"]) {
    assert.equal(existsSync(join(root, gone)), false, gone);
  }
  const names = /\b(?:codeTokens|growCodeTokens|diffRowTokens|codeLanguage|renderFeedRichText|feedPlainText|redactFeedContextSecrets|renderRichText|richPlainText|redactSecrets)\b/u;
  for (const entry of ["plugins/native/coding/src/index.ts", "plugins/native/feed/src/index.ts"]) {
    assert.doesNotMatch(readFileSync(join(root, entry), "utf8"), names, entry);
  }
});

test("PG062-08: /diff-view loads only the SDK's own files and the contracts, holds no words, and draws with the escape, words, label keys and icons its caller passes", () => {
  // Walk the built module graph from the subpath's entry, as a plugin's bundle would.
  const dist = join(sdkDirectory, "dist"), entry = join(sdkDirectory, manifest.exports["./diff-view"]!.import);
  const specifiers = /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']\s*\)/gmu;
  const seen = new Set<string>(), queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const found of readFileSync(file, "utf8").matchAll(specifiers)) {
      const specifier = found.slice(1).find(value => value !== undefined)!;
      if (specifier.startsWith(".")) {
        const next = join(dirname(file), specifier);
        assert.ok(next.startsWith(dist), `${specifier} stays inside the SDK`);
        queue.push(next);
      } else assert.match(specifier, /^@molis-ai\/molis-work-contracts\//u, `${file.slice(dist.length + 1)} loads ${specifier}`);
    }
  }
  assert.ok([...seen].some(file => file.endsWith("text-diff.js")), "the comparison is the SDK's one");
  for (const file of seen) assert.doesNotMatch(file, /rich-text|highlight/u);
  // No words of its own: a plugin's words stay in its own dictionary, so the subpath carries no table of them.
  for (const file of seen) assert.doesNotMatch(readFileSync(file, "utf8"), /\b(?:zh|en)\s*:\s*["'`]/u, `${file.slice(dist.length + 1)} holds no words`);
  // Nothing is escaped, worded or drawn as an icon but by what the caller passes, and each label is the caller's key.
  const roles = ["before", "after", "pinned", "mismatch", "partial", "coarse", "created", "removed", "identical", "comment_before", "comment_after", "insert", "delete", "same", "reveal"] as const;
  const labels: diffView.DiffViewLabels = Object.fromEntries(roles.map(role => [role, `K.${role}`])) as Record<(typeof roles)[number], string>;
  const primitives = { escape: (value: unknown) => `«${String(value)}»`, text: (key: string, values?: Record<string, string | number>) => `T(${key}${values ? `:${Object.values(values).join(",")}` : ""})`, icon: (name: string) => `I(${name})` };
  const side = { workspace_id: "w", workspace_name: "W", path: "a.ts", source_plugin_id: "p", content_version: 1 };
  const view = diffView.compareChange("g", { before: side, after: side }, { before: "a <b>\n", after: "c\n", created: true });
  const html = diffView.renderDiff({ view, line_feedback: true, labels, primitives });
  assert.match(html, /«a <b>»/u); assert.doesNotMatch(html, /&lt;|&amp;/u, "the SDK escapes nothing itself");
  for (const label of ["T(K.before:a.ts,1)", "T(K.pinned:W)", "T(K.created)", "T(K.comment_before:1)", "T(K.comment_after:1)", "T(K.delete)", "T(K.insert)"]) assert.ok(html.includes(label), label);
  const { before: _before, after: _after, pinned: _pinned, ...withoutSides } = labels;
  assert.doesNotMatch(diffView.renderDiff({ view, labels: withoutSides, primitives }), /mw-diff-sides/u, "without the header's labels there is no header");
  assert.match(diffView.renderDiff({ view: diffView.emptyDiffView("g", "nothing"), labels, primitives: { escape: String, text: key => key, icon: name => `I(${name})` } }), /I\(git-compare\)/u);
});

test("PG062-10: there is one drawing of a comparison and one comparison: the SDK's", () => {
  const sources = execFileSync("git", ["grep", "-l", "-E", "function (renderDiff|compareTexts|parseUnifiedDiff|hunkRows|unifiedPatch)\\(", "--", "*.ts", ":!tests"], { cwd: root, encoding: "utf8" })
    .trim().split("\n");
  assert.deepEqual(sources.sort(), ["packages/plugin-sdk/src/diff-view.ts", "packages/plugin-sdk/src/text-diff.ts", "packages/plugin-sdk/src/unified-diff.ts"]);
  for (const gone of ["plugins/native/diff/src/unified.ts", "plugins/native/diff/src/patch.ts", "plugins/native/diff/src/sentences.ts"]) assert.equal(existsSync(join(root, gone)), false, gone);
  // Diff and Coding draw with it: neither carries a renderer of its own.
  for (const user of ["plugins/native/diff/src/ui.ts", "plugins/native/coding/src/change-html.ts"]) {
    assert.match(readFileSync(join(root, user), "utf8"), /from "@molis-ai\/molis-work-plugin-sdk\/diff-view"/u, user);
  }
  const diffUi = readFileSync(join(root, "plugins/native/diff/src/ui.ts"), "utf8");
  assert.match(diffUi, /function renderDiffComparison\([^\n]+\n\s*return renderDiff\(/u);
  const actions = readFileSync(join(root, "plugins/native/diff/src/actions.ts"), "utf8");
  assert.match(actions, /import \{ renderDiffComparison \} from "\.\/ui\.js"/u);
  assert.match(actions, /html: renderDiffComparison\(/u);
});

test("SLIM-20-L1s redaction work grows with the input even when private key delimiters remain unmatched", () => {
  const marker = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  const sample = (lines: number) => (marker + "\n").repeat(lines);
  const cost = (input: string) => {
    const samples = [];
    for (let i = 0; i < 5; i++) {
      const start = process.cpuUsage();
      const result = redactSecrets(input);
      const elapsed = process.cpuUsage(start);
      // C-02: truncated/unmatched PEM private key opener is redacted to end of text while keeping linear O(N) scan work.
      assert.equal(result, "[REDACTED PRIVATE KEY]");
      samples.push(elapsed.user + elapsed.system);
    }
    return samples.sort((a, b) => a - b)[2]!;
  };
  cost(sample(64));
  const small = cost(sample(256)), large = cost(sample(2048));
  assert.ok(large < small * 20 + 1000, `8x input used ${small} → ${large} μs`);
  const end = marker.replace("BEGIN", "END");
  assert.equal(redactSecrets([marker, marker, "body", end, marker].join("\n")), "[REDACTED PRIVATE KEY]\n[REDACTED PRIVATE KEY]");
});
