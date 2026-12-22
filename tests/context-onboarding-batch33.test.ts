import { adoptNewProject } from "./fixtures/arrangement.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { contextFileSkip } from "@molis-ai/molis-work-contracts/services/materials";
import {
  classifyContextModelFailure,
  MolisWorkLocalHost,
  startContextJourney,
  waitContextJourney,
  withConnectorConnections,
} from "@molis-ai/molis-work-app-local-host";
import { runWithMolisWorkHome, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { serveTestHost } from "./fixtures/test-home.js";

interface JourneyRefView {
  label: string;
  path: string;
  recognized_by_content?: boolean;
  used_in_summary?: boolean;
  adopted?: boolean;
  duplicate_of?: string;
}

interface JourneySourceView {
  kind: string;
  selected: boolean;
  path?: string;
  staged_digests?: Record<string, string>;
  references?: JourneyRefView[];
  reused_references?: JourneyRefView[];
  metadata?: {
    files: Array<{ path: string }>;
    skipped: number;
    skipped_reasons?: { ignored: number; secret: number; unreadable: number };
    ignored_rules?: string[];
  };
}

interface JourneyStateView {
  id: string;
  phase: string;
  error: string | null;
  failure_kind?: string | null;
  project_id: string;
  /** Where the summary document opens, in the plugin that keeps documents (contract-design §2.5); before batch 44 a Pages document id. */
  summary_open: { surface: string; id: string } | null;
  take_result?: { open: { item_id: string; title: string } | null; materials: number; of: number };
  sources: JourneySourceView[];
  summary: { title: string; body: string; references: JourneyRefView[] } | null;
  takers?: Array<{ plugin_id: string; name: string }>;
}

async function setupOnboardingHttp(
  t: TestContext,
  answer: (bodyText: string) => string | Promise<string>,
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "molis-onb-b33-")));
  const model = await recordingTextModel(t, dir, (wire) => answer(JSON.stringify(wire.messages)));
  const host = new MolisWorkLocalHost({ homeDirectory: dir });
  const served = await serveTestHost(null, { home: dir, host });
  t.after(async () => {
    await served.close();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function stageUpload(journeyId: string, relPath: string, content: string | Buffer): Promise<{ path: string; staged: string }> {
    const res = await fetch(`${served.origin}/api/onboarding/context/${encodeURIComponent(journeyId)}/files?path=${encodeURIComponent(relPath)}`, {
      method: "POST",
      headers: {
        origin: served.origin,
        "content-type": "application/octet-stream",
        "x-molis-work-control-token": served.controlToken,
        "x-molis-work-idempotency-key": randomUUID(),
      },
      body: Buffer.from(content),
    });
    assert.equal(res.status, 201);
    return await res.json() as { path: string; staged: string };
  }

  return { dir, host, model, served, stageUpload };
}

test("ONB-35, ONB-36, ONB-37, ONB-38, C1, C3, C5, C6: mixed code/extensionless materials, duplicate content dedup, one label a material, and upload digest retention", { timeout: 45_000 }, async t => {
  const { dir, model, served, stageUpload } = await setupOnboardingHttp(t, () => "");
  const codeDir = join(dir, "sample-repo");
  await mkdir(join(codeDir, "src"), { recursive: true });
  await mkdir(join(codeDir, "node_modules", "pkg"), { recursive: true });
  await writeFile(join(codeDir, "src", "index.ts"), "export const runApp = () => 'ready';\n", "utf8");
  await writeFile(join(codeDir, "Dockerfile"), "FROM node:24-alpine\nCMD [\"node\", \"dist/index.js\"]\n", "utf8");
  await writeFile(join(codeDir, "Jenkinsfile.customext"), "pipeline { agent any }\n", "utf8");
  await writeFile(join(codeDir, "node_modules", "pkg", "index.js"), "module.exports = 1;\n", "utf8");

  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });

  assert.equal(contextFileSkip("node_modules/pkg/index.js"), "ignored");
  assert.equal(contextFileSkip("Dockerfile"), null);
  assert.equal(contextFileSkip("Jenkinsfile.customext"), null);

  const stagedIndex = await stageUpload(id, "src/index.ts", "export const runApp = () => 'ready';\n");
  const stagedDocker = await stageUpload(id, "Dockerfile", "FROM node:24-alpine\nCMD [\"node\", \"dist/index.js\"]\n");
  const stagedJenkins = await stageUpload(id, "Jenkinsfile.customext", "pipeline { agent any }\n");

  // C6: staged browser upload retains digest across selection refreshes; ONB-35: identical content under a different filename marks duplicate_of.
  const dupCopy = await stageUpload(id, "copy-of-dockerfile.txt", "FROM node:24-alpine\nCMD [\"node\", \"dist/index.js\"]\n");
  const dirMeta = {
    files: ["src/index.ts", "Dockerfile", "Jenkinsfile.customext"].map(path => ({ path, size: 32, modified_ms: 1, identity: "local" })),
    skipped: 1,
    skipped_reasons: { ignored: 1, secret: 0, unreadable: 0 },
    ignored_rules: ["node_modules"],
    truncated: false,
  };
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [
      { kind: "custom", selected: true, path: codeDir, metadata: dirMeta, files: [stagedIndex, stagedDocker, stagedJenkins] },
      { kind: "files", selected: true, files: [dupCopy] },
    ],
  });

  const beforeStart = await served.web.get<JourneyStateView>(`/api/onboarding/context/${id}`);
  const uploadSrc = beforeStart.sources.find(s => s.kind === "files")!;
  assert.equal(uploadSrc.staged_digests?.["copy-of-dockerfile.txt"], dupCopy.staged, "staged digest is persisted before start (C6)");

  await served.web.post(`/api/onboarding/context/${id}/start`, {});
  await waitContextJourney(dir, id);
  const ready = await served.web.get<JourneyStateView>(`/api/onboarding/context/${id}`);
  assert.equal(ready.phase, "arranging", ready.error ?? "");
  assert.equal(model.requests.length, 0, "reading the materials calls no model");

  const dirSrc = ready.sources.find(s => s.kind === "custom")!;
  const paths = (dirSrc.references ?? []).map(r => r.path).sort();
  // C1 & ONB-37: .ts source, extensionless Dockerfile, and unfamiliar text suffix are all recognized and read; node_modules is skipped by rule.
  assert.deepEqual(paths, ["Dockerfile", "Jenkinsfile.customext", "src/index.ts"]);
  assert.equal(dirSrc.references?.find(r => r.path === "Dockerfile")?.recognized_by_content, true);
  assert.equal(dirSrc.references?.find(r => r.path === "Jenkinsfile.customext")?.recognized_by_content, true);
  assert.equal(paths.some(p => p.includes("node_modules")), false);

  // ONB-35: identical content across overlapping sources under a different filename is the same material: one label, listed once.
  const dupRef = ready.sources.find(s => s.kind === "files")?.references?.[0];
  assert.equal(dupRef?.duplicate_of, "Dockerfile");
  const labels = dirSrc.references!.map(ref => ref.label);
  assert.deepEqual([...labels].sort(), ["S1", "S2", "S3"], "each material has its own label");
  assert.equal(dupRef?.label, dirSrc.references!.find(ref => ref.path === "Dockerfile")!.label);
});

test("ONB-40, ONB-42, C7, C8, C11: a changed selection reads only what is new, keeps every label, and a reading stopped by a reopen writes nothing", { timeout: 45_000 }, async t => {
  const { dir, served, stageUpload } = await setupOnboardingHttp(t, () => "");
  const id = randomUUID(), path = `/api/onboarding/context/${id}`;
  const read = async () => { await waitContextJourney(dir, id); return served.web.get<JourneyStateView>(path); };
  const labels = (journey: JourneyStateView) => Object.fromEntries(journey.sources.flatMap(source => source.references ?? []).map(ref => [ref.path, ref.label]));
  await served.web.post("/api/onboarding/context", { id });
  const alpha = await stageUpload(id, "alpha.md", "# Alpha\n第一份核心材料。"), beta = await stageUpload(id, "beta.md", "# Beta\n留下的材料。");
  await served.web.post(path + "/selection", { sources: [{ kind: "files", selected: true, files: [alpha, beta] }] });
  await served.web.post(path + "/start", {});
  const first = await read();
  assert.deepEqual([first.phase, labels(first)], ["arranging", { "alpha.md": "S1", "beta.md": "S2" }]);

  // C7: alpha is taken out and gamma comes in. What the conversation already calls S2 is still beta.
  await served.web.post(path + "/reopen", {});
  const gamma = await stageUpload(id, "gamma.md", "# Gamma\n新增补充材料。");
  await served.web.post(path + "/selection", { sources: [{ kind: "files", selected: true, files: [gamma, beta] }] });
  await served.web.post(path + "/start", {});
  const second = await read();
  assert.deepEqual([second.phase, labels(second)], ["arranging", { "gamma.md": "S3", "beta.md": "S2" }], "the removed material is gone and no label changed hands");

  // C8, C11: reopened while a source is being read, the round goes back to choosing, and the late source changes nothing.
  await served.web.post(path + "/reopen", {});
  await served.web.post(path + "/selection", { sources: [{ kind: "files", selected: true, files: [gamma, beta] }, { kind: "browser", selected: true, text: "一页网页文字" }] });
  const reached = Promise.withResolvers<void>(), late = Promise.withResolvers<void>();
  startContextJourney(dir, id, { withCatalog: async (_options, use) => use({} as never), readSource: async () => {
    reached.resolve(); await late.promise;
    return { name: "fixture", locator: "fixture://page", files: [{ path: "晚到.md", bytes: Buffer.from("晚到的内容") }] };
  } });
  await reached.promise;
  assert.equal((await served.web.post<JourneyStateView>(path + "/reopen", {})).phase, "selecting", "a reading under way can be left");
  late.resolve();
  await new Promise(resolve => setTimeout(resolve, 50));
  const settled = await read();
  assert.equal(settled.phase, "selecting", "the stopped reading never writes over the reopened round");
  assert.ok(!JSON.stringify(settled).includes("晚到"));
});

test("ONB-43, ONB-44, ONB-45, ONB-46, C10: end-to-end code folder adoption, Coding taker handoff, and idempotent replay without duplicates", { timeout: 60_000 }, async t => {
  const { dir, host, served, stageUpload } = await setupOnboardingHttp(t, () => "");
  const codeRootDir = join(dir, "my-product-repo");
  await mkdir(join(codeRootDir, "src"), { recursive: true });
  await writeFile(join(codeRootDir, "package.json"), "{\"name\":\"my-product-repo\",\"version\":\"1.0.0\"}\n", "utf8");
  await writeFile(join(codeRootDir, "src", "main.ts"), "export function main() { return 42; }\n", "utf8");

  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });
  const stagedPkg = await stageUpload(id, "package.json", "{\"name\":\"my-product-repo\",\"version\":\"1.0.0\"}\n");
  const stagedMain = await stageUpload(id, "src/main.ts", "export function main() { return 42; }\n");
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{
      kind: "custom",
      selected: true,
      path: codeRootDir,
      metadata: {
        files: [
          { path: "package.json", size: 44, modified_ms: 1, identity: "local" },
          { path: "src/main.ts", size: 39, modified_ms: 1, identity: "local" },
        ],
        skipped: 0,
        truncated: false,
      },
      files: [stagedPkg, stagedMain],
    }],
  });
  await served.web.post(`/api/onboarding/context/${id}/start`, {});
  await waitContextJourney(dir, id);

  const review = await served.web.get<JourneyStateView>(`/api/onboarding/context/${id}`);
  assert.equal(review.phase, "arranging", review.error ?? "");
  assert.ok(review.takers?.some(taker => taker.plugin_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8"), "code folder offers Coding taker (ONB-44)");

  // ONB-43, ONB-44, ONB-46: adopt with Coding taker -> the scene made the project; its materials go to Pages and the code root to Coding.
  const { adoption_id, project_id } = await adoptNewProject(host, "产品仓库项目");
  const adopted = await served.web.post<JourneyStateView & { next_href?: string }>(`/api/onboarding/context/${id}/adopt`, {
    adoption_id,
    take: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
  });
  assert.equal(adopted.phase, "complete");
  assert.equal(adopted.project_id, project_id);
  const sessionId = adopted.take_result?.open?.item_id;
  assert.ok(sessionId, "Coding received the handoff and opened a session");
  assert.deepEqual([adopted.take_result?.materials, adopted.take_result?.of], [2, 2]);

  // ONB-45, C10: repeating adopt (lost receipt / duplicate submit) reconciles existing project & documents without creating duplicates!
  const replayed = await served.web.post<JourneyStateView>(`/api/onboarding/context/${id}/adopt`, {
    adoption_id,
    take: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
  });
  assert.equal(replayed.project_id, adopted.project_id);
  assert.equal(replayed.take_result?.open?.item_id, sessionId);
  assert.deepEqual([replayed.take_result?.materials, replayed.take_result?.of], [2, 2]);

  const store = openPagesStore(dir, adopted.project_id);
  try {
    const pages = store.list();
    // The two source files, never duplicated on replay.
    assert.equal(pages.length, 2);
  } finally {
    store.close();
  }
});

test("ONB-41, C9: the model-failure classifier covers all six recoverable classes and unknown", () => {
  assert.equal(classifyContextModelFailure({ status: 401 }), "auth");
  assert.equal(classifyContextModelFailure({ status: 429 }), "rate_limit");
  assert.equal(classifyContextModelFailure(Object.assign(new Error("host-worded"), { status: 401 })), "auth");
  assert.equal(classifyContextModelFailure(Object.assign(new Error("host-worded"), { code: "actions.timeout" })), "timeout");
  assert.equal(classifyContextModelFailure({ code: "MODEL_STRUCTURED_INVALID" }), "invalid_output");
  assert.equal(classifyContextModelFailure(Object.assign(new Error("empty"), { code: "agent.inference.empty" })), "invalid_output");
  assert.equal(classifyContextModelFailure({ name: "TimeoutError" }), "timeout");
  assert.equal(classifyContextModelFailure(Object.assign(new Error("fetch failed"), { code: "ECONNRESET" })), "connection");
  assert.equal(classifyContextModelFailure(Object.assign(new Error("maximum context length exceeded"), { code: "model_provider.context_overflow" })), "context_limit");
  assert.equal(classifyContextModelFailure(Object.assign(new Error("x"), { code: "onboarding.context.notes_not_shorter" })), "context_limit");
  assert.equal(classifyContextModelFailure(new Error("something else")), "unknown");
});

test("decision 90: the onboarding classifier uses structured failures before provider wording", () => {
  assert.equal(classifyContextModelFailure({ status: 429, message: "This API key has sent too many requests" }), "rate_limit");
  assert.equal(classifyContextModelFailure({ statusCode: 402, message: "Authentication is required to check billing" }), "rate_limit");
  assert.equal(classifyContextModelFailure({ code: "agent.inference.empty", get message() { return assert.fail("a code is already available"); } }), "invalid_output");
  assert.equal(classifyContextModelFailure({ code: "ECONNRESET", message: "The last request said invalid API key" }), "connection");
  assert.equal(classifyContextModelFailure({ code: "model_provider.timed_out" }), "timeout");
  assert.equal(classifyContextModelFailure({ code: "model_provider.unreachable" }), "connection");
  assert.equal(classifyContextModelFailure({ code: "model_provider.key_rejected" }), "auth");
  assert.equal(classifyContextModelFailure({ name: "AbortError", message: "Quota lookup interrupted" }), "timeout");
  assert.equal(classifyContextModelFailure({ status: 503, message: "The last request said invalid API key" }), "unknown");
  for (const message of ["fetch failed", "maximum context length exceeded", "The server replied: invalid API key"]) {
    assert.equal(classifyContextModelFailure(new Error(message)), "unknown");
  }
  assert.equal(classifyContextModelFailure({ get message() { return assert.fail("no diagnostic should be read"); } }), "unknown");
});
