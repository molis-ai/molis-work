import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { ActionError, type ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { connectorControl } from "./fixtures/connector-control.js";
import { actionErrorResponse, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import * as coding from "@molis-ai/molis-work-plugin-coding/contract";
import { imagesManifest } from "@molis-ai/molis-work-plugin-images";
import { shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import * as shelf from "@molis-ai/molis-work-module-shelf/contract";
import * as images from "@molis-ai/molis-work-plugin-images/contract";
import * as dataset from "@molis-ai/molis-work-plugin-dataset/contract";
import * as form from "@molis-ai/molis-work-plugin-form/contract";
import * as jelly from "@molis-ai/molis-work-plugin-jelly/contract";
import * as lingguang from "@molis-ai/molis-work-plugin-lingguang/contract";
import * as pages from "@molis-ai/molis-work-plugin-pages/contract";
import * as ppt from "@molis-ai/molis-work-plugin-ppt/contract";
import * as todo from "@molis-ai/molis-work-plugin-todo/contract";

test("RAC-620: Images exposes its own public contract", () => {
  const { IMAGE_JOB_FAILURES, imageJobFailure, ...ids } = images;
  assert.deepEqual(ids, {
    IMAGES_PLUGIN_ID: "9be7b865-e8f0-45b5-9a69-56d79237ad94",
  });
  // A failed job's reason is a code from the contract's own list, never words; anything else reads as no reason.
  for (const reason of IMAGE_JOB_FAILURES) assert.equal(imageJobFailure(reason), reason);
  assert.equal(imageJobFailure("生成失败"), "");
});

test("RAC-621: Jelly exposes its own public contract", () => {
  assert.deepEqual({ ...jelly }, {
    JELLY_PLUGIN_ID: "180d8725-84a4-4575-b313-1b2bc156db5b",
  });
});

test("RAC-622: the platform no longer exports Images or Jelly contracts", async () => {
  for (const name of ["images", "jelly"]) {
    await assert.rejects(import(`@molis-ai/molis-work-contracts/modules/${name}`), {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
    });
  }
});

test("RAC-820: Form, Lingguang, PPT and Dataset each expose their own public contract (PG-111)", () => {
  assert.deepEqual({ ...form }, {
    FORM_PLUGIN_ID: "320281a5-951e-4d88-8059-982a0578e75e",
    FORM_ARTIFACT_TYPE_ID: "io.molis.work.form.questionnaire",
    FORM_ARTIFACT_SCHEMA_VERSION: 1,
    formContent: form.formContent,
    questionContent: form.questionContent,
  });
  assert.deepEqual({ ...lingguang }, {
    LINGGUANG_PLUGIN_ID: "1664eed4-14e6-4a1d-816d-0583cff24bab",
    LINGGUANG_SUMMARY_CHARS: 200,
    sparkSummaryText: lingguang.sparkSummaryText,
  });
  assert.deepEqual({ ...ppt }, {
    PPT_PLUGIN_ID: "a1be8c16-c50b-45ea-9235-3bc9a4df9e89",
    PPT_SUBJECT_KIND: "presentation",
    PPT_ARTIFACT_TYPE_ID: "io.molis.work.ppt.deck",
    PPT_ARTIFACT_SCHEMA_VERSION: 1,
    deckContent: ppt.deckContent,
    slideContent: ppt.slideContent,
  });
  assert.deepEqual({ ...dataset }, {
    DATASET_PLUGIN_ID: "2c190cf4-acdf-4090-b805-ddfbc6327da3",
    DATASET_ARTIFACT_TYPE_ID: "io.molis.work.dataset.table",
    DATASET_ARTIFACT_SCHEMA_VERSION: 1,
    DATASET_BODY_BYTES: 1_000_000,
    DATASET_TABLE_BODY_BYTES: 8_000_000,
    datasetContent: dataset.datasetContent,
    datasetSnapshot: dataset.datasetSnapshot,
  });
});

test("RAC-821: the platform no longer exports the Form, Lingguang, PPT or Dataset contracts", async () => {
  for (const name of ["form", "lingguang", "ppt", "dataset"]) {
    await assert.rejects(import(`@molis-ai/molis-work-contracts/modules/${name}`), {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
    });
  }
});

test("RAC-823: Todo and Pages each expose their own public contract (PG-111)", () => {
  const { todoSourceRef, directoryView, todoQueryView, LIST_VIEWS, VIEW_KEYS, ...todoConstants } = todo;
  // The views its directory and its page share.
  assert.deepEqual(LIST_VIEWS.filter(view => !(view in VIEW_KEYS)), []);
  assert.deepEqual([typeof directoryView, typeof todoQueryView], ["function", "function"]);
  assert.deepEqual(todoConstants, {
    TODO_PLUGIN_ID: "e09bb1cc-e709-492a-a1f8-b27ed89514c8",
    TODO_SUBJECT_KIND: "todo_item",
    REMINDER_LATE_MINUTES: 30,
    TODO_STATUSES: ["open", "doing", "waiting", "done", "cancelled"],
  });
  assert.deepEqual(todoSourceRef("todo.source.manual"), {
    plugin_id: todo.TODO_PLUGIN_ID, label_ref: { owner: todo.TODO_PLUGIN_ID, key: "todo.source.manual" },
  });
  assert.deepEqual({ ...pages }, {
    PAGES_PLUGIN_ID: "94020ba8-1177-4976-a21a-f2ee58b702e2",
    PAGES_ARTIFACT_TYPE_ID: "io.molis.work.pages.document",
    PAGES_ARTIFACT_SCHEMA_VERSION: 1,
    pagesBodyContent: pages.pagesBodyContent,
  });
});

test("RAC-824: the platform no longer exports the Todo or Pages contracts", async () => {
  for (const name of ["todo", "pages"]) {
    await assert.rejects(import(`@molis-ai/molis-work-contracts/modules/${name}`), {
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
    });
  }
});

test("RAC-825: the onboarding journey, Inbox and the continuity demo call Todo and Pages by action id and name neither plugin's contract nor package", () => {
  const root = join(import.meta.dirname, "..");
  const files = [
    ...readdirSync(join(root, "apps/local-host/src")).filter(name => name.startsWith("context-onboarding")).map(name => `apps/local-host/src/${name}`),
    ...readdirSync(join(root, "plugins/native/inbox/src")).filter(name => name.endsWith(".ts")).map(name => `plugins/native/inbox/src/${name}`),
    "modules/local-collab/tooling/continuity-demo.mts",
  ];
  assert.ok(files.length > 6, "the scan found the files it is about");
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    assert.doesNotMatch(source, /molis-work-plugin-(todo|pages)\b|molis-work-contracts\/modules\/(todo|pages)\b/, `${file} imports a Todo or Pages package or contract`);
  }
});

test("RAC-870: Coding exposes its result-document action from its own public contract", () => {
  assert.deepEqual([coding.codingResultDocument.capability_id, coding.codingResultDocument.operation],
    ["coding.results.document", "query"]);
  assert.ok(codingManifest.actions?.some(row => Object.is(row, coding.codingResultDocument)));
});

test("RAC-871: the Shelf module exposes its contract from its own public entry", () => {
  assert.deepEqual([shelf.SHELF_ADMIT_ACTION.capability_id, shelf.SHELF_ADMIT_ACTION.operation],
    ["shelf.items.admit", "command"]);
});

test("RAC-872: the platform no longer exports the Coding or Shelf contracts", async () => {
  for (const name of ["coding", "shelf"]) {
    await assert.rejects(import(`@molis-ai/molis-work-contracts/modules/${name}`), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
  }
});

test("RAC-873 Audit #10: Shelf and Images discover providers by role and import neither provider", () => {
  assert.ok(shelfManifest.permissions.some(item => item.permission === "actions:invoke"), "Shelf discovers document/preview role via actions.dependencies");
  assert.ok(imagesManifest.permissions.some(item => item.permission === "actions:delegate"), "Images discovers file-copy intake role via actions:delegate");
  const sources = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sources(join(root, entry.name)) : entry.name.endsWith(".ts") ? [readFileSync(join(root, entry.name), "utf8")] : []);
  const repository = join(dirname(fileURLToPath(import.meta.url)), "..");
  assert.ok(sources(join(repository, "modules/shelf/src")).every(text => !text.includes("molis-work-plugin-coding")), "Shelf does not import Coding");
  assert.ok(sources(join(repository, "plugins/native/images/src")).every(text => !text.includes("molis-work-module-shelf")), "Images does not import Shelf");
});

// PG-111 Feed (T-110): Feed's records, Sources, Signals and the Listener's state are Feed's; what the platform's source pull and an integration's
// adapter hand each other stays in the platform's contract.
const FEED_SUBPATHS = ["modules/feed", "modules/signals", "modules/sources", "services/listener-host"] as const;
const REPOSITORY = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourcesUnder = (root: string): Array<[string, string]> => readdirSync(root, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? sourcesUnder(join(root, entry.name)) : /\.m?ts$/u.test(entry.name) ? [[join(root, entry.name), readFileSync(join(root, entry.name), "utf8")] as [string, string]] : []);

test("RAC-1750: Feed exposes its own public contract, and its root and store entries give the same declarations (PG-111)", async () => {
  const contract = await import("@molis-ai/molis-work-plugin-feed/contract");
  const root = await import("@molis-ai/molis-work-plugin-feed");
  const store = await import("@molis-ai/molis-work-plugin-feed/store");
  assert.deepEqual(Object.keys(contract).sort(), ["FEED_CONTENT_REPLICA_ID", "FEED_ITEM_PROVIDERS", "SIGNAL_CONTENT_REPLICA_ID", "SOURCE_CONTENT_REPLICA_ID", "feedErrors", "isAccountConnectorSyncKind", "sourceDeletedAt", "sourceStuck"], "the runtime values of Feed's contract, and nothing of the store");
  assert.deepEqual([contract.FEED_CONTENT_REPLICA_ID, contract.SIGNAL_CONTENT_REPLICA_ID, contract.SOURCE_CONTENT_REPLICA_ID], ["feed_content", "signals_content", "sources_content"]);
  assert.equal(root.feedErrors, contract.feedErrors, "the Feed root gives the contract's own declaration");
  assert.deepEqual([contract.isAccountConnectorSyncKind("github"), contract.isAccountConnectorSyncKind("connector"), contract.isAccountConnectorSyncKind("public_source")], [true, true, false]);
  assert.equal(contract.sourceDeletedAt({ config: { _molis_work_lifecycle: { deleted_at: "2026-10-29T00:00:00.000Z" } } }), "2026-10-29T00:00:00.000Z");
  assert.equal(contract.sourceDeletedAt({ config: {} }), null);
  // The two declarations whose owner is the store file that raises them, not Feed: same codes and kinds as before the move.
  const codes = (declared: Record<string, (message: string, text: ActionErrorText) => ActionError>) => Object.fromEntries(Object.entries(declared).map(([reason, raise]) => {
    const error = raise("m", { key: "" });
    return [reason, [error.code, actionErrorResponse(error).status]];
  }));
  assert.deepEqual(codes(store.sourceErrors), { not_found: ["sources.not_found", 400], invalid_schedule: ["sources.invalid_schedule", 400], invalid_transition: ["sources.invalid_transition", 400] });
  assert.deepEqual(codes(store.listenerErrors), { lease_busy: ["listener.lease_busy", 400], delivery_failed: ["listener.delivery_failed", 400],
    connector_failed: ["listener.connector_failed", 400] });
});

test("RAC-1751: the platform no longer exports Feed's, Sources', Signals' or the Listener's contracts", async () => {
  for (const name of FEED_SUBPATHS) {
    await assert.rejects(import(`@molis-ai/molis-work-contracts/${name}`), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }, name);
  }
  const moved = /\bexport\s+(?:interface|type|const|function|class)\s+(Feed(?:Item|Material|Attention|Query|Commands|Event|Api|Module)\w*|IngestFeedItemInput|feedErrors|Signal(?:AdapterRef|Draft|Record|Receipt|Query|Commands|Event|Events|sApi)|Source(?:Status|SyncKind|HistoryDecision|Schedule|Record|Query|Commands|Event|Events|sApi)|sourceErrors|sourceDeletedAt|isAccountConnectorSyncKind|Listener(?:Checkpoint|RunRecord|RunReceipt|HostApi)|listenerErrors)\b/u;
  for (const [file, text] of sourcesUnder(join(REPOSITORY, "packages/contracts/src"))) {
    assert.doesNotMatch(text, moved, `${file.slice(REPOSITORY.length)} declares a Feed record`);
  }
});

/** Type errors a small caller gets from the built declarations; the test runner strips types, so they are checked here. */
function typeErrors(source: string): string[] {
  const file = fileURLToPath(new URL("./feed-contract-types.virtual.ts", import.meta.url));
  const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ["node"],
    typeRoots: [fileURLToPath(new URL("../node_modules/@types", import.meta.url))] };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...rest) => name === file ? ts.createSourceFile(file, source, rest[0], true) : read(name, ...rest);
  return ts.getPreEmitDiagnostics(ts.createProgram([file], options, host))
    .filter(diagnostic => !diagnostic.file || diagnostic.file.fileName === file)
    .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
}

test("RAC-1752: an integration's adapter and the platform's source response are the platform's: the draft is exactly the six fields an adapter fills", async () => {
  assert.deepEqual(typeErrors(`
    import type { ConnectorSignalDraft, RawEventAdapter } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
    import type { PluginSource } from "@molis-ai/molis-work-contracts/platform/plugin";
    type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
    type Draft = { kind: string; occurred_at: string | null; observed_at: string; payload: Record<string, unknown>; content_refs?: string[]; provenance: Record<string, unknown> };
    import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
    type Response = { readonly status: number; readonly body: string; readonly etag?: string; readonly last_modified?: string; readonly final_url: string; readonly content_type?: string };
    export const draft: Exact<ConnectorSignalDraft, Draft> = true;
    export const adapted: Exact<ReturnType<RawEventAdapter["toSignalDraft"]>, Draft> = true;
    export const identity: Exact<RawEventAdapter["adapter"], { plugin_id: string }> = true;
    export const bound: Exact<Awaited<ReturnType<PluginSource>>["signal_adapter"], RawEventAdapter> = true;
    export const response: Exact<Awaited<ReturnType<NonNullable<ConnectorCallControl["request"]>>>, Response> = true;
  `), []);
  // The SDK's own adapter fills exactly those fields (the receive chain's tests use an adapter written by hand).
  const manifest = { plugin_uuid: "3a8ac5b5-fb2c-4c8b-b3ca-e6249182eb2e" } as Parameters<typeof pollingSource>[0]["manifest"];
  const source = pollingSource({ manifest, createProvider: () => ({ type: "fixture",
    async health() { return { ok: true, status: "connected", message: "ok" }; },
    async sync() { return { ok: true, mode: "live", items: [
      { externalId: "untimed", title: "no timestamp", summary: "" },
      { externalId: "timed", title: "update", summary: "", sourceUpdatedAt: "2026-10-29T00:00:00.000Z" },
    ], cursor: null }; },
  }) });
  const binding = await source({ source_id: "s", config: {}, has_account: false, connection_id: null, credential_ref: null });
  const reply = await binding.connector_driver.poll({ cursor: null }, connectorControl());
  assert.ok(reply.ok);
  const drafts = reply.events.map(event => binding.signal_adapter.toSignalDraft(event, { project_id: "p", source_id: "s" }));
  assert.deepEqual(drafts.map(event => event.occurred_at), [null, "2026-10-29T00:00:00.000Z"]);
  assert.ok(drafts[0]!.observed_at && drafts[0]!.observed_at === drafts[1]!.observed_at);
  const draft = binding.signal_adapter.toSignalDraft({ provider_dedupe_id: "e1", occurred_at: "2026-10-29T00:00:00.000Z", observed_at: "2026-10-29T00:00:01.000Z",
    payload: { kind: "mail", title: "t" } } as unknown as Parameters<typeof binding.signal_adapter.toSignalDraft>[0], { project_id: "p", source_id: "s" });
  assert.deepEqual(Object.keys(draft).sort(), ["content_refs", "kind", "observed_at", "occurred_at", "payload", "provenance"]);
  assert.deepEqual(binding.signal_adapter.adapter, { plugin_id: "3a8ac5b5-fb2c-4c8b-b3ca-e6249182eb2e" });
});

test("RAC-1753: what the RSS integration refuses, YouTube channels included (folded in by 44B), is refused in its own names, 400, through the real normalizers", async () => {
  const rss = await import("@molis-ai/molis-work-integration-catalog");
  const refusal = (run: () => unknown) => {
    try { run(); } catch (error) { assert.ok(error instanceof ActionError, "an ActionError"); const { status, body } = actionErrorResponse(error); return [body.code, status, body.text_key]; }
    return assert.fail("expected a refusal");
  };
  assert.deepEqual(refusal(() => rss.normalizeCustomRssFeedUrl("https://Feeds.Corp./rss")), ["rss.custom_url_invalid", 400, "rss.error.address-invalid"]);
  assert.equal(rss.normalizeCustomRssFeedUrl("https://feeds.corp.example/rss"), "https://feeds.corp.example/rss");
  assert.deepEqual(refusal(() => rss.normalizeCustomRssFeedUrl("http://127.0.0.1/feed.xml")), ["rss.custom_url_invalid", 400, "rss.error.address-invalid"]);
  assert.deepEqual(refusal(() => rss.normalizeCustomRssFeedUrl(`https://example.com/${"a".repeat(rss.CUSTOM_RSS_MAX_URL_LENGTH)}`)), ["rss.custom_url_invalid", 400, "rss.error.address-too-long"]);
  assert.deepEqual(refusal(() => rss.normalizeCustomRssFeedUrl("https://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv")), ["rss.use_youtube_channel", 400, "rss.error.use-channel"]);
  assert.equal(rss.normalizeCustomRssFeedUrl("https://www.reddit.com/r/news/.rss"), "https://www.reddit.com/r/news/.rss");
  assert.deepEqual(refusal(() => rss.normalizeYouTubeChannelId("not a channel")), ["youtube.channel_invalid", 400, "rss.error.channel-invalid"]);
  const declared = (holder: Record<string, unknown>, name: string) => Object.keys(holder[name] as object).sort();
  assert.deepEqual(declared(rss, "rssErrors"), ["custom_url_invalid", "use_youtube_channel"]);
  assert.deepEqual(declared(rss, "youtubeErrors"), ["channel_invalid"]);
});

test("RAC-1754: the Host, the integrations and the Runtime name no Feed contract, or Feed package", () => {
  const roots = ["apps/local-host/src", "horizontal/models/src", "horizontal/sessions/src", "horizontal/assistant/src", "plugins/official-integrations/catalog/src", "packages/plugin-runtime/src", "packages/plugin-sdk/src", "packages/contracts/src"];
  const naming: string[] = [];
  for (const root of roots) for (const [file, text] of sourcesUnder(join(REPOSITORY, root))) {
    const where = file.slice(REPOSITORY.length + 1);
    for (const name of FEED_SUBPATHS) assert.ok(!text.includes(`molis-work-contracts/${name}"`) && !text.includes(`../${name}.js"`), `${where} names ${name}`);
    if (text.includes("@molis-ai/molis-work-plugin-feed")) naming.push(where);
  }
  assert.deepEqual(naming, []);
});
