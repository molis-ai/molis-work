import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import ts from "typescript";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pagePack } from "./fixtures/page-text.js";

import { PluginHostExecutor } from "@molis-ai/molis-work-app-local-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ShelfSnapshot } from "@molis-ai/molis-work-module-shelf/contract";
import * as shelfModule from "@molis-ai/molis-work-module-shelf";
import * as cogniaPlugin from "@molis-ai/molis-work-plugin-cognia";
import * as imagesPlugin from "@molis-ai/molis-work-plugin-images";
import * as jellyPlugin from "@molis-ai/molis-work-plugin-jelly";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import * as shelfPlugin from "@molis-ai/molis-work-module-shelf/surface";
import type { ShelfActionPorts } from "@molis-ai/molis-work-module-shelf/surface";

// specs/archive/repository-anti-corruption W3-02-F: Shelf, Jelly, Cognia and Images lose their route-error mappers and their error classes, and so do the Host's
// material errors (Jelly's source and material readers, the text extractor). Their failures are ActionErrors whose codes the owners declare
// (`defineErrorCodes`); the Host's edge answers every one through the SDK, so the status comes from the failure's kind and the same platform code gets the
// same status at all four plugins.
//
// What each part proves, and what it did on the merge-base (origin/main with W3-02-A):
//   1. the declarations exist and every owner code has the status its deleted mapper or its class gave it (PARITY: the tables below were made by running the
//      three mappers over every owner code, and by reading the `status` argument of every `new XError(...)` site, on the merge-base; the few codes whose
//      status moves are listed in CHANGED; this fails there only because the declarations do not exist yet);
//   2. each owner code, raised through a real Host edge, answers that status with the one body { error, code, details? } (same reason);
//   3. a platform code answers the same status at all four edges (FAILS on the merge-base: the mappers disagreed, and most gave 400);
//   4. a body that is too large answers 413 and one that is not JSON 400, a failure with no code of ours 500 `actions.execution_failed`, except Images, whose
//      edge keeps its own code (`images.internal`) with the shared generic sentence; Images used to answer its own codes for the body (FAILS there);
//   5. the failed Shelf job still comes back with the shelf beside the error (Jelly's streamed model errors went with its model in batch 112-2)
//      (a model download is asked for by code, its size from the details) with the status of the kind (FAILS there: 400);
//   6. nothing of the old shape is left: no error class, no mapper, no `mapError`, no `readBody`, no owner code raised without its declaration, and no bare
//      `new Error(` for a caller's mistake in the owners' server sources.

const REPOSITORY = join(dirname(fileURLToPath(import.meta.url)), "..");

type Owner = "shelf" | "jelly" | "cognia" | "images";
type Raiser = (message: string, text?: { key: string }, details?: Record<string, unknown>) => ActionError;

interface OwnerSpec {
  /** The module that holds `<owner>Errors`. */
  readonly holder: Record<string, unknown>;
  /** The status of each owner code, by reason: what the code answered on the merge-base, unless CHANGED says otherwise. */
  readonly status: Readonly<Record<string, number>>;
}

const SPECS: Readonly<Record<Owner, OwnerSpec>> = {
  shelf: { holder: shelfModule, status: {
    busy: 400, cancelled: 400, conflict: 409, empty_file: 400, empty_selection: 400, extraction_unavailable: 400, forbidden: 403, hash_changed: 400,
    image_unsupported: 400, invalid: 400, invalid_file: 400, item_not_found: 404, job_failed: 400, materials_unusable: 400, missing_output: 400,
    no_ocr: 400, no_text: 400, not_found: 404, not_result: 400, not_text: 400, origin_changed: 400, path_invalid: 400, recipe_unavailable: 409,
    source_conflict: 400, sync_unavailable: 503, too_large: 400, unavailable: 400,
  } },
  jelly: { holder: jellyPlugin, status: {
    conflict: 409, corrupt: 500, invalid: 400, not_found: 404,
  } },
  cognia: { holder: cogniaPlugin, status: {
    cancelled: 499, conflict: 409, directory_unavailable: 503, invalid: 400, model_invalid: 502, not_found: 404, too_large: 413,
  } },
  images: { holder: imagesPlugin, status: {
    // address_person_only: only the person changes a saved address (user decision 108; batch 113 P3).
    address_person_only: 403, busy: 429, cancelled: 409, closed: 503, connection_changed: 409, connection_pending: 409, internal: 500, invalid: 400, invalid_image: 502,
    invalid_url: 400, key_required: 409, no_image: 502, not_found: 404, request_conflict: 409,
    running: 409, sync_busy: 503,
  } },
};

/**
 * The codes whose status is not the one the merge-base gave them, as "<owner>.<reason>": [before, after] (a code that was raised with two statuses lists the
 * one it loses). Every one is an expected change in the PR text. The rest of SPECS equals the merge-base.
 */
const CHANGED: Readonly<Record<string, readonly [number, number]>> = {
  "jelly.not_found": [400, 404], "shelf.not_found": [400, 404], "images.key_required": [400, 409],
};

const declarationsOf = (owner: Owner): Readonly<Record<string, Raiser>> | undefined => SPECS[owner].holder[`${owner}Errors`] as Readonly<Record<string, Raiser>> | undefined;

/** What each platform code answers, from its kind: the same at every edge. The mappers gave most of these 400. */
const PLATFORM: ReadonlyArray<readonly [string, number]> = [
  ["actions.input_invalid", 400], ["actions.forbidden", 403], ["actions.scope_mismatch", 403], ["actions.owner_mismatch", 403], ["actions.plugin_disabled", 403],
  ["actions.missing", 404], ["actions.subject_changed", 409], ["actions.binding_changed", 409], ["actions.provider_changed", 409], ["actions.input_too_large", 413],
  ["actions.cancelled", 499], ["actions.execution_failed", 500], ["actions.connection_required", 503], ["actions.unredeemed", 503],
];

/** The shared words the Host's edge gives a refusal that names none of its own: the dictionary sentence of its code or, for an owner's code, of its status. */
const words = (key: string): string => {
  const message = pagePack("workbench", "zh").messages[key];
  assert.ok(typeof message === "string", key);
  return message;
};
const STATUS_WORDS: Readonly<Record<number, string>> = {
  400: "common.error.invalid", 403: "common.error.forbidden", 404: "common.error.not-found", 409: "common.error.conflict", 413: "common.error.too-large",
  429: "common.error.rate-limited", 499: "common.error.cancelled", 502: "common.error.upstream", 503: "common.error.unavailable", 500: "common.error.internal",
};
const PLATFORM_WORDS: Readonly<Record<string, string>> = {
  "actions.input_invalid": "common.error.invalid", "actions.forbidden": "common.error.forbidden", "actions.scope_mismatch": "common.error.forbidden",
  "actions.owner_mismatch": "common.error.forbidden", "actions.plugin_disabled": "common.error.plugin-disabled", "actions.missing": "common.error.not-found",
  "actions.subject_changed": "common.error.conflict", "actions.binding_changed": "common.error.conflict", "actions.provider_changed": "common.error.conflict",
  "actions.input_too_large": "common.error.too-large", "actions.cancelled": "common.error.cancelled", "actions.execution_failed": "common.error.internal",
  "actions.connection_required": "common.error.connection-required", "actions.unredeemed": "common.error.unavailable",
};

/** What a plugin's own refusal with these platform codes reads as: its kind's sentence (the platform says more only for its own). */
const PLUGIN_WORDS: Readonly<Record<string, string>> = { "actions.plugin_disabled": "common.error.forbidden", "actions.connection_required": "common.error.unavailable" };

// ---- a loopback server around one Host edge, failing with whatever the test sets ---------------------------------------------------------------------------
interface Answer { readonly status: number; readonly body: Record<string, unknown>; readonly text: string }

async function failingEdge(owner: EdgeOwner, t: TestContext) {
  if (owner === "cognia") return failingCogniaRuntime(t);
  if (owner === "images") return failingMigratedRuntime(owner, t);
  return failingShelfRuntime(t);
}

/** Shelf S3: the shelf's routes are its Home instance's, so its failures cross the actual Runtime action and route too. */
async function failingShelfRuntime(t: TestContext) {
  let failure: unknown;
  const methods = [t.mock.method(shelfModule.ShelfService.prototype, "seedSample", async () => { throw failure; }),
    t.mock.method(shelfModule.ShelfService.prototype, "runJob", async () => { throw failure; })];
  const f = await serveHomeRuntime(t);
  // A route of the plugin whose handler calls one action first, so the failure comes out of the action and goes through the edge.
  const root = "/api/platform/shelf/sample";
  const send = async (verb: string, path: string, payload?: string): Promise<Answer> => {
    const response = await f.request(path, { method: verb, raw: payload });
    const text = await response.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* a streamed answer is read through `text` */ }
    return { status: response.status, text, body };
  };
  return {
    fail: (error: unknown) => { failure = error; return send("POST", root, "{}"); },
    rawBody: (payload: string) => send("POST", root, payload), send,
    setFailure(error: unknown) { failure = error; },
    close: async () => { for (const method of methods) method.mock.restore(); },
  };
}

/** W5-01-IMGPORT-03: migrated errors cross their actual Runtime action and route (including ExtensionHost IPC round-trip). */
function failPluginAction(t: TestContext, pluginUuid: string, capabilityId: string, getFailure: () => unknown) {
  const origStart = PluginHostExecutor.prototype.start;
  return t.mock.method(PluginHostExecutor.prototype, "start", async function (this: PluginHostExecutor, definition: Parameters<PluginHostExecutor["start"]>[0], context: Parameters<PluginHostExecutor["start"]>[1]) {
    if (definition.manifest.plugin_uuid !== pluginUuid) return origStart.call(this, definition, context);
    const result = await origStart.call(this, definition, context);
    if (!result.contribution.actions) return result;
    return {
      ...result,
      contribution: {
        ...result.contribution,
        actions: result.contribution.actions.map(action => action.capability_id === capabilityId
          ? { ...action, async handle(...args: Parameters<typeof action.handle>) { const failure = getFailure(); if (failure !== undefined) throw failure; return action.handle(...args); } }
          : action),
      },
    };
  });
}

async function failingMigratedRuntime(_owner: "images", t: TestContext) {
  let failure: unknown;
  const method = failPluginAction(t, imagesPlugin.imagesManifest.plugin_uuid, imagesPlugin.imagesActions.start.capability_id, () => failure);
  const f = await serveHomeRuntime(t, { completeText: async () => { throw failure; } });
  const root = `/projects/${(await f.project("图片错误回归", [builtinPluginUuid("images")])).project_id}/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94/jobs`;
  const input = { request_id: "error-parity", connection_id: "chosen", prompt: "画" };
  const send = async (verb: string, path: string, payload?: string): Promise<Answer> => {
    const response = await f.request(path, { method: verb, raw: payload });
    const text = await response.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* NDJSON is asserted through text. */ }
    return { status: response.status, text, body };
  };
  return {
    fail: (error: unknown) => { failure = error; return send("POST", root, JSON.stringify(input)); },
    rawBody: (payload: string) => send("POST", root, payload), send,
    setFailure(error: unknown) { failure = error; },
    close: async () => { method.mock.restore(); },
  };
}

/** RAC-40: error parity traverses Cognia's actual Runtime and SDK route binding, in the personal space it is added to (batch 108). */
async function failingCogniaRuntime(t: TestContext) {
  let failure: unknown;
  const method = failPluginAction(t, cogniaPlugin.cogniaManifest.plugin_uuid, cogniaPlugin.cogniaActions.createDomain.capability_id, () => failure);
  const f = await serveHomeRuntime(t), space = await f.personal([builtinPluginUuid("cognia")]), root = `/projects/${space.project_id}/api/plugins/1057ecf4-58a6-4c70-9d49-8f55c16483f6/library/domains`;
  const send = async (method: string, path: string, payload?: string): Promise<Answer> => {
    const response = await f.request(path, { method, raw: payload });
    const text = await response.text(); return { status: response.status, text, body: JSON.parse(text) as Record<string, unknown> };
  };
  return {
    fail: (error: unknown) => { failure = error; return send("POST", root, JSON.stringify({ name: "领域" })); },
    rawBody: (payload: string) => send("POST", root, payload), send,
    setFailure(error: unknown) { failure = error; },
    close: async () => { method.mock.restore(); },
  };
}

const OWNERS: readonly Owner[] = ["shelf", "jelly", "cognia", "images"];
/** The owners with HTTP routes of their own. Jelly has none since batch 112-2: its page calls its actions, whose edge answers its codes. */
type EdgeOwner = Exclude<Owner, "jelly">;
const EDGE_OWNERS: readonly EdgeOwner[] = ["shelf", "cognia", "images"];

// ---- 1. declarations and parity -----------------------------------------------------------------------------------------------------------------------------
test("each owner declares its codes, every one <owner>.<reason> with the kind that gives it the status it answered before", () => {
  for (const owner of OWNERS) {
    const declared = declarationsOf(owner);
    assert.ok(declared, `${owner}Errors is exported (Shelf's from the Shelf module, the others from their plugins)`);
    const spec = SPECS[owner];
    assert.deepEqual(Object.keys(declared).sort(), Object.keys(spec.status).sort(), `${owner}Errors declares exactly the codes ${owner} raises`);
    for (const [reason, status] of Object.entries(spec.status)) {
      const error = declared[reason]!(`${owner} ${reason}`, undefined, { n: 1 });
      assert.ok(error instanceof ActionError, `${owner}Errors.${reason} raises an ActionError`);
      assert.deepEqual([error.code, error.message, error.details, actionHttpStatus(error)], [`${owner}.${reason}`, `${owner} ${reason}`, { n: 1 }, status], `${owner}.${reason}`);
    }
  }
  for (const key of Object.keys(CHANGED)) {
    const [owner, reason] = [key.split(".")[0] as Owner, key.split(".")[1]!];
    assert.equal(SPECS[owner].status[reason], CHANGED[key]![1], `${key} is listed at its new status`);
  }
});

// ---- 2. every owner code through the real edge ----------------------------------------------------------------------------------------------------------------
test("every owner code answers, through the Host's real edge, its status with the one body { error, code, details }", async t => {
  for (const owner of EDGE_OWNERS) {
    const declared = declarationsOf(owner);
    assert.ok(declared, `${owner}Errors is exported`);
    const edge = await failingEdge(owner, t);
    try {
      for (const [reason, status] of Object.entries(SPECS[owner].status)) {
        const answer = await edge.fail(declared[reason]!(`${owner} ${reason}`, undefined, { n: 1 }));
        assert.equal(answer.status, status, `${owner}.${reason}`);
        assert.equal(answer.body.code, `${owner}.${reason}`, `${owner}.${reason} keeps its code`);
        // The raise's message ("shelf busy") is for developers: the person reads the sentence the dictionary gives that status.
        assert.equal(answer.body.error, words(STATUS_WORDS[status]!), `${owner}.${reason} is read in the shared words, not its message`);
        assert.deepEqual(answer.body.details, { n: 1 }, `${owner}.${reason} keeps its details`);
      }
    } finally { await edge.close(); }
  }
});

// ---- 3. a platform code answers the same everywhere -------------------------------------------------------------------------------------------------------------
test("a platform code answers the status of its kind at every owner's edge", async t => {
  const disagreements: string[] = [];
  for (const owner of EDGE_OWNERS) {
    const edge = await failingEdge(owner, t);
    try {
      for (const [code, status] of PLATFORM) {
        const answer = await edge.fail(new ActionError(code, `平台 ${code}`, { text_key: "" }));
        // 104-2 SEC: an owner's own refusal reads as its kind, never the platform's sentence for its code (Shelf too: its own refusals pass
        // its door like any plugin's; a refusal it passes on from the platform keeps the platform's words).
        const key = PLUGIN_WORDS[code] ?? PLATFORM_WORDS[code]!;
        if (answer.status !== status || answer.body.code !== code || answer.body.error !== words(key)) disagreements.push(`${owner}: ${code} answered ${answer.status} ${String(answer.body.code)} "${String(answer.body.error)}", not ${status} ${key}`);
      }
    } finally { await edge.close(); }
  }
  assert.deepEqual(disagreements, []);
});

// ---- 4. the body, and a failure that is not ours -----------------------------------------------------------------------------------------------------------------
test("a body that is not JSON answers 400 with a code, at every owner's edge", async t => {
  for (const owner of EDGE_OWNERS) {
    const edge = await failingEdge(owner, t);
    try {
      const answer = await edge.rawBody("{");
      assert.deepEqual([answer.status, answer.body.code], [400, "actions.input_invalid"], owner);
      assert.equal(typeof answer.body.error, "string");
    } finally { await edge.close(); }
  }
});

test("Images reads its body with the shared reader: too large is 413 actions.input_too_large, a JSON that is not an object is images.invalid", async t => {
  const edge = await failingEdge("images", t);
  try {
    const large = await edge.rawBody(JSON.stringify({ prompt: "a".repeat(170_000) }));
    assert.deepEqual([large.status, large.body.code, large.body.details], [413, "actions.input_too_large", { max_bytes: 160_000 }]);
    for (const text of ["[]", "null", "7"]) {
      const answer = await edge.rawBody(text);
      assert.deepEqual([answer.status, answer.body.code, answer.body.text_key], [400, "images.invalid", "common.error.invalid"], text);
      assert.equal(answer.body.error, pagePack("workbench", "zh").messages["common.error.invalid"], text);
    }
  } finally { await edge.close(); }
});

test("unknown failures use the shared generic sentence and Images keeps its own code", async t => {
  for (const owner of ["shelf", "cognia"] as const) {
    const edge = await failingEdge(owner, t);
    try {
      for (const error of [new Error("没有码的失败"), Object.assign(new Error("系统错误"), { code: "ENOENT" })]) {
        const answer = await edge.fail(error);
        // BL-404 + Ruling A6 / C-02: unknown failures hide the raw exception behind the Host's generic sentence.
        assert.deepEqual([answer.status, answer.body.code, answer.body.error], [500, "actions.execution_failed", "这次没能完成，请稍后再试。"], owner);
        assert.ok(!JSON.stringify(answer.body).includes(error.message), `${owner} does not expose the raw exception`);
      }
    } finally { await edge.close(); }
  }
  const images = await failingEdge("images", t);
  try {
    const failure = new Error("SQLITE_CORRUPT: /secret/path");
    const answer = await images.fail(failure);
    assert.deepEqual([answer.status, answer.body.code, answer.body.text_key], [500, "images.internal", "common.error.internal"]);
    assert.equal(answer.body.error, pagePack("workbench", "zh").messages["common.error.internal"]);
    assert.ok(!answer.text.includes(failure.message), "the unexpected failure of Images does not show its message");
  } finally { await images.close(); }
});

// ---- 5. the two answers that carry more than the error ------------------------------------------------------------------------------------------------------------
test("a failed Shelf job comes back with the shelf beside the error, and the status of the failure's kind", async t => {
  const shelfErrors = declarationsOf("shelf");
  assert.ok(shelfErrors, "shelfErrors is exported");
  const edge = await failingEdge("shelf", t);
  try {
    const cases: Array<[unknown, number, string]> = [
      [new ActionError("actions.model_required", "No usable text model", { text_key: "common.error.model-required" }), 503, "actions.model_required"],
      [shelfErrors.no_text("No PDF text", { key: "shelf.use.no-text" }), 400, "shelf.no_text"],
      [new ActionError("actions.plugin_disabled", "此项目未启用该插件", { text_key: "" }), 403, "actions.plugin_disabled"],
    ];
    for (const [error, status, code] of cases) {
      edge.setFailure(error);
      const answer = await edge.send("POST", "/api/platform/shelf/jobs", JSON.stringify({ recipe: "extract_text", item_id: "item-1" }));
      // The shelf comes back as it is (the first-run sample on it), beside the error.
      assert.deepEqual([answer.status, answer.body.code, Array.isArray((answer.body.snapshot as { materials?: unknown } | undefined)?.materials)], [status, code, true], code);
      assert.equal(typeof answer.body.error, "string");
    }
  } finally { await edge.close(); }
});

test("the Shelf subject and file readers answer a code that ends in .not_found for a copy that is gone: the placement service reads that as the object being deleted", async () => {
  // horizontal/placement/src/index.ts decides "原对象已删除" (state `missing`, a row that can be cleaned up) with `code.endsWith(".not_found")`; a reader code
  // that ends in anything else (`shelf.item_not_found`) is shown as an unavailable object that cannot be cleaned up. FAILS before the fix: the readers raised item_not_found.
  const ports: Pick<ShelfActionPorts, "snapshot" | "readFile"> = {
    snapshot: () => ({ materials: [], results: [], clipboard: [], running_jobs: [] }) as Partial<ShelfSnapshot> as ShelfSnapshot,
    readFile: () => assert.fail("the file is not read for a copy that is not there"),
  };
  const handlers = shelfPlugin.createShelfActionHandlers(ports as ShelfActionPorts);
  const caller = {} as never;
  const gone: Array<[string, unknown]> = [["shelf.subject.read", { subject_id: "item-gone" }], ["shelf.files.content", { subject: { kind: "shelf_item", id: "item-gone" } }]];
  for (const [capability, input] of gone) {
    const handler = handlers.find(binding => binding.capability_id === capability);
    assert.ok(handler, `${capability} has a handler`);
    const failure = await Promise.resolve().then(() => handler.handle(caller, input)).then(() => undefined, (error: unknown) => error);
    assert.ok(failure instanceof ActionError, `${capability} fails with an ActionError`);
    assert.deepEqual([failure.code, failure.text_key, actionHttpStatus(failure)], ["shelf.not_found", "shelf.snapshot.this-material-is-no-longer", 404], capability);
    assert.ok(failure.code.endsWith(".not_found"), `${capability}: ${failure.code} is read by the placement service as the object being gone`);
  }
});

// ---- 6. nothing of the old shape is left ----------------------------------------------------------------------------------------------------------------
function sourceFiles(directory: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (name === "node_modules" || name === "dist") continue;
    if (statSync(path).isDirectory()) found.push(...sourceFiles(path));
    else if (/\.(ts|mts)$/u.test(name) && !name.endsWith(".d.ts")) found.push(path);
  }
  return found;
}
const read = (path: string): string => readFileSync(join(REPOSITORY, path), "utf8");

/** The owners' server-side sources: their plugin, module and the Host files that serve them (the browser programs, strings inside `*client*.ts` or typed files under `src/browser/`, are not read). */
function ownerSources(): string[] {
  const hostFiles = ["apps/local-host/src", "horizontal/materials/src"].flatMap(directory => readdirSync(join(REPOSITORY, directory))
    .filter(name => /^(?:shelf|jelly|cognia|images|material)-.*\.ts$/u.test(name)).map(name => `${directory}/${name}`));
  return [...["modules/shelf/src", "plugins/native/jelly/src", "plugins/native/cognia/src", "plugins/native/images/src"]
    .flatMap(directory => sourceFiles(join(REPOSITORY, directory)).map(path => relative(REPOSITORY, path))).filter(path => !/client/u.test(path.split("/").at(-1)!) && !/^(?:plugins\/native\/[^/]+\/src|modules\/shelf\/src\/surface)\/browser\//u.test(path)), ...hostFiles];
}

// RAC-143: only standalone plugin browser programs can be omitted from the server error-model checks.
test("RAC-143 excluded plugin browser files stay outside the actual server TypeScript program, including transitive imports and exports", () => {
  for (const owner of OWNERS) {
    // Shelf's page code sits in its Module since 44B (src/surface/browser/); the plugins keep theirs in src/browser/.
    const root = owner === "shelf" ? join(REPOSITORY, "modules/shelf") : join(REPOSITORY, "plugins/native", owner);
    const browser = owner === "shelf" ? "src/surface/browser/" : "src/browser/";
    const browserFiles = sourceFiles(join(root, "src")).filter(path => relative(root, path).startsWith(browser));
    if (!browserFiles.length) continue;
    const configPath = join(root, "tsconfig.json");
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    assert.equal(config.error, undefined, `${owner} config is readable`);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, undefined, configPath);
    assert.deepEqual(parsed.errors, [], `${owner} config parses with its real extends and exclude`);
    const roots = new Set(parsed.fileNames);
    for (const file of browserFiles) assert.ok(!roots.has(file), `${file} is excluded from the server's root files`);
    const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
    const loaded = new Set(program.getSourceFiles().map(file => file.fileName));
    for (const file of browserFiles) assert.ok(!loaded.has(file), `${file} cannot enter server code through a transitive import or export`);
  }
});

test("no error class, no route-error mapper, no mapError and no readBody is left in the owners' sources", () => {
  const removed = ["JellyError", "CogniaError", "ImagesError", "ShelfError", "isShelfError", "JellySourceError", "JellyMaterialError", "MaterialExtractionError",
    "shelfRouteErrorResponse", "jellyRouteErrorResponse", "cogniaRouteErrorResponse"];
  const everywhere = ["apps", "packages", "plugins", "modules", "horizontal", "server"].flatMap(directory => sourceFiles(join(REPOSITORY, directory))).map(path => relative(REPOSITORY, path));
  for (const path of everywhere) {
    const text = read(path);
    for (const name of removed) assert.ok(!new RegExp(`\\b${name}\\b`, "u").test(text), `${path} still mentions ${name}`);
  }
  for (const path of ["modules/shelf/src/surface/route-handlers.ts", "plugins/native/images/src/routes.ts"]) {
    const text = read(path);
    assert.ok(!/\bmapError\b/u.test(text), `${path} passes no mapError: the dispatcher answers through the SDK`);
    assert.ok(!/\breadBody\b/u.test(text), `${path} reads its body with the shared reader`);
  }
  assert.ok(!/class \w+ extends \w*Error\b/u.test(ownerSources().map(read).join("\n")), "the owners' sources declare no error class");
});

test("an owner's code is raised through its declaration, never as a literal ActionError", () => {
  for (const path of ownerSources()) {
    const text = read(path);
    for (const match of text.matchAll(/new ActionError\(\s*"((?:shelf|jelly|cognia|images|material)(?:\.[a-z_]+)+)"/gu)) assert.fail(`${path} raises ${match[1]} as a literal ActionError`);
  }
});

test("a caller's mistake in the owners' server sources has a code: the bare new Error( that is left are the programming mistakes", () => {
  // Wiring and lookup mistakes of the code itself (a surface that does not exist, a route without its binding, a plugin started without its output service,
  // a runner identity) stay uncoded and are 500.
  const kept = [
    "modules/shelf/src/surface/plugin.ts", "modules/shelf/src/surface/routes.ts", "modules/shelf/src/surface/settings-ui.ts", "modules/shelf/src/surface/ui.ts", "modules/shelf/src/surface/prompts.ts",
    "plugins/native/jelly/src/ui.ts", "plugins/native/images/src/ui.ts", "plugins/native/images/src/store.ts",
    "horizontal/materials/src/material-source-reader.ts",
  ];
  for (const path of ownerSources()) {
    const matches = [...read(path).matchAll(/new (?:Error|TypeError|RangeError)\(/gu)];
    if (!matches.length) continue;
    assert.ok(kept.includes(path), `${path} has ${matches.length} bare new Error( : a caller's mistake there would answer 500 (raise the owner's invalid)`);
  }
});
