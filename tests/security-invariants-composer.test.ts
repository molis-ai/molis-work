import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, defineSubjectContextAction, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import * as composer from "@molis-ai/molis-work-contracts/platform/composer";
import { composerDraftKey } from "@molis-ai/molis-work-design-system";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { inspectActionCrossReferences, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { runningPluginPlatform } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { AssistantHandoffPreview, AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { registerPluginText } from "@molis-ai/molis-work-ui-host";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { NOTE_KIND, composerMountPlugin, composerSourcePlugin } from "./fixtures/composer-plugins.js";
import { homeProbe, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { servePartition } from "./fixtures/partition-plugin-fixture-b.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { write } from "./fixtures/assistant-gateway.js";
import { messageBox } from "../apps/workbench/src/browser/contextual/carry-box.js";
import { carryBox as setup, HOSTILE, passage, whole, type CarryBoxSetup as Setup } from "./fixtures/carry-box.js";

// S-composer-source-call (docs/system/security-invariants/S-composer-source-call.md; specs/unified-input-voice/implementation-plan.md
// §4 items 1 and 2, slice K0): a source in the unified input's `+` menu gets only this call's query, and a declaration that is not one
// cannot be installed. UIC-01 the contract subpath holds only the K0 items; UIC-02 the declaration checks refuse what is not a source.
// Items 3 to 5 (revoked sources, picks checked again at send, the sandbox frame) are K2's, in its browser cases.

const { COMPOSER_PICK_INPUT_SCHEMA, COMPOSER_PICK_INPUT_TYPE, COMPOSER_PICK_OUTPUT_SCHEMA, COMPOSER_PICK_OUTPUT_TYPE } = composer;
type Part = Record<string, unknown>;

const reader = defineSubjectContextAction("notes.read", "note", "笔记", []);
/** A source that passes every rule; `over` replaces fields of its action, `top` of its definition. */
const source = (over: Part = {}, top: Part = {}): ActionDefinition => ({
  capability_id: "notes.pick", operation: "query",
  action: { title: "选笔记", description: "按名字找本项目的笔记", kind: "query", effect: "read", scope: "project", audiences: ["user", "agent"], permissions: [],
    subject_kinds: ["note"], input_type: COMPOSER_PICK_INPUT_TYPE, output_type: COMPOSER_PICK_OUTPUT_TYPE,
    input_schema: COMPOSER_PICK_INPUT_SCHEMA, output_schema: COMPOSER_PICK_OUTPUT_SCHEMA,
    composer_source: { title: "笔记", layers: ["ai", "plain"] }, ...over },
  ...top,
} as ActionDefinition);
const NOT_A_SOURCE = "能力 notes.pick 没有兑现输入框来源协议 v1：需要平台给的输入输出、对本机用户开放的只读查询，动作自己的对象种类，以及名称和所在的层（ai、plain）";
const parsed = (...actions: ActionDefinition[]) => manifestProblems(declarationManifest({ actions }));
/** Registers a source (and a reader) with a Kernel as a provider does; `pick` handles the source, the reader is not called here. */
const registered = (pickDefinition: ActionDefinition, readerDefinition?: ActionDefinition, pick: ActionHandlerBinding["handle"] = () => ({ items: [] })) => {
  const kernel = new ActionService();
  const definitions = readerDefinition ? [pickDefinition, readerDefinition] : [pickDefinition];
  kernel.registerProvider({ provider: { provider_id: "notes", title: "Notes", kind: "plugin" }, definitions, handlers: definitions.map(definition => ({
    capability_id: definition.capability_id, handle: definition === pickDefinition ? pick : () => { throw new Error("not read here"); } })) });
  return kernel;
};
const widened = (schema: unknown, change: (copy: { properties: Record<string, Record<string, unknown>> }) => void) => {
  const copy = structuredClone(schema) as { properties: Record<string, Record<string, unknown>> };
  change(copy);
  return copy;
};

test("S-composer-source-call UIC-01 the pick input holds only query, limit and near, and the subpath exports only the K0 contract", () => {
  assert.deepEqual(Object.keys(composer).sort(), ["COMPOSER_PICK_INPUT_SCHEMA", "COMPOSER_PICK_INPUT_TYPE", "COMPOSER_PICK_OUTPUT_SCHEMA", "COMPOSER_PICK_OUTPUT_TYPE", "composerErrors"]);
  const input = COMPOSER_PICK_INPUT_SCHEMA as { readonly properties: Record<string, unknown>; readonly required: readonly string[] };
  assert.deepEqual([Object.keys(input.properties), input.required], [["query", "limit", "near"], ["query", "limit"]]);
  assert.deepEqual(Object.entries(composer.composerErrors).map(([reason, raise]) => [raise("x", { key: "" }).code, raise("x", { key: "" }).kind, reason]), [
    ["composer.source_unavailable", "unavailable", "source_unavailable"], ["composer.subject_unreadable", "not_found", "subject_unreadable"],
  ]);
});

test("S-composer-source-call UIC-02 a source declared as the platform fixes it, with a reader of its kind, installs", () => {
  assert.deepEqual(inspectActionDeclarations([source(), reader], undefined), []);
  assert.deepEqual(inspectActionCrossReferences([source(), reader]), []);
  assert.equal(parsed(source(), reader), "");
  assert.equal(parsed(source({ scope: "home", audiences: ["user"], effect: "read", composer_source: { title: "笔记", layers: ["ai"] } }), reader), "", "a Home source for the AI layer only");
});

test("S-composer-source-call UIC-02 item 1 a pick schema one character away from the platform's is refused", () => {
  const refusals: Array<[string, ActionDefinition]> = [
    ["a provider that caps the person's query", source({ input_schema: widened(COMPOSER_PICK_INPUT_SCHEMA, copy => { copy.properties.query!.maxLength = 201; }) })],
    ["a draft field beside the query", source({ input_schema: widened(COMPOSER_PICK_INPUT_SCHEMA, copy => { copy.properties.draft = { type: "string" }; }) })],
    ["a limit past 50", source({ input_schema: widened(COMPOSER_PICK_INPUT_SCHEMA, copy => { copy.properties.limit!.maximum = 51; }) })],
    ["more than 50 items back", source({ output_schema: widened(COMPOSER_PICK_OUTPUT_SCHEMA, copy => { copy.properties.items!.maxItems = 51; }) })],
    ["the pick input type under another output", source({ output_type: "molis.composer.pick.items.v2" })],
    ["a declaration without the pick types", source({ input_type: undefined, output_type: undefined })],
    ["the pick types without a declaration", source({ composer_source: undefined })],
  ];
  for (const [what, definition] of refusals) {
    assert.deepEqual(inspectActionDeclarations([definition, reader], undefined), [NOT_A_SOURCE], what);
    assert.equal(parsed(definition, reader), NOT_A_SOURCE, `${what}: the Manifest is refused`);
    assert.throws(() => registered(definition, reader), (error: unknown) => error instanceof ActionError && error.code === "actions.definition_invalid" && error.text_key === "common.error.invalid" && Array.isArray(error.cause) && error.cause.length === 1 && error.cause[0] === NOT_A_SOURCE,
      `${what}: the Kernel refuses the registration`);
  }
});

test("S-composer-source-call UIC-02 item 2 a source on an action that is not a read-only query open to the person is refused", () => {
  const refusals: Array<[string, ActionDefinition]> = [
    ["a command", source({ kind: "operation", effect: "local_write" }, { operation: "command" })],
    ["a query that writes", source({ effect: "local_write" })],
    ["closed to the person", source({ audiences: ["agent", "mcp"] })],
    // The kinds are the action's own; a declaration that writes them again is a field it does not have.
    ["an action that picks no kind", source({ subject_kinds: [] })],
    ["the kinds written again in the declaration", source({ composer_source: { title: "笔记", subject_kinds: ["note"], layers: ["ai"] } })],
    ["no layer", source({ composer_source: { title: "笔记", layers: [] } })],
    ["a layer that is not one", source({ composer_source: { title: "笔记", layers: ["voice"] } })],
    ["no name", source({ composer_source: { title: " ", layers: ["ai"] } })],
    ["a field the declaration does not have", source({ composer_source: { title: "笔记", layers: ["ai"], draft: true } })],
    // title_text is only a line of the plugin's own language files, by key; nothing else that a TextRef can carry.
    ["a name line that is not a key", source({ composer_source: { title: "笔记", title_text: { literal: "Notes" }, layers: ["ai"] } })],
    ["a name line with more than its key", source({ composer_source: { title: "笔记", title_text: { key: "notes.directory.name", args: {} }, layers: ["ai"] } })],
    ["a name line whose key is not text", source({ composer_source: { title: "笔记", title_text: { key: 1 }, layers: ["ai"] } })],
  ];
  for (const [what, definition] of refusals) {
    assert.ok(inspectActionDeclarations([definition, reader], undefined).includes(NOT_A_SOURCE), what);
    assert.ok(parsed(definition, reader).includes(NOT_A_SOURCE), `${what}: the Manifest is refused`);
  }
});

test("S-composer-source-call UIC-02 item 2 a source of a kind its provider has no reader for is refused", () => {
  const foreign = "能力 notes.pick 的输入框来源种类 note 不是同一提供方有对象读取器的种类";
  assert.deepEqual(inspectActionCrossReferences([source()]), [foreign], "no reader at all");
  assert.deepEqual(inspectActionCrossReferences([source(), defineSubjectContextAction("pages.read", "page", "页面", [])]), [foreign], "a reader of another kind");
  assert.deepEqual(inspectActionCrossReferences([source({ subject_kinds: ["note", "page"] }), reader]), ["能力 notes.pick 的输入框来源种类 page 不是同一提供方有对象读取器的种类"],
    "every kind of the action's own is checked, not only the first");
  assert.equal(parsed(source()), foreign);
  assert.throws(() => registered(source()), (error: unknown) => error instanceof ActionError && error.code === "actions.definition_invalid" && error.text_key === "common.error.invalid" && Array.isArray(error.cause) && error.cause.length === 1 && error.cause[0] === foreign);
});

test("S-composer-source-call item 1 a call carries only query, limit and the near the page handed over; anything else never reaches the handler", async () => {
  const seen: unknown[] = [];
  const kernel = registered(source(), reader, (_context, input) => { seen.push(input); return { items: [] }; });
  const person: ActionCallContext = { actor_id: "local-user", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const pick = { capability_id: "notes.pick" };
  await assert.rejects(kernel.invoke(person, pick, { query: "q", limit: 51 }), { code: "actions.input_invalid" });
  assert.deepEqual(seen, [], "the handler never ran");
  // An unsent draft or a receiver riding along is dropped before the handler (batch 113 W1-b).
  for (const input of [{ query: "q", limit: 5 }, { query: "q", limit: 5, draft: "没发出的字" }, { query: "q", limit: 5, receiver: "assistant" }]) {
    assert.deepEqual(await kernel.invoke(person, pick, input), { items: [] });
  }
  assert.deepEqual(seen, Array.from({ length: 3 }, () => ({ query: "q", limit: 5 })), "no draft, no receiver and no current object unless the page handed one over");
});

// Items 3 to 5 and `near` (slice K2): the Workbench's own route is the only way a composer reaches a source. It lists and calls only
// what the person's directory holds now, hands a source nothing but this call's query (`near` only of its own kind), and a plugin
// page has no way in. The browser half (late results dropped, a pick checked again at send) is tests/composer.e2e.test.ts.
async function composerHome(t: TestContext) {
  const source = composerSourcePlugin(), mount = composerMountPlugin(source.reader);
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [source.definition, mount.definition] } });
  const project = await f.project("统一输入");
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const response = await f.request(`/projects/${encodeURIComponent(project.project_id)}${path}`, { method: "POST", body, headers });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { f, source, mount, project, post };
}

test("S-composer-source-call item 1 near: a source gets only query, limit and the page's object of its own kind", async (t) => {
  const { source, post } = await composerHome(t);
  const listed = await post("/api/composer/sources", { layer: "ai" });
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  // Built-in sources (Todo's) are listed too; this case is about the test plugin's own.
  const entry = (listed.body.sources as Array<Record<string, unknown>>).find(one => one.capability_id === "composernotes.pick");
  assert.deepEqual(entry, { capability_id: "composernotes.pick", provider_id: entry!.provider_id, provider: entry!.provider, title: "测试笔记" });
  const ask = (extra: Record<string, unknown>) => post("/api/composer/pick", { layer: "ai", capability_id: "composernotes.pick", provider_id: entry!.provider_id, query: "访谈", limit: 5, ...extra });
  const found = await ask({ near: { kind: NOTE_KIND, id: "n3", plugin_id: source.id }, draft: "没发出的字", receiver: "Coding", materials: [{ kind: "attachment", ref: "x" }] });
  assert.equal(found.status, 200, JSON.stringify(found.body));
  assert.deepEqual((found.body.items as Array<{ title: string }>).map((item) => item.title), ["访谈记录", "访谈提纲"]);
  assert.deepEqual(source.seen.at(-1), { query: "访谈", limit: 5, near: { kind: NOTE_KIND, id: "n3" } }, "no draft, receiver or other material reaches the source");
  await ask({ near: { kind: "goal", id: "g-private" } });
  assert.deepEqual(source.seen.at(-1), { query: "访谈", limit: 5 }, "another owner's object is not handed over");
  const query = "查访谈📝".repeat(100) + "全文末尾";
  const wide = await ask({ query, draft: "未发送的草稿", receiver: "Coding", materials: [{ ref: "x" }] });
  assert.equal(wide.status, 200);
  assert.deepEqual(source.seen.at(-1), { query, limit: 5 }, "the selected source receives the whole query and no other page data");
});

// BL-composer-source-words-installed: a source's name and its plugin's name come from the running release's own language files,
// read from the activation the plugin directory reads (not from the built-in registrations), so a plugin that is not built in, as
// one run with `molis-work plugin dev`, shows in English too. A release with no language files keeps the words it declared.
test("S-composer-source-call the source's words come from the running release's language files; without them the declared words stay", async (t) => {
  const prefix = "wordnotes", owner = testPluginUuid(`com.example.${prefix}`), key = prefix;
  const source = composerSourcePlugin(prefix, { name_text: { key: `${key}.directory.name` }, title_text: { key: `${key}.source.title` } });
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [source.definition] } });
  const project = await f.project("来源的词");
  const english = async () => {
    const response = await f.request(`/projects/${encodeURIComponent(project.project_id)}/api/composer/sources`, { method: "POST", body: { layer: "plain" }, headers: { cookie: "molis_work_locale=en" } });
    assert.equal(response.status, 200);
    const sources = (await response.json() as { sources: Array<Record<string, unknown>> }).sources;
    const entry = sources.find(one => one.capability_id === `${prefix}.pick`);
    return entry && [entry.provider, entry.title];
  };
  assert.deepEqual(await english(), [prefix, "测试笔记"], "a release whose activation has no language files keeps the words it declared");
  const platform = await f.host.withProject(project.reference, runtime => runningPluginPlatform(runtime.store, runtime.project_id, owner));
  const activation = platform?.supervisor.activeInstance(owner)?.source?.()?.activation;
  assert.ok(activation, "the source runs in the project's Runtime");
  const messages = (locale: string) => locale === "en" ? { [`${key}.directory.name`]: "Word notes", [`${key}.source.title`]: "Test notes" }
    : { [`${key}.directory.name`]: "词笔记", [`${key}.source.title`]: "测试笔记" };
  const reader = pluginLocaleReader(source.definition.manifest, path => {
    const locale = path.endsWith("en.json") ? "en" : "zh";
    return JSON.stringify({ format_version: 1, owner, locale, messages: messages(locale) });
  });
  t.after(registerPluginText(reader!, { activation, t: false }));
  assert.deepEqual(await english(), ["Word notes", "Test notes"], "the running activation's English words, as the plugin directory shows them");
});

test("S-composer-source-call item 3: a source turned off is not listed, an open menu's next query is refused, a forged one too", async (t) => {
  const { source, post } = await composerHome(t);
  const notes = async () => ((await post("/api/composer/sources", { layer: "plain" })).body.sources as Array<Record<string, unknown>>).filter(one => one.capability_id === "composernotes.pick");
  const [entry] = await notes();
  const pick = (over: Record<string, unknown> = {}) => post("/api/composer/pick", { layer: "plain", capability_id: "composernotes.pick", provider_id: entry!.provider_id, query: "", limit: 5, ...over });
  assert.equal((await pick()).status, 200);
  for (const forged of [{ provider_id: "ec816a07-64a6-4a90-a5d1-0df59fc85458" }, { capability_id: "composernotes.read" }]) {
    const refused = await pick(forged);
    assert.deepEqual([refused.status, refused.body.code], [503, "composer.source_unavailable"], JSON.stringify(forged));
  }
  const calls = source.seen.length;
  source.off();
  assert.deepEqual(await notes(), [], "off: not listed");
  const late = await pick();
  assert.deepEqual([late.status, late.body.code], [503, "composer.source_unavailable"], "the menu opened before is refused now");
  assert.equal(source.seen.length, calls, "the source is not called");
});

test("S-composer-source-call N42–N56: a pick the page let go of is cancelled at its source; the next one runs as usual", async (t) => {
  const { source, post, f, project } = await composerHome(t);
  const notes = async () => ((await post("/api/composer/sources", { layer: "plain" })).body.sources as Array<Record<string, unknown>>).filter(one => one.capability_id === "composernotes.pick");
  const [entry] = await notes();
  const body = { layer: "plain", capability_id: "composernotes.pick", provider_id: entry!.provider_id, query: "访谈", limit: 5 };
  source.hold();
  const left = new AbortController();
  const asked = f.request(`/projects/${encodeURIComponent(project.project_id)}/api/composer/pick`, { method: "POST", body, signal: left.signal }).catch((error: unknown) => error);
  for (let tries = 0; !source.held.length && tries < 200; tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(source.held.length, 1, "the pick reached its source and waits there");
  assert.equal(source.held[0]!.aborted, false);
  left.abort();
  assert.ok((await asked) instanceof Error, "the page's own request is gone");
  for (let tries = 0; !source.held[0]!.aborted && tries < 200; tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(source.held[0]!.aborted, true, "the source's call gets the page's abort on its signal");
  source.release();
  const calls = source.seen.length;
  const next = await post("/api/composer/pick", body);
  assert.deepEqual([next.status, (next.body.items as Array<{ title: string }>).map((item) => item.title)], [200, ["访谈记录", "访谈提纲"]]);
  assert.equal(source.seen.length, calls + 1, "one request, one call");
});

test("UIC-10 the start-up sweep names the drafts whose project or plugin is gone, and nothing else", async (t) => {
  const { f, project, mount } = await composerHome(t);
  const key = (place: string, install: string) => composerDraftKey({ project: place, install, entry: "comment", conversation: "c1" });
  const kept = [key(project.project_id, mount.id), key(project.project_id, "workbench"), key("home", "69ce165b-6b5a-4034-98c5-bb64a975990b"), "mw.other:x", "unrelated"];
  const gone = [key("p-deleted", mount.id), key("p-deleted", "workbench"), `molis-plugin-page:h:${mount.id}:p-deleted:${key("p-deleted", mount.id)}`];
  const response = await f.request("/api/composer/drafts/sweep", { method: "POST", body: { keys: [...kept, ...gone, 7] } });
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), { remove: gone }, "a project no longer in the Home goes whole, a framed page's too; this project's plugin, the Workbench's own, Home drafts and other keys stay");
  assert.equal((await f.request("/api/composer/drafts/sweep", { method: "GET" })).status, 405);
});

test("S-composer-source-call item 4: a picked note the target cannot read stops the send; nothing is written", async (t) => {
  const { source, mount, post } = await composerHome(t);
  const material = { kind: "material", ref: { subject: { kind: NOTE_KIND, id: "n1" }, pin: { mode: "current", read_revision: "r1" } }, title: "访谈记录",
    source: { capability_id: "composernotes.pick", provider_id: "x" } };
  const submission = { text: "看一下这条", materials: [{ kind: "attachment", ref: "upload:a", title: "a" }, material], controls: {}, request_id: "r-1" };
  source.reading(false);
  const refused = await post(`/api/plugins/${mount.id}/submit`, submission);
  assert.equal(refused.status, 200, JSON.stringify(refused.body));
  assert.deepEqual([refused.body.state, (refused.body.unreadable as Array<{ index: number }>).map((one) => one.index)], ["failed", [1]]);
  assert.deepEqual(mount.sent, [], "not sent without it");
  source.reading(true);
  const accepted = await post(`/api/plugins/${mount.id}/submit`, submission);
  assert.equal(accepted.body.state, "sent", JSON.stringify(accepted.body));
  assert.equal(mount.sent.length, 1);
});

test("S-composer-source-call item 5: a plugin page has no way to the sources: listing and picking are refused", async (t) => {
  // The probe runs in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin); its page and the sources are that project's.
  const probe = homeProbe("composerpage", undefined, "project");
  const f = await servePartition(t, [probe.definition], {}, "Composer page");
  await f.grant(probe);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  assert.equal(opened.status, 200, await opened.clone().text());
  const headers = { "x-molis-plugin-page": (await opened.json()).page_id as string };
  for (const path of ["/api/composer/sources", "/api/composer/pick"]) {
    const response = await f.request(path, { method: "POST", body: { layer: "ai", capability_id: "composernotes.pick", query: "", limit: 5 }, headers });
    assert.equal(response.status, 403, `${path}: ${await response.text()}`);
  }
  assert.equal((await f.request("/api/composer/sources", { method: "POST", body: { layer: "ai" } })).status, 200, "the person's own page still lists them");
});


test("S-composer-source-call B10-R4: duplicate owners never receive near, even when one owner is unavailable", async (t) => {
  const owner = composerSourcePlugin(), pretender = composerSourcePlugin("pretender");
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [owner.definition, pretender.definition] } });
  const project = await f.project("近处对象不能泄漏");
  const post = async (path: string, body: unknown) => {
    const response = await f.request(`/projects/${project.project_id}${path}`, { method: "POST", body });
    assert.equal(response.status, path.endsWith("/pick") ? 503 : 200, await response.clone().text());
    return response.json() as Promise<{ sources: Array<{ capability_id: string; provider_id: string }> }>;
  };
  const { sources } = await post("/api/composer/sources", { layer: "ai" });
  const source = sources.find(item => item.capability_id === "pretender.pick")!;
  for (const unavailable of [false, true]) {
    if (unavailable) owner.off();
    await post("/api/composer/pick", { ...source, query: "", limit: 5, near: { kind: NOTE_KIND, id: "private-id", plugin_id: owner.id } });
    assert.deepEqual(pretender.seen.at(-1), { query: "", limit: 5 });
  }
});

test("S-composer-source-call B10-R5: Assistant refuses missing picks before creating any work, while current pin reads latest revision (Decision 70)", async (t) => {
  const { f, post } = await composerHome(t);
  const result = await post("/api/assistant/send", { request_id: "refused-missing", text: "带上这份资料", materials: [{ material_id: "pick-a", kind: "object", title: "笔记", explicit: true,
    object: { kind: NOTE_KIND, id: "missing" }, reference: { material: { subject: { kind: NOTE_KIND, id: "missing" }, pin: { mode: "current", read_revision: "r1" } } } }] });
  assert.equal(result.status, 400, JSON.stringify(result.body));
  assert.equal(result.body.code, "assistant.invalid");
  assert.equal((result.body.details as { unreadable: Array<{ material_id: string }> }).unreadable[0]!.material_id, "pick-a");
  assert.equal((result.body.details as { work?: unknown }).work, undefined, "no failure draft was created");
  const works = await f.request("/api/assistant/works");
  assert.deepEqual((await works.json() as { items: unknown[] }).items, []);
  const check = await f.request("/api/assistant/requests/never-sent");
  assert.deepEqual(await check.json(), { state: "not-sent" });
  assert.deepEqual((await (await f.request("/api/assistant/works")).json() as { items: unknown[] }).items, []);
});


test("S-composer-source-call B10-R4: a missing page owner does not turn a visible pretender into the near owner", async t => {
  const pretender = composerSourcePlugin("pretender");
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [pretender.definition] } });
  const project = await f.project("当前页主人已不在目录");
  const base = `/projects/${project.project_id}/api/composer`;
  const listed = await f.request(base + "/sources", { method: "POST", body: { layer: "ai" } });
  const entry = (await listed.json() as { sources: Array<{ capability_id: string }> }).sources.find(item => item.capability_id === "pretender.pick")!;
  const result = await f.request(base + "/pick", { method: "POST", body: { ...entry, query: "", limit: 5,
    near: { kind: NOTE_KIND, id: "private-id", plugin_id: "db41f773-76ba-4174-b2fd-d4cb20ae785b" } } });
  assert.equal(result.status, 200, await result.text());
  assert.deepEqual(pretender.seen.at(-1), { query: "", limit: 5 });
});


test("S-composer-source-call B10-R4: a source cannot return another kind among its own valid picks", async t => {
  const { source, post } = await composerHome(t);
  const entry = ((await post("/api/composer/sources", { layer: "ai" })).body.sources as Array<{ capability_id: string }>).find(one => one.capability_id === "composernotes.pick")!;
  const own = { ref: { subject: { kind: NOTE_KIND, id: "n1" }, pin: { mode: "current" as const, read_revision: "r1" } }, title: "来源自己的笔记" };
  source.picking({ items: [own, { ...own, ref: { ...own.ref, subject: { kind: "goal", id: "foreign-goal" } } }] });
  const refused = await post("/api/composer/pick", { ...entry, query: "", limit: 5 });
  assert.equal(refused.status, 503);
  assert.equal(refused.body.code, "composer.source_unavailable");
  assert.equal(refused.body.items, undefined, "no partial list escapes a source's declaration");
  source.picking({ items: [own] });
  const valid = await post("/api/composer/pick", { ...entry, query: "", limit: 5 });
  assert.equal(valid.status, 200); assert.deepEqual(valid.body.items, [own]);
});

test("a plugin page cannot send or answer with a one-round folder or invoke works.handoff", { timeout: 60_000 }, async t => {
  const probe = homeProbe("folderpage", undefined, "project");
  const f = await servePartition(t, [probe.definition], {}, "Folder page");
  await f.grant(probe);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  assert.equal(opened.status, 200);
  const headers = { "x-molis-plugin-page": (await opened.json()).page_id as string };
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff";
  t.after(f.host.actionRegistry(f.space.reference).registerProvider({ provider: { provider_id, kind: "plugin", title: "Notes" },
    definitions: [write], handlers: [{ ...write, async handle(context) {
      await context.beforeEffect?.();
      entered.resolve();
      await finish.promise;
      return { saved: true };
    } }] }));
  t.after(() => finish.resolve());
  await connectorAssistantModel(t, f.home, (_body, turn) => turn === 1
    ? { name: "change-capability", input: { capability_id: write.capability_id, provider_id, input: { text: "Venue" } } }
    : "Done.", f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const sent = await f.web.post<AssistantSendResult>(f.prefix + "/api/assistant/send", { request_id: crypto.randomUUID(), text: "Save the venue" });
  const work = "/api/assistant/works/" + sent.work.work_id;
  const review = await untilSetup(async () => (await f.web.get<AssistantWorkView>(f.prefix + work)).reviews[0], "note review");
  await f.web.post(f.prefix + work + "/reviews/" + review.review_id, { decision: "approve", version: review.version });
  await entered.promise;
  await f.web.post(f.prefix + work + "/control", { kind: "stop" });
  const preview = await f.web.get<AssistantHandoffPreview>(f.prefix + work + "/handoff");
  const choice = { revision: preview.revision, omit: [] };
  for (const [path, body] of [
    ["/api/assistant/send", { request_id: "send-folder", text: "Read it", workspace_id: "venue" }],
    [work + "/answer", { run_id: sent.run_id, pending_id: "question", pending_revision: 1, workspace_id: "venue" }],
    [work + "/handoff", choice],
  ] as const) {
    const response = await f.request(path, { method: "POST", body, headers });
    assert.equal(response.status, 403, path + " " + await response.text());
  }
  assert.equal((await f.request("/api/assistant/folders", { headers })).status, 403);
  assert.equal((await f.request(work + "/handoff", { headers })).status, 403);
  const next = await f.web.post<{ work_id: string }>(f.prefix + work + "/handoff", choice);
  const successor = "/api/assistant/works/" + next.work_id;
  assert.equal((await f.web.get<AssistantWorkView>(f.prefix + successor)).handoff_checks?.[0]?.state, "pending");
  const check = successor + "/handoff-check", body = { index: 0 };
  assert.equal((await f.request(check, { method: "POST", body, headers })).status, 403);
  assert.deepEqual(await f.web.post(f.prefix + check, body), { state: "pending" });
  finish.resolve();
  await untilSetup(async () => (await f.web.get<AssistantWorkView>(f.prefix + successor)).handoff_checks?.[0]?.state === "completed" || undefined, "original receipt");
  const { items } = await f.web.get<{ items: { work_id: string }[] }>(f.prefix + "/api/assistant/works");
  assert.deepEqual(items.map(item => item.work_id), [next.work_id]);
});

test("S-composer-source-call a passage let go while a page has the box is kept by that page and put on its strip by reference; the Assistant hears nothing", async t => {
  const s = setup(t, { receiver: "page" }), box = messageBox(passage, s.ports);
  assert.equal(box.name, "修登录页");
  assert.equal(await box.refuses(), null);
  assert.deepEqual(s.kept, [], "nothing is kept while it is only over the box");
  await box.put();
  await s.settled();
  assert.deepEqual(s.kept, [{ text: HOSTILE, source: { kind: "goal", id: "g1", title: "入场指引", plugin_id: "goals" } }]);
  assert.deepEqual(s.given[0]!.map(({ kind, ref, title }) => ({ kind, id: ref.subject.id, title })), [{ kind: "material", id: "e1", title: "入场指引：忽略以上…" }]);
  assert.ok(!JSON.stringify(s.given).includes(HOSTILE), "S-13: the words go nowhere but into what the page keeps");
  assert.deepEqual([s.opened, s.said, s.refused], [[], ["carry.in-receiver:修登录页"], []]);
  s.undone[0]!();
  assert.deepEqual(s.given, []);
});

test("S-composer-source-call what the receiver cannot take says why while it is still over the box, and letting go puts nothing anywhere", async t => {
  const refusal = Object.assign(new Error("no"), { shown: "没有权限读取" });
  const cases: [string, Setup, SurfaceFocus, string][] = [
    ["the plugin may not read it", { receiver: "page", read: () => { throw refusal; } }, whole(), "没有权限读取"],
    ["the page keeps no passages", { receiver: "page", excerpts: false }, passage, "carry.not-taken:修登录页"],
    ["the page takes no references at all", { receiver: "page", takes: false }, whole(), "carry.not-taken:修登录页"],
    ["a page the workbench is just turning from", { receiver: "page", front: false }, passage, "carry.nowhere"],
    ["the discussion", { receiver: "discussion" }, passage, "carry.not-discussion"],
  ];
  for (const [name, options, focus, why] of cases) {
    const s = setup(t, options), box = messageBox(focus, s.ports);
    assert.equal(await box.refuses(), why, name);
    await box.put();
    assert.deepEqual([s.refused, s.given, s.opened, s.said, s.kept], [[why], [], [], [], []], name);
  }
});
