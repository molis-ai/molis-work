import { agentPrompt, declarationsOf } from "./fixtures/agent-prompts.js";
// Skill pack declarations (specs/skill-packs/contract-design.md §3, §4, C-1): a plugin with only declarations, the
// Skill declaration's new fields, the content package and SKILL.md frontmatter. Every refusal here is asserted as a refusal: the
// error is `plugin.declaration_invalid`, and `details.problems` points at the key, Skill and file that caused it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONTENT_PACKAGE_FILES, type PluginDeclarationProblem } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { inspectDeclarationsOnly, parseContentPackage, parsePluginManifest, skillDeclarationFromFrontmatter } from "@molis-ai/molis-work-plugin-sdk";
import { declarationManifest } from "./fixtures/declaration-manifest.js";

type Json = Record<string, unknown>;

const SKILL = "meeting-notes";
const BODY_PATH = `skills/${SKILL}/SKILL.md`;
const TEMPLATE_PATH = `skills/${SKILL}/references/template.md`;
const BODY = "# 会议纪要\n\n先读 references/template.md，再按它整理。\n";
const TEMPLATE = "## 纪要模板\n- 结论\n- 待办\n";
const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

function skill(over: Json = {}): Json {
  return {
    skill_id: SKILL, name: "会议纪要", summary: "把一次会议整理成纪要", tools: ["find-capabilities", "ask-user"],
    description: "用户要整理会议、写纪要或列会后待办时使用。", when_to_use: "会后整理", applies_to: "both", user_invocable: true,
    argument_hint: "<会议名称>", body: BODY_PATH, connector_categories: ["calendar"],
    resources: [{ path: TEMPLATE_PATH, role: "reference", media_type: "text/markdown", bytes: Buffer.byteLength(TEMPLATE), sha256: sha256(TEMPLATE) }],
    ...over,
  };
}

/** The smallest plugin with only declarations that parses, with `over` laid over its top-level keys. */
function contentManifest(over: Json = {}): Json {
  return {
    plugin_uuid: "b45c6ecd-d01c-48c9-aca9-56ddef7c3945", name: "会议技能",
    publisher: { publisher_id: "example" },
    entrypoints: [], permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    methods: [skill()],
    ...over,
  };
}

const file = (path: string, content: string | Buffer) => ({ path, content_base64: Buffer.from(content).toString("base64") });

/** A content package whose files are exactly what `manifest` declares, before `files` replaces them. */
function contentPackage(manifest: Json = contentManifest(), files?: Array<{ path: string; content_base64: string }>): Json {
  return {
    manifest,
    files: files ?? [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(manifest)), file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE)],
  };
}

/** The refusal's problems; anything but `plugin.declaration_invalid` fails the test. */
function refused(run: () => unknown): PluginDeclarationProblem[] {
  try { run(); } catch (error) {
    assert.ok(error instanceof ActionError, String(error));
    assert.equal(error.code, "plugin.declaration_invalid", error.message);
    assert.equal(error.text_key, "common.error.invalid");
    const problems = error.details?.problems as PluginDeclarationProblem[] | undefined;
    assert.ok(Array.isArray(problems) && problems.length > 0, "the refusal lists its problems");
    assert.equal(error.message.length > 0, true);
    return problems;
  }
  return assert.fail("expected plugin.declaration_invalid");
}

const reasons = (problems: readonly PluginDeclarationProblem[]) => problems.map(problem => problem.reason);

// ---- SKC-01: allowed declarations without a code entrypoint -----------------------------------------------------------------------------------

test("SKC-01: a plugin with only declarations parses, without entrypoints, and the package reads back its body", () => {
  const manifest = parsePluginManifest(contentManifest());
  assert.deepEqual(manifest.entrypoints, []);
  assert.deepEqual(inspectDeclarationsOnly(contentManifest()), []);
  // Identity, words in both languages, the Home scope and upgrade sources are all on the list.
  parsePluginManifest(contentManifest({ name_text: { literal: "Meeting skills" }, summary: "会议用的技能", runtime: { scope: "home" },
    ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "meeting-skills" } } }));
  const read = parseContentPackage(contentPackage());
  assert.deepEqual(read.skills, [{ skill_id: SKILL, body: BODY }]);
  assert.equal(read.manifest.plugin_uuid, "b45c6ecd-d01c-48c9-aca9-56ddef7c3945");
});

test("FSS-53 SKC-03 content language files must match the signed package declarations exactly", () => {
  const manifest = contentManifest({ ui: { contributions: [], locales: { default: "zh", available: ["zh", "en"], text_prefix: "meeting-skills" } } });
  const entries = [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(manifest)), file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE)];
  const pathOf = (locale: string) => "locales/" + locale + ".json";
  const words = (locale: string, title: string, owner = String(manifest.plugin_uuid)) => JSON.stringify({ format_version: 1, owner, locale, messages: { "meeting-skills.title": title } });
  const zh = words("zh", "会议 <名称>"), en = words("en", "Don't invent R&D <names>");
  const files = [...entries, file(pathOf("zh"), zh), file(pathOf("en"), en)];
  const read = parseContentPackage(contentPackage(manifest, files));
  assert.deepEqual(read.locale_files, { [pathOf("zh")]: zh, [pathOf("en")]: en });
  assert.deepEqual(read.skills, [{ skill_id: SKILL, body: BODY }]);
  assert.ok(refused(() => parseContentPackage(contentPackage(manifest, files.slice(0, -1)))).some(problem => problem.path === pathOf("en")));
  assert.ok(refused(() => parseContentPackage(contentPackage(manifest, [...files, file(pathOf("de"), words("de", "Meeting"))]))).some(problem => problem.path === pathOf("de")));
  assert.ok(refused(() => parseContentPackage(contentPackage(manifest, [...files.slice(0, -1), file(pathOf("en"), words("en", "Meeting", "io.other.meeting-skills"))]))).some(problem => problem.path === pathOf("en")));
  for (const name of ["messages", "translations"]) assert.ok(reasons(refused(() => parsePluginManifest(contentManifest({ ui: { contributions: [], [name]: {} } })))).some(reason => reason.includes(name)));
});

test("SKC-01: a key outside the list allowed without an entrypoint is refused by name, whatever else is right", () => {
  for (const [key, value] of [["actions", []], ["routes", []], ["agent", { roles: [] }], ["databases", {}], ["sync", {}], ["read_groups", []]] as const) {
    const problems = refused(() => parsePluginManifest(contentManifest({ [key]: value })));
    assert.deepEqual(reasons(problems), [`A plugin without code entrypoints cannot declare "${key}"`], key);
  }
  assert.throws(() => parsePluginManifest(contentManifest({ always_on: true })), {
    code: "plugin.manifest_invalid", details: { reason: "unknown_field", field: "always_on" },
  });
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ ui: { contributions: [], views: [] } })))), ["A plugin without code entrypoints cannot declare \"views\" under ui"]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ artifacts: { produces: [], consumes: [], links: [] } })))), ["A plugin without code entrypoints cannot declare \"links\" under artifacts"]);
});

test("SKC-01: a key the author wrote is quoted and cut short in the reason, and a long list ends with how many more there are", () => {
  // A control character reads as written, and a key past 200 units is cut, so the preview never shows unbounded outside text.
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ ui: { contributions: [], "a\nb": 1 } })))), ["A plugin without code entrypoints cannot declare \"a\\nb\" under ui"]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ ui: { contributions: [], ["k".repeat(300)]: 1 } })))), [`A plugin without code entrypoints cannot declare "${"k".repeat(200)}…" under ui`]);
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`extra_${index}`, 1]));
  const problems = refused(() => parsePluginManifest(contentManifest({ ui: { contributions: [], ...many } })));
  assert.equal(problems.length, 31);
  assert.deepEqual(problems[0], { reason: "A plugin without code entrypoints cannot declare \"extra_0\" under ui" });
  assert.deepEqual(problems[30], {
    code: "plugin.declaration.more_problems",
    reason: "10 more problems",
    text_key: "common.plugin-declaration.more-problems",
    text_args: { count: 10 },
  });
});

test("SKC-01: what a plugin without entrypoints must leave empty is refused when it is not", () => {
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ permissions: [{ permission: "storage:private", reason: "x" }] })))),
    ["A plugin without code entrypoints: permissions must be an empty list"]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ capabilities: { provides: ["example.read"] } })))),
    ["A plugin without code entrypoints: capabilities.provides must be an empty list"]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ ui: { contributions: ["b45c6ecd-d01c-48c9-aca9-56ddef7c3945.main"] } })))),
    ["A plugin without code entrypoints: ui.contributions must be an empty list"]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ methods: [] })))), ["A plugin without code entrypoints must declare at least one skill (methods) or scene pack (blueprint)"]);
  const problems = refused(() => parsePluginManifest(contentManifest({ methods: [skill({ body: undefined })] })));
  assert.deepEqual(problems, [{ skill_id: SKILL, reason: `Skill ${SKILL} needs body: the text of a plugin without code entrypoints ships with the package` }]);
});

test("SKC-01: requires need no second list, with or without a code entrypoint (batch 113 P 0b deleted capabilities.consumes)", () => {
  const requires = [{ capability_id: "todo.items.list", reason: "列出会后待办", optional: true }];
  const manifest = parsePluginManifest(contentManifest({ requires }));
  assert.deepEqual(manifest.requires, requires);
  // The other checks of requires still hold for it.
  assert.deepEqual(reasons(refused(() => parsePluginManifest(contentManifest({ requires: [{ capability_id: "todo.items.list", reason: "" }] })))),
    ["Requirement todo.items.list must include a reason"]);
  // A plugin with code follows the same rule: what the plugin calls is the permission service's to answer, not a Manifest list.
  assert.deepEqual(parsePluginManifest(declarationManifest({ requires })).requires, requires);
});

test("SKC-01: an empty entrypoint list requires methods or a blueprint", () => {
  assert.ok(reasons(refused(() => parsePluginManifest(declarationManifest({ entrypoints: [] })))).some(reason => reason.includes("methods")));
  assert.throws(() => parsePluginManifest(declarationManifest({ entrypoints: undefined })), { code: "plugin.entrypoint_missing" });
  assert.ok(refused(() => parsePluginManifest(declarationManifest({ blueprint: { locales: [] } }))).some(problem => problem.path === "blueprint"));
});

// ---- SKC-03: a bad Skill declaration or package is refused whole --------------------------------------------------------------

test("SKC-03: a Skill id declared twice is refused", () => {
  const problems = refused(() => parsePluginManifest(contentManifest({ methods: [skill(), skill()] })));
  assert.ok(problems.some(problem => problem.skill_id === SKILL && problem.reason === `Skill is declared twice: ${SKILL}`), JSON.stringify(problems));
});

test("SKC-03 BL-b44-coding-scene-enum: applies_to is assistant, both or a well-formed scene name; anything else is refused", () => {
  // The SDK checks the form; whether a plugin declares the scene is the Host's check at the install review.
  for (const applies_to of ["Everyone", "agent", "common", "1x"]) {
    const problems = refused(() => parsePluginManifest(contentManifest({ methods: [skill({ applies_to: applies_to as never })] })));
    assert.deepEqual(problems, [{ skill_id: SKILL, reason: `Skill ${SKILL} applies_to can only be assistant, both, or a scene name a plugin declares in its Manifest (such as coding)` }], applies_to);
  }
  assert.equal(parsePluginManifest(contentManifest({ methods: [skill({ applies_to: "notes" as never })] })).methods?.[0]?.applies_to, "notes");
});

test("SKC-03: a tool outside SKILL_TOOLS is refused; the declaration grants nothing either way", () => {
  const problems = refused(() => parsePluginManifest(contentManifest({ methods: [skill({ tools: ["find-capabilities", "write"] })] })));
  assert.equal(problems.length, 1);
  assert.equal(problems[0]!.skill_id, SKILL);
  assert.match(problems[0]!.reason, /^Skill meeting-notes can only use business tools: find-capabilities, /u);
});

test("SKC-03: a body or resource path that escapes the package, or a body outside its Skill's folder, is refused", () => {
  const escaping = refused(() => parsePluginManifest(contentManifest({ methods: [skill({ resources: [{ path: `skills/${SKILL}/references/../../../etc/passwd`, role: "reference", media_type: "text/plain", bytes: 1, sha256: "0".repeat(64) }] })] })));
  assert.deepEqual(escaping, [{ skill_id: SKILL, path: `skills/${SKILL}/references/../../../etc/passwd`, reason: `Skill ${SKILL} has a bad resource path: Path cannot contain .., . or empty segments, and cannot escape the package root` }]);
  const absolute = refused(() => parsePluginManifest(contentManifest({ methods: [skill({ resources: [{ path: "/etc/passwd", role: "reference", media_type: "text/plain", bytes: 1, sha256: "0".repeat(64) }] })] })));
  assert.deepEqual(reasons(absolute), [`Skill ${SKILL} has a bad resource path: Path must be relative to the package root, not absolute`]);
  const body = refused(() => parsePluginManifest(contentManifest({ methods: [skill({ body: "../SKILL.md" })] })));
  assert.deepEqual(body, [{ skill_id: SKILL, path: "../SKILL.md", reason: `Skill ${SKILL} must have its text at ${BODY_PATH}` }]);
  const package_ = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())),
    file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE), file("../outside.md", "x")])));
  assert.ok(package_.some(problem => problem.path === "../outside.md" && /escape the package root/u.test(problem.reason)), JSON.stringify(package_));
});

/** Every other way a path can leave the package, with the reason `packagePathProblem` gives. */
const BAD_PATHS: ReadonlyArray<readonly [string, string]> = [
  [`skills/${SKILL}/references/a\\b.md`, "Path cannot contain backslashes or null characters"],
  [`skills/${SKILL}/references/a\0b.md`, "Path cannot contain backslashes or null characters"],
  ["C:/x.md", "Path must be relative to the package root, not absolute"],
  [`skills/${SKILL}/references//x.md`, "Path cannot contain .., . or empty segments, and cannot escape the package root"],
  ["./x.md", "Path cannot contain .., . or empty segments, and cannot escape the package root"],
  [`skills/${SKILL}/references/./x.md`, "Path cannot contain .., . or empty segments, and cannot escape the package root"],
];

test("SKC-03: a backslash, NUL, drive, `.` or empty segment in a resource path or a package file path is refused", () => {
  for (const [path, reason] of BAD_PATHS) {
    const resource = { path, role: "reference", media_type: "text/plain", bytes: 1, sha256: "0".repeat(64) };
    assert.deepEqual(refused(() => parsePluginManifest(contentManifest({ methods: [skill({ resources: [resource] })] }))),
      [{ skill_id: SKILL, path, reason: `Skill ${SKILL} has a bad resource path: ${reason}` }], JSON.stringify(path));
    const files = [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE), file(path, "x")];
    assert.deepEqual(refused(() => parseContentPackage(contentPackage(contentManifest(), files))), [{ path, reason }], JSON.stringify(path));
  }
});

test("SKC-03: a package file listed twice, or content that is not base64, is refused", () => {
  const twice = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())),
    file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE), file(TEMPLATE_PATH, TEMPLATE)])));
  assert.deepEqual(twice, [{ path: TEMPLATE_PATH, reason: "File is repeated" }]);
  // Both checks: a length that cannot be base64, and characters outside its alphabet.
  for (const content_base64 of ["abc", "@@@@"]) {
    const problems = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())),
      file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE), { path: "notes.md", content_base64 }])));
    assert.deepEqual(problems, [{ path: "notes.md", reason: "Content is not valid base64" }], content_base64);
  }
});

test("SKC-03: a package path is quoted in the message and cut short in details.problems", () => {
  const long = `${"d".repeat(300)}/../x.md`;
  try {
    parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())),
      file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE), file(long, "x")]));
    assert.fail("expected plugin.declaration_invalid");
  } catch (error) {
    assert.ok(error instanceof ActionError && error.code === "plugin.declaration_invalid", String(error));
    const cut = `${"d".repeat(200)}…`;
    assert.deepEqual(error.details?.problems, [{ path: cut, reason: "Path cannot contain .., . or empty segments, and cannot escape the package root" }]);
    assert.equal(error.text_key, "common.error.invalid");
    assert.ok(error.message.endsWith(JSON.stringify(cut)) && !error.message.includes(long));
  }
});

// ---- SKC-03: the package and declaration limits ----------------------------------------------------------------------------------

test("SKC-03: a package with more files than filesPerPackage is refused before any file is read", () => {
  const rows = Array.from({ length: SKILL_LIMITS.filesPerPackage + 1 }, (_, index) => file(`extra/${index}.md`, "x"));
  assert.deepEqual(refused(() => parseContentPackage(contentPackage(contentManifest(), rows))), [{ reason: `A content package holds at most ${SKILL_LIMITS.filesPerPackage} files` }]);
});

test("SKC-03: a file over fileBytes is refused by its encoded size; one at the limit is read", () => {
  const base = [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE)];
  const over = refused(() => parseContentPackage(contentPackage(contentManifest(), [...base, file("big.bin", Buffer.alloc(SKILL_LIMITS.fileBytes + 1))])));
  assert.deepEqual(over, [{ path: "big.bin", reason: `Exceeds ${SKILL_LIMITS.fileBytes} bytes` }]);
  // At the limit the size passes, and the file is refused only for not being declared.
  const at = refused(() => parseContentPackage(contentPackage(contentManifest(), [...base, file("big.bin", Buffer.alloc(SKILL_LIMITS.fileBytes))])));
  assert.deepEqual(at, [{ path: "big.bin", reason: "This file is not in the declaration" }]);
});

test("SKC-03: a package past packageBytes in total is refused as soon as the total is past it", () => {
  const big = Buffer.alloc(SKILL_LIMITS.fileBytes).toString("base64");
  const count = SKILL_LIMITS.packageBytes / SKILL_LIMITS.fileBytes;
  const rows = [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE),
    ...Array.from({ length: count }, (_, index) => ({ path: `extra/${index}.bin`, content_base64: big }))];
  assert.deepEqual(refused(() => parseContentPackage(contentPackage(contentManifest(), rows))), [{ reason: `The content package exceeds ${SKILL_LIMITS.packageBytes} bytes in total` }]);
});

test("SKC-03: Skills and resources have no arbitrary business count caps (only L5 filesPerPackage/fileBytes/packageBytes apply)", () => {
  const resources = Array.from({ length: 305 }, (_, index) => ({
    path: `skills/${SKILL}/references/${index}.md`, role: "reference", media_type: "text/markdown", bytes: 1, sha256: "0".repeat(64),
  }));
  const parsedResources = parsePluginManifest(contentManifest({ methods: [skill({ resources })] }));
  assert.equal(parsedResources.methods?.[0]?.resources?.length, 305);
  const methods = Array.from({ length: 135 }, (_, index) =>
    skill({ skill_id: `skill-${index}`, body: `skills/skill-${index}/SKILL.md`, resources: undefined }));
  const parsedMethods = parsePluginManifest(contentManifest({ methods }));
  assert.equal(parsedMethods.methods?.length, 135);
});

test("SKC-03: a body missing from the package is refused, pointing at the Skill and the file", () => {
  const problems = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(TEMPLATE_PATH, TEMPLATE)])));
  assert.deepEqual(problems, [{ skill_id: SKILL, path: BODY_PATH, reason: "Not found in the package" }]);
});

test("SKC-03: empty Skill bodies are refused and long documents survive package parsing intact", () => {
  const parse = (body: string) => parseContentPackage(contentPackage(contentManifest(), [
    file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(BODY_PATH, body), file(TEMPLATE_PATH, TEMPLATE),
  ]));
  assert.deepEqual(refused(() => parse("  \n")), [{ skill_id: SKILL, path: BODY_PATH, reason: "the text is empty" }]);
  const body = "行\n".repeat(36_000) + "附录终";
  assert.equal(parse(body).skills[0]?.body, body);
});

test("SKC-03: long description/when_to_use/argument_hint are accepted (A7); empty values remain refused", () => {
  parsePluginManifest(contentManifest({ methods: [skill({ description: "说".repeat(1200), when_to_use: "用".repeat(600), argument_hint: "参".repeat(120) })] }));
  const empty = refused(() => parsePluginManifest(contentManifest({ methods: [skill({ description: "   " })] })));
  assert.deepEqual(reasons(empty), [`Skill ${SKILL} description cannot be empty`]);
});

test("SKC-03: a missing resource, or one whose size or digest differs from its declaration, is refused", () => {
  const missing = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(BODY_PATH, BODY)])));
  assert.deepEqual(missing, [{ skill_id: SKILL, path: TEMPLATE_PATH, reason: "Not found in the package" }]);
  const tampered = TEMPLATE.replace("结论", "决定");
  const digest = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(BODY_PATH, BODY), file(TEMPLATE_PATH, tampered)])));
  assert.deepEqual(digest, [{ skill_id: SKILL, path: TEMPLATE_PATH, reason: "digest does not match the declaration" }]);
  const size = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(BODY_PATH, BODY), file(TEMPLATE_PATH, `${TEMPLATE}更多`)])));
  assert.deepEqual(size, [{ skill_id: SKILL, path: TEMPLATE_PATH, reason: "size does not match the declaration" }]);
});

test("SKC-03: a file the Manifest does not declare, or a manifest.json that differs, is refused; nothing is half-read", () => {
  const extra = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())),
    file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE), file("plugin.mjs", "export default {}")])));
  assert.deepEqual(extra, [{ path: "plugin.mjs", reason: "This file is not in the declaration" }]);
  const differs = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest({ name: "另一个会议技能" }))),
    file(BODY_PATH, BODY), file(TEMPLATE_PATH, TEMPLATE)])));
  assert.deepEqual(differs, [{ path: CONTENT_PACKAGE_FILES.manifest, reason: "Does not match the package's Manifest" }]);
  // A whole list, not the first problem: a missing body and a bad digest in one package are both named.
  const both = refused(() => parseContentPackage(contentPackage(contentManifest(), [file(CONTENT_PACKAGE_FILES.manifest, JSON.stringify(contentManifest())), file(TEMPLATE_PATH, "x")])));
  assert.deepEqual(both.map(problem => [problem.path, problem.reason]), [[BODY_PATH, "Not found in the package"], [TEMPLATE_PATH, "size does not match the declaration"]]);
});

test("SKC-03: a resource outside its role's folder, or with a bad digest declaration, is refused", () => {
  const problems = refused(() => parsePluginManifest(contentManifest({ methods: [skill({ resources: [{ path: `skills/${SKILL}/assets/run.py`, role: "script", media_type: "text/x-python", bytes: 1, sha256: "XYZ" }] })] })));
  assert.deepEqual(reasons(problems), [`Skill ${SKILL} script resources must be under skills/${SKILL}/scripts/`, `Skill ${SKILL} resource digest must be a lowercase hexadecimal SHA-256`]);
});

test("SKC-03: a sandbox or other package is not read as a content package", () => {
  const problems = refused(() => parseContentPackage(contentPackage(declarationManifest() as Json)));
  assert.deepEqual(problems, [{ reason: "A content package only accepts plugins without code entrypoints" }]);
});

// ---- methods and agent.skills differ only in what they may write ---------------------------------------------------------------

test("a plugin's own Agent may not write applies_to, user_invocable or argument_hint", () => {
  const agent = { roles: [{ role_id: "writer", name: "Writer" }],
    skills: [{ skill_id: "draft", name: "Draft", summary: "Draft it", tools: ["read"], applies_to: "coding", user_invocable: false, argument_hint: "x" }] };
  const problems = refused(() => parsePluginManifest(declarationManifest({ prompts: declarationsOf([agentPrompt("writer", "")]), agent })));
  // Each problem points at the Skill, as a method's does (contract-design §4.2), not only its words.
  assert.deepEqual(problems, ["applies_to", "user_invocable", "argument_hint"].map(key => ({ skill_id: "draft", reason: `Agent skill draft cannot declare ${key}: only skills for other Agents (methods) take it` })));
  const bare = { skill_id: "draft", name: "Draft", summary: "Draft it", tools: [] };
  const twice = refused(() => parsePluginManifest(declarationManifest({ prompts: declarationsOf([agentPrompt("writer", "")]), agent: { ...agent, skills: [bare, bare] } })));
  assert.deepEqual(twice, [
    { skill_id: "draft", reason: "Agent skill draft must name the tools it uses" },
    { skill_id: "draft", reason: "Agent skill draft is declared twice" },
    { skill_id: "draft", reason: "Agent skill draft must name the tools it uses" },
  ]);
  // SKC-03 with C-3: in `agent.skills` the new fields stay optional; a plugin's own Agent writes none of them and parses.
  parsePluginManifest(declarationManifest({ prompts: declarationsOf([agentPrompt("writer", "")]), agent: { ...agent, skills: [{ skill_id: "draft", name: "Draft", summary: "Draft it", tools: ["read"] }] } }));
});

test("SKC-03 SKC-06: a plugin's own Agent Skill and a method it offers other Agents may not share one id (capability-pack contract-design §2.2)", () => {
  // A plugin's own round reads its own Skills without the catalog's three states: under a shared id it would read, as its own, a method
  // the person keeps off or manual in the catalog. So the Manifest is refused, pointing at that id.
  const agent = { roles: [{ role_id: "writer", name: "Writer" }],
    skills: [{ skill_id: "draft", name: "Draft", summary: "Draft it", tools: ["read"] }] };
  const method = { skill_id: "draft", name: "Draft", summary: "Draft it", tools: [], description: "要起草时用。", applies_to: "both" };
  const problems = refused(() => parsePluginManifest(declarationManifest({ prompts: declarationsOf([agentPrompt("writer", "")]), agent, methods: [method] })));
  assert.deepEqual(problems, [{ skill_id: "draft", reason: "Agent skill draft has the skill_id of one of methods: a Skill of the plugin's own Agent and one it offers to others cannot share it" }]);
  // Named once however often it repeats, and only the shared id: the other method is fine.
  const again = refused(() => parsePluginManifest(declarationManifest({ prompts: declarationsOf([agentPrompt("writer", "")]), agent, methods: [method, { ...method, skill_id: "outline" }] })));
  assert.deepEqual(again.map(problem => problem.skill_id), ["draft"]);
  parsePluginManifest(declarationManifest({ prompts: declarationsOf([agentPrompt("writer", "")]), agent, methods: [{ ...method, skill_id: "outline" }] }));
});

test("SKP-08 SKC-03: a method in Manifest methods must say when to pick it and which built-in Agent may", () => {
  const plain = { skill_id: "plain", name: "Plain", summary: "Plain method", tools: [] };
  const problems = refused(() => parsePluginManifest(declarationManifest({ methods: [plain] })));
  assert.deepEqual(problems, [
    { skill_id: "plain", reason: "Skill plain needs description: when to use it" },
    { skill_id: "plain", reason: "Skill plain needs applies_to: assistant, both, or a scene name a plugin declares in its Manifest (such as coding)" },
  ]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(declarationManifest({ methods: [{ ...plain, applies_to: "assistant" }] })))), ["Skill plain needs description: when to use it"]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(declarationManifest({ methods: [{ ...plain, description: "要整理时用。" }] })))), ["Skill plain needs applies_to: assistant, both, or a scene name a plugin declares in its Manifest (such as coding)"]);
  // A key outside the declaration (including retired Skill `version`) is named, and an id too long to be a folder name is refused.
  assert.deepEqual(reasons(refused(() => parsePluginManifest(declarationManifest({ methods: [{ ...plain, description: "要整理时用。", applies_to: "both", purpose: "旧写法" }] })))), ["Skill plain cannot declare \"purpose\""]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(declarationManifest({ methods: [{ ...plain, description: "要整理时用。", applies_to: "both", version: 1 }] })))), ["Skill plain cannot declare \"version\""]);
  // The key is the author's text: quoted, and cut to 200 units, as every outside key in a refusal (C-1 `quoted`).
  const long = "k".repeat(300);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(declarationManifest({ methods: [{ ...plain, description: "要整理时用。", applies_to: "both", [long]: 1 }] })))), [`Skill plain cannot declare ${JSON.stringify(`${"k".repeat(200)}…`)}`]);
  assert.deepEqual(reasons(refused(() => parsePluginManifest(declarationManifest({ methods: [{ ...plain, skill_id: "a".repeat(SKILL_LIMITS.skillIdChars + 1), description: "d", applies_to: "both" }] })))), ["Invalid skill declaration"]);
  parsePluginManifest(declarationManifest({ methods: [{ ...plain, skill_id: "a".repeat(SKILL_LIMITS.skillIdChars), description: "要整理时用。", applies_to: "both" }] }));
});

// ---- SKILL.md frontmatter -------------------------------------------------------------------------------------------------------

test("skillDeclarationFromFrontmatter turns a SKILL.md into the declaration the Manifest carries", () => {
  const markdown = [
    "---", "name: weekly-review", "version: 2", "description: 写周度复盘；当用户要周报时使用。", "when_to_use: 一周结束时",
    "tools: [find-capabilities, ask-user]        # 声明，不授予", "applies_to: both", "user_invocable: true", "argument_hint: \"<周期，可选>\"",
    "connector_categories: [project-tracker]", "license: MIT", "---", "", "# 周度复盘", "",
  ].join("\n");
  const resources = [{ path: "skills/weekly-review/references/a.md", role: "reference" as const, media_type: "text/markdown", bytes: 1, sha256: "a".repeat(64) }];
  assert.deepEqual(skillDeclarationFromFrontmatter(markdown, { resources }), {
    skill_id: "weekly-review", name: "weekly-review", summary: "写周度复盘；当用户要周报时使用。", tools: ["find-capabilities", "ask-user"],
    description: "写周度复盘；当用户要周报时使用。", when_to_use: "一周结束时", applies_to: "both", user_invocable: true, argument_hint: "<周期，可选>",
    body: "skills/weekly-review/SKILL.md", resources, connector_categories: ["project-tracker"],
  });
  assert.equal("version" in skillDeclarationFromFrontmatter(markdown, { resources }), false, "A3: Skills are versionless");
});

test("skillDeclarationFromFrontmatter keeps a plain value as the author wrote it (decision 91)", () => {
  const read = (lines: string[]) => skillDeclarationFromFrontmatter(["---", ...lines, "applies_to: both", "---", "正文"].join("\n"));
  const plain = read(["name: tips", "description: C# tips, see #12", "when_to_use: 007", "argument_hint: issue #12 # or a branch"]);
  assert.equal(plain.description, "C# tips, see #12");
  assert.equal(plain.summary, "C# tips, see #12");
  assert.equal(plain.when_to_use, "007");
  assert.equal(plain.argument_hint, "issue #12 # or a branch");
  const quoted = read(["name: quoted", "description: \"see #12\"   # a comment after the quotes", "when_to_use: '007'", "tools: [\"ask-user\"]", "connector_categories: [\"007\", c-sharp]"]);
  assert.equal(quoted.description, "see #12");
  assert.equal(quoted.when_to_use, "007");
  assert.deepEqual(quoted.connector_categories, ["007", "c-sharp"]);
  const flagged = read(["name: flagged # the id", "description: d", "user_invocable: true # shown in the / menu"]);
  assert.equal(flagged.skill_id, "flagged", "a comment after an identifier is a YAML comment");
  assert.equal(flagged.user_invocable, true);
});

test("skillDeclarationFromFrontmatter refuses what the Manifest check refuses, and values it cannot read", () => {
  const head = (lines: string[]) => ["---", ...lines, "---", "正文"].join("\n");
  assert.deepEqual(refused(() => skillDeclarationFromFrontmatter(head(["name: bad", "description: d", "applies_to: All"]))),
    [{ skill_id: "bad", path: "skills/bad/SKILL.md", reason: "Skill bad applies_to can only be assistant, both, or a scene name a plugin declares in its Manifest (such as coding)" }]);
  assert.deepEqual(reasons(refused(() => skillDeclarationFromFrontmatter(head(["description: d"])))), ["SKILL.md frontmatter needs name (the Skill id)"]);
  assert.deepEqual(reasons(refused(() => skillDeclarationFromFrontmatter(head(["name: multi", "description: |", "  two lines"])))),
    ["SKILL.md frontmatter line 3: description starts with |, which means something else in YAML (multi-line, nested or reference syntax) and is not supported here; to keep the words as written, wrap them in quotes"]);
  assert.deepEqual(reasons(refused(() => skillDeclarationFromFrontmatter(head(["name: nested", "tools:", "  - ask-user"])))),
    ["SKILL.md frontmatter line 3 must be a single-line key: value (nesting and multi-line values are not supported)"]);
  assert.deepEqual(reasons(refused(() => skillDeclarationFromFrontmatter("# 没有 frontmatter"))), ["SKILL.md must start with frontmatter enclosed in ---"]);
});

test("skillDeclarationFromFrontmatter says what it took the author's words for when they open like YAML", () => {
  const head = (summary: string) => ["---", "name: n", "description: d", "applies_to: both", `summary: ${summary}`, "---", "正文"].join("\n");
  const said = (summary: string) => reasons(refused(() => skillDeclarationFromFrontmatter(head(summary))));
  const at = "SKILL.md frontmatter line 5: summary ", quote = "to keep the words as written, wrap them in quotes";
  assert.deepEqual(said("[WIP] 计划"), [`${at}starts with [ and is read as a one-line list, but this line cannot be read as a list; ${quote}`]);
  for (const words of ["*重点* 先看", "& 其他", "{草稿} 说明", "> 引用", "| 表格"])
    assert.deepEqual(said(words), [`${at}starts with ${words[0]}, which means something else in YAML (multi-line, nested or reference syntax) and is not supported here; ${quote}`]);
  assert.deepEqual(said("\"没有收尾"), [`SKILL.md frontmatter line 5: the quoting of summary cannot be read: quotes must be paired and only a # comment may follow`]);
  // Quoted as the message says, the same words are read as written.
  assert.equal(skillDeclarationFromFrontmatter(head("\"[WIP] 计划\"")).summary, "[WIP] 计划");
});

test("SKC-03: signed local-only reasons are bounded declarations and survive content parsing", () => {
  const reason = "Requires local files and tools";
  const manifest = parsePluginManifest(contentManifest({ methods: [skill({ native_only_reason: reason })] }));
  assert.equal(manifest.methods?.[0]?.native_only_reason, reason);
  for (const value of ["", "x".repeat(513), false]) assert.ok(refused(() => parsePluginManifest(contentManifest({ methods: [skill({ native_only_reason: value })] }))).some(item => item.reason.includes("native_only_reason")));
});
