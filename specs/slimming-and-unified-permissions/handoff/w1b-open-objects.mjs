#!/usr/bin/env node
// W1-b M-AP (contract-identity-design §4): drop `additionalProperties: false` and `closedObjectSchema` everywhere Work owns the text.
// Run from the repository root. Safe to run again: every step only changes what is still there.
// Untouched: vendor/, specs/archive/, horizontal/account/src/upstream/ (synced from the Auth repository), tooling/gates/api/ (regenerated).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
const SKIP = /^(?:vendor\/|specs\/archive\/|horizontal\/account\/src\/upstream\/|tooling\/gates\/api\/)|\/dist\//;
const CODE = /\.(?:ts|mts|cts|js|mjs|cjs|json)$/;
const changed = new Set();
// The one closed contract kept: a kit report that carries any field it does not declare (a body, a credential, an endpoint, a path) is
// voided whole, so those never reach the catalog page (S-kit-catalog, C-02). It closes its own objects; nothing else does.
const KEEP_CLOSED = new Set(["packages/contracts/src/platform/kit-report.ts"]);
const edit = (file, change) => {
  const before = readFileSync(file, "utf8"), after = change(before);
  if (after !== before) { writeFileSync(file, after); changed.add(file); }
};

// 1. The literal, in code and JSON. A whole line that holds only it goes; otherwise it leaves with one neighbouring comma.
const LITERAL = String.raw`["']?additionalProperties["']?\s*:\s*false(?:\s+as\s+const)?`;
const DROP = [
  new RegExp(String.raw`^[ \t]*${LITERAL}[ \t]*,?[ \t]*\r?\n`, "gm"),
  new RegExp(String.raw`,[ \t]*${LITERAL}(?=[ \t]*[}\n\r])`, "g"),
  new RegExp(String.raw`${LITERAL}[ \t]*,[ \t]*`, "g"),
  new RegExp(String.raw`,[ \t]*${LITERAL}`, "g"),
  new RegExp(String.raw`(\r?\n[ \t]*)${LITERAL}[ \t]*(?=\})`, "g"),
];
const files = git("grep", "-l", "-E", "additionalProperties[\"']?[[:space:]]*:[[:space:]]*false", "--", ".").split("\n")
  .filter(file => file && !SKIP.test(file) && CODE.test(file) && !KEEP_CLOSED.has(file));
for (const file of files) edit(file, text => DROP.reduce((value, pattern) => value.replace(pattern, (_match, lead) => typeof lead === "string" ? lead : ""), text)
  .replace(/,[ \t]+(\r?\n)/g, ",$1"));

// 2. The contracts' helper keeps its job (literal types for `inputSchemaFor`) under a plain name.
if (existsSync("packages/contracts/src/platform/closed-object-schema.ts")) {
  git("mv", "packages/contracts/src/platform/closed-object-schema.ts", "packages/contracts/src/platform/object-schema.ts");
}
for (const file of git("grep", "-l", "-E", "closedObjectSchema|closed-object-schema", "--", ".").split("\n").filter(f => f && !SKIP.test(f) && CODE.test(f))) {
  edit(file, text => text.replaceAll("closed-object-schema.js", "object-schema.js").replace(/\bclosedObjectSchema\b/g, "objectSchema"));
}
edit("packages/contracts/src/platform/object-schema.ts", text => text.replace(
  "/**\n * A closed object schema that keeps its literals,",
  "/**\n * An object schema that keeps its literals,"));

edit("packages/contracts/src/platform/kit-report.ts", text => text.replace('import { objectSchema as object } from "./object-schema.js";',
  'import { objectSchema } from "./object-schema.js";\n/** Closed on purpose (S-kit-catalog, C-02): one undeclared field voids the reporter\'s whole answer. */\n' +
  'const object: typeof objectSchema = (properties, required) => ({ ...objectSchema(properties, required), additionalProperties: false }) as never;'));

// 3. The checks that required a closed object, and the one place that forced it. Each replacement is exact.
const exact = [
  ["packages/plugin-sdk/src/action-schemas.ts", "/** A closed action object. Passing", "/** An action object. Passing"],
  ["packages/plugin-sdk/src/sandbox-schema.ts", ' || shape.additionalProperties !== false) {\n      fail("invalid_schema", "Objects require properties and additionalProperties:false");',
    ') {\n      fail("invalid_schema", "Objects require properties");'],
  ["horizontal/plugin-studio/src/agent-authoring.ts", "\n    result.additionalProperties = false;", ""],
  ["packages/design-system/src/plugin-components.ts", "item?.type !== 'object' || item.additionalProperties !== false || ", "item?.type !== 'object' || "],
  // A delegated or adopted action still names every field it takes: a map or an explicitly open object is not stripped by the action service.
  ["packages/plugin-sdk/src/action-delegation-declarations.ts", 'schema.additionalProperties !== false', 'schema.additionalProperties !== undefined'],
  ["packages/plugin-sdk/src/adopts-declaration.ts", 'schema.additionalProperties !== false', 'schema.additionalProperties !== undefined'],
  ["packages/contracts/src/platform/ui-text.ts", " * `additionalProperties: false` is what refuses an output that names its own `owner`. A sandboxed plugin's action output can use it too.",
    " * An output that names its own `owner` is refused where the platform binds it (`tryOwnedTextRef`). A sandboxed plugin's action output can use it too."],
  // This row only checked the closed-object requirement removed above.
  ["tests/settings-contract.test.ts", '    ["schema", { type: "object", properties: {}, required: [], additionalProperties: true }, /additionalProperties:false/u],\n', ""],
  ["packages/plugin-sdk/src/demo-seed-declarations.ts", " || schema.additionalProperties !== false) problems.push(\"demo_seed 输入必须是封闭的空对象\")",
    " || schema.additionalProperties !== undefined) problems.push(\"demo_seed 输入必须是空对象\")"],
  // Comparing two schemas: an object is open now, so an extra or missing key on either side decides nothing; `required` and the types do.
  ["packages/kernel/src/action-schema.ts",
    "    if (target.additionalProperties === false && (source.additionalProperties !== false || Object.keys(sourceProps).some(k => !(k in targetProps)))) return false;\n", ""],
  ["packages/kernel/src/action-schema.ts",
    "      if (key in sourceProps) {\n        if (!isRecord(shape) || !isRecord(sourceProps[key]) || !actionSchemaAccepts(shape, sourceProps[key])) return false;\n      } else if (source.additionalProperties !== false) return false;",
    "      if (key in sourceProps && (!isRecord(shape) || !isRecord(sourceProps[key]) || !actionSchemaAccepts(shape, sourceProps[key]))) return false;"],
];
for (const [file, from, to] of exact) edit(file, text => text.replace(from, to));

const left = git("grep", "-n", "-E", "additionalProperties[\"']?[[:space:]]*:[[:space:]]*false|additionalProperties !== false|closedObjectSchema", "--", ".")
  .split("\n").filter(line => line && !SKIP.test(line) && !KEEP_CLOSED.has(line.split(":")[0]));
console.log(`w1b: ${changed.size} files changed; ${left.length} mentions left`);
for (const line of left) console.log(`  left: ${line.slice(0, 200)}`);
