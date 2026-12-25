import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isTimeZone, redactSecrets, SECRET_TOKEN_PATTERNS, wallClockIn, zonedParts } from "@molis-ai/molis-work-plugin-sdk";
import * as diffView from "@molis-ai/molis-work-plugin-sdk/diff-view";
import * as highlight from "@molis-ai/molis-work-plugin-sdk/highlight";
import * as coding from "@molis-ai/molis-work-plugin-coding";
import * as feed from "@molis-ai/molis-work-plugin-feed";
import { SECRET_TOKEN_SAMPLES } from "./fixtures/secret-token-samples.js";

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

test("a time zone already accepted is not asked of Intl again, a refused one stays refused, and the names remembered are bounded", t => {
  const Original = Intl.DateTimeFormat;
  let built = 0;
  t.after(() => { Intl.DateTimeFormat = Original; });
  Intl.DateTimeFormat = new Proxy(Original, { construct(target, args) { built++; return Reflect.construct(target, args); } });
  const builds = (zone: string, accepted: boolean) => { const before = built; assert.equal(isTimeZone(zone), accepted, zone); return built - before; };
  builds("Europe/Paris", true);
  assert.equal(builds("Europe/Paris", true), 0);
  builds("Not/AZone", false);
  assert.equal(builds("Not/AZone", false), 1);
  // Every offset of a day is a name of its own: more of them than are kept, so the first zone has to be asked again, with the same answer.
  for (let minute = 0; minute < 1_440; minute++) {
    builds(`+${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, true);
  }
  assert.equal(builds("Europe/Paris", true), 1);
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

/** What `/rich-text` and `/visible-text` read with (B27SRC: Micromark with GFM replaced Marked, so a fenced block keeps its code as written). */
const PARSERS = ["micromark", "micromark-extension-gfm", "sanitize-html"];

test("W5-01-CODING-61 B27SRC-03: only /rich-text and /visible-text take in the Markdown parser, which the SDK carries itself", () => {
  const dist = join(sdkDirectory, "dist"), carried = /["']\.{1,2}\/parsers\/(?:markdown|html)\.js["']/u;
  for (const reader of ["./rich-text", "./visible-text"]) assert.match(built(reader), carried);
  // Every other built file of the SDK, the root entry and /highlight among them, takes in neither.
  const others = readdirSync(dist).filter(name => name.endsWith(".js") && !["rich-text.js", "visible-text.js"].includes(name));
  assert.ok(others.includes("index.js") && others.includes("highlight.js"));
  for (const name of others) assert.doesNotMatch(readFileSync(join(dist, name), "utf8"), carried, name);
  // A plugin author's project installs contracts and the SDK alone (tests/plugin-sample.e2e.test.ts installs them offline from an empty
  // cache), and that is all a plugin that renders rich text needs: the parsers are in the SDK's own files, their licences beside them.
  assert.deepEqual(Object.keys(manifest.dependencies ?? {}), ["@molis-ai/molis-work-contracts"]);
  assert.deepEqual(Object.keys(manifest.peerDependencies ?? {}), []);
  const notices = readFileSync(join(dist, "parsers", "THIRD-PARTY-NOTICES.txt"), "utf8");
  for (const name of PARSERS) {
    assert.ok(manifest.devDependencies?.[name], `${name} is what the SDK builds them from`);
    assert.match(notices, new RegExp(`^${name} \\d`, "mu"));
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

test("C-02 redactSecrets removes credentials after a marker and preserves exact markers", () => {
  const samples = [
    ['password="[REDACTED] hunter2"', "password=[REDACTED]"],
    ["password='[REDACTED] hunter2' user=pat", "password=[REDACTED] user=pat"],
    ['Saved password="[REDACTED] hunter2".', 'Saved password="[REDACTED]".'],
    ["token=[REDACTED]suffix&safe=1", "token=[REDACTED]&safe=1"],
    [String.raw`log {\"password\":\"[REDACTED] hunter2\"}`, String.raw`log {\"password\":\"[REDACTED]\"}`],
    ["Bearer [REDACTED]abcdef123456", "Bearer [REDACTED]"],
    ["Basic [REDACTED]x", "Basic [REDACTED]"],
    ["https://[REDACTED]x:pass@host/path", "https://[REDACTED]@host/path"],
    ["https://[REDACTED]suffix@host", "https://[REDACTED]@host"],
    ...["Authorization", "Proxy-Authorization", "Cookie", "Set-Cookie"].map(header => [
      `${header}: [REDACTED] realtoken123\r\nkeep this line`, `${header}: [REDACTED]\r\nkeep this line`,
    ] as const),
  ] as const;
  for (const [input, expected] of samples) {
    assert.equal(redactSecrets(input), expected);
    assert.equal(redactSecrets(expected), expected);
  }

  for (const exact of [
    'password="[REDACTED]"', "password='[REDACTED]'", "token=[REDACTED] user=pat",
    String.raw`log {\"password\":\"[REDACTED]\"}`, "Authorization: [REDACTED]",
    "Cookie:\t[REDACTED]", "Bearer [REDACTED]", "https://[REDACTED]@host",
  ]) assert.equal(redactSecrets(exact), exact);

  for (const mixed of [
    'password="[REDACTED] hunter2" token=[REDACTED]\nAuthorization: [REDACTED] realtoken123',
    "Basic [REDACTED]x https://[REDACTED]x:pass@host\nCookie: [REDACTED]",
  ]) {
    const once = redactSecrets(mixed);
    assert.equal(redactSecrets(once), once);
  }
});

test("W5-01-CODING-63: there is one copy: Coding and Feed hold and export none of it", () => {
  for (const gone of ["plugins/native/coding/src/highlight.ts", "plugins/native/feed/src/rich-content.ts", "plugins/native/feed/src/context.ts"]) {
    assert.equal(existsSync(join(root, gone)), false, gone);
  }
  const names = ["codeTokens", "growCodeTokens", "diffRowTokens", "codeLanguage", "renderFeedRichText", "feedPlainText", "redactFeedContextSecrets", "renderRichText", "richPlainText", "redactSecrets"];
  for (const [entry, module] of [["@molis-ai/molis-work-plugin-coding", coding], ["@molis-ai/molis-work-plugin-feed", feed]] as const) {
    assert.deepEqual(names.filter(name => name in module), [], `${entry} exports none of it`);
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

test("C-02 ai-04: redactSecrets parses JSON and nested JSON strings to redact Cookie, authorization, session, and double-encoded password while preserving safe fields", () => {
  const cookieJson = '{"Cookie":"sid=abc123"}';
  const authJson = '{"authorization":"Token abc123xyz"}';
  const doubleEncoded = '{"arguments":"{\\"password\\":\\"hunter2\\"}"}';
  const sessionJson = '{"session":"sid_secret_987","session_id":"sess-42","session_key":"claude-code:1"}';
  const tripleEncoded = JSON.stringify({
    outer: JSON.stringify({
      arguments: JSON.stringify({ Cookie: "sid=deep-secret", Authorization: "Token deep-tok", password: "deep-password" }),
    }),
  });

  const redactedCookie = redactSecrets(cookieJson);
  assert.deepEqual(JSON.parse(redactedCookie), { Cookie: "[REDACTED]" });
  assert.equal(redactedCookie.includes("sid=abc123"), false);

  const redactedAuth = redactSecrets(authJson);
  assert.deepEqual(JSON.parse(redactedAuth), { authorization: "[REDACTED]" });
  assert.equal(redactedAuth.includes("abc123xyz"), false);

  const redactedDouble = redactSecrets(doubleEncoded);
  const parsedDouble = JSON.parse(redactedDouble) as { arguments: string };
  assert.deepEqual(JSON.parse(parsedDouble.arguments), { password: "[REDACTED]" });
  assert.equal(redactedDouble.includes("hunter2"), false);

  const redactedSession = redactSecrets(sessionJson);
  assert.deepEqual(JSON.parse(redactedSession), { session: "[REDACTED]", session_id: "sess-42", session_key: "claude-code:1" });
  assert.equal(redactedSession.includes("sid_secret_987"), false);

  const redactedTriple = redactSecrets(tripleEncoded);
  for (const leak of ["deep-secret", "deep-tok", "deep-password"]) {
    assert.equal(redactedTriple.includes(leak), false, `triple-encoded ${leak} must not survive`);
  }

  // Non-JSON log lines carrying inline JSON, escaped JSON, arbitrary *_token keys, or escaped quotes inside values.
  const inlineLog = 'upstream error: {"Cookie":"sid=inline1","authorization":"Token inline2","arguments":"{\\"password\\":\\"inline3\\"}","github_token":"gh_inline4","password":"he said \\"mysecret\\" ok"}';
  const redactedInline = redactSecrets(inlineLog);
  for (const leak of ["sid=inline1", "inline2", "inline3", "gh_inline4", "mysecret"]) {
    assert.equal(redactedInline.includes(leak), false, `inline log ${leak} must not survive`);
  }

  // Arbitrary singular *_token keys (including one-time creation_token / undo_token / webhook_token / github_token) are redacted in JSON and flat text.
  const tokenKeysJson = JSON.stringify({
    creation_token: "ct-one-time-secret",
    undo_token: "ut-one-time-secret",
    github_token: "gh-secret-val",
    webhook_token: "wh-secret-val",
    cookie: { sid: "map-cookie-secret", csrf: "map-csrf-secret" },
  });
  const redactedTokenKeys = redactSecrets(tokenKeysJson);
  assert.deepEqual(JSON.parse(redactedTokenKeys), {
    creation_token: "[REDACTED]",
    undo_token: "[REDACTED]",
    github_token: "[REDACTED]",
    webhook_token: "[REDACTED]",
    cookie: { sid: "[REDACTED]", csrf: "[REDACTED]" },
  });
  const flatTokens = "log creation_token=ct-flat undo_token=ut-flat github_token=gh-flat webhook_token=wh-flat";
  const redactedFlatTokens = redactSecrets(flatTokens);
  for (const leak of ["ct-flat", "ut-flat", "gh-flat", "wh-flat"]) {
    assert.equal(redactedFlatTokens.includes(leak), false, `flat token ${leak} must not survive`);
  }

  // Safe structured JSON (pretty-printed, session objects, session_id/session_key, plural token counts & token metadata) stays byte-identical.
  const safePretty = JSON.stringify({
    session: { runtime_id: "prologue", session_id: "s-1" },
    session_key: "claude-code:1",
    max_tokens: 4096,
    input_tokens: 512,
    output_tokens: 128,
    token_count: 640,
    tokenizer: "cl100k_base",
  }, null, 2);
  assert.equal(redactSecrets(safePretty), safePretty);

  // Idempotency: redacting already-redacted JSON returns the exact same string.
  for (const already of [redactedCookie, redactedAuth, redactedDouble, redactedSession, redactedTriple, redactedInline, redactedTokenKeys, redactedFlatTokens]) {
    assert.equal(redactSecrets(already), already);
  }
});

test("C-02 redactSecrets leaves an ordinary word after basic or bearer, and still removes everything that could be a credential", () => {
  for (const prose of ["Our basic principles are simple", "Basic training plan", "the ring bearer walked slowly", "Bearer Certificates", "BASIC  English",
    "These are basic principles.", "Learn the basic principles..."]) {
    assert.equal(redactSecrets(prose), prose);
    assert.equal(redactSecrets(JSON.stringify({ title: prose })), JSON.stringify({ title: prose }));
  }
  // Fixtures are assembled at run time so the repository's own secret scan does not flag them.
  const jwt = `eyJ${"a".repeat(12)}.${"b".repeat(12)}.${"c".repeat(12)}`;
  const github = `ghp_${"x".repeat(24)}`;
  for (const credential of ["dXNlcjpwYXNz", "dXNlcjpwYXNzd29yZA==", "deadbeefcafe0123", "abc123def456", "lower-case-token", "lower_case_token", "lower.case", "abcdef.ghi.", "well-known", "principles.=", ".principles", "camelCase",
    "ALLCAPITALS", "abcdefG", jwt, github]) {
    for (const scheme of ["Bearer", "bearer", "Basic"]) {
      const redacted = redactSecrets(`sent ${scheme} ${credential} once`);
      assert.equal(redacted.includes(credential), false, `${scheme} ${credential}`);
      assert.match(redacted, /^sent (?:Bearer|bearer|Basic) \[REDACTED\] once$/u);
    }
  }
  // The header and key rules decide by name, whatever the value looks like.
  assert.equal(redactSecrets("Authorization: Basic lowercaseonly"), "Authorization: [REDACTED]");
  assert.equal(redactSecrets("Proxy-Authorization: Bearer lowercaseonly"), "Proxy-Authorization: [REDACTED]");
  assert.equal(redactSecrets("Cookie: lowercaseonly"), "Cookie: [REDACTED]");
  assert.equal(redactSecrets(JSON.stringify({ authorization: "Bearer lowercaseonly" })), JSON.stringify({ authorization: "[REDACTED]" }));
});

test("P1-25 C-02: redactSecrets closes [REDACTED ...] prefix bypasses in JSON, nested JSON, flat key-values, and Bearer/Basic headers while keeping exact markers", () => {
  const awsLike = ["AKIA", "1234567890ABCDEF"].join("");
  const jsonPayload = JSON.stringify({
    api_key: `[REDACTED ${awsLike}]`,
    token: "[REDACTED MY_UPPERCASE_SECRET_999]",
    secret: "[REDACTED TOKEN] extra_secret_value",
    password: "[REDACTED] hunter2",
    private_key: "[REDACTED PRIVATE KEY] leaked_body",
    cookie: { sid: "[REDACTED SESSION_SECRET_123]", csrf: "[REDACTED CSRF_VALUE]" },
    nested: JSON.stringify({ authorization: "[REDACTED BEARER_SECRET_XYZ]" }),
  });
  const redactedJson = redactSecrets(jsonPayload);
  for (const leak of [
    awsLike,
    "MY_UPPERCASE_SECRET_999",
    "extra_secret_value",
    "hunter2",
    "leaked_body",
    "SESSION_SECRET_123",
    "CSRF_VALUE",
    "BEARER_SECRET_XYZ",
  ]) {
    assert.equal(redactedJson.includes(leak), false, `JSON payload leak must be redacted: ${leak}`);
  }
  const parsed = JSON.parse(redactedJson) as Record<string, unknown>;
  assert.equal(parsed.api_key, "[REDACTED]");
  assert.equal(parsed.token, "[REDACTED]");
  assert.equal(parsed.secret, "[REDACTED]");
  assert.equal(parsed.password, "[REDACTED]");
  assert.equal(parsed.private_key, "[REDACTED]");
  assert.deepEqual(parsed.cookie, { sid: "[REDACTED]", csrf: "[REDACTED]" });
  assert.deepEqual(JSON.parse(parsed.nested as string), { authorization: "[REDACTED]" });

  // Exact platform markers remain untouched and idempotent in JSON.
  const exactJson = JSON.stringify({
    api_key: "[REDACTED]",
    token: "[REDACTED TOKEN]",
    private_key: "[REDACTED PRIVATE KEY]",
  });
  assert.equal(redactSecrets(exactJson), exactJson);

  // Flat key-value and Bearer/Basic lines with `[REDACTED <payload>]` also redact the embedded payload.
  const flatBypass = "token=[REDACTED MY_FLAT_SECRET_42] user=pat\nBearer [REDACTED MY_BEARER_SECRET_99]\nBasic [REDACTED TOKEN]extraSecret";
  const redactedFlat = redactSecrets(flatBypass);
  for (const leak of ["MY_FLAT_SECRET_42", "MY_BEARER_SECRET_99", "extraSecret"]) {
    assert.equal(redactedFlat.includes(leak), false, `flat leak must be redacted: ${leak}`);
  }
  assert.equal(redactedFlat, "token=[REDACTED] user=pat\nBearer [REDACTED]\nBasic [REDACTED]");
  assert.equal(redactSecrets("Bearer [REDACTED] failed"), "Bearer [REDACTED] failed");
  assert.equal(redactSecrets("Bearer [REDACTED TOKEN]"), "Bearer [REDACTED TOKEN]");
});

test("C-02 sweep-09: redactSecrets and SECRET_TOKEN_PATTERNS detect every shared secret token prefix", () => {
  const labels = new Set(SECRET_TOKEN_PATTERNS.map(entry => entry.label));
  for (const sample of SECRET_TOKEN_SAMPLES) {
    assert.ok(labels.has(sample.label), `SECRET_TOKEN_PATTERNS covers ${sample.label}`);
    const matched = SECRET_TOKEN_PATTERNS.some(entry => entry.label === sample.label && entry.pattern.test(sample.token));
    assert.equal(matched, true, `SECRET_TOKEN_PATTERNS matches ${sample.id} (${sample.label})`);
    const redactedText = redactSecrets(`prefix ${sample.token} suffix`);
    assert.equal(redactedText, "prefix [REDACTED TOKEN] suffix", `redactSecrets masks ${sample.id} in plain text`);
    const redactedJson = redactSecrets(JSON.stringify({ note: `found ${sample.token}` }));
    assert.equal(redactedJson.includes(sample.token), false, `redactSecrets masks ${sample.id} inside JSON`);
  }
});
