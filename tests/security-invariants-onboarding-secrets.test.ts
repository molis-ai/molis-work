import { pageText } from "./fixtures/page-text.js";
import { adoptNewProject, givenToRound } from "./fixtures/arrangement.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { importedDocumentFile } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { contextFileSkip } from "@molis-ai/molis-work-contracts/services/materials";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, startContextJourney, waitContextJourney } from "@molis-ai/molis-work-app-local-host/testing";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { SECRET_TOKEN_SAMPLES } from "./fixtures/secret-token-samples.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { withContextJourneys } from "../apps/local-host/dist/context-onboarding-store.js";
import { detectMaterialSecret } from "../apps/local-host/dist/context-onboarding-documents.js";
import { readContextSource } from "../apps/local-host/dist/context-onboarding-sources.js";
import { decideContextSecret } from "../apps/local-host/dist/context-onboarding-service.js";

const SECRET_TOKEN_A = ["sk", "live", "secret9876543210abcdef123456"].join("-");
const SECRET_TOKEN_B = ["ghp", "99887766554433221100aabbccddeeff"].join("_");
const ENV_KEY = ["OPENAI", "API", "KEY"].join("_");
const SECRET_ENV = `${ENV_KEY}=${SECRET_TOKEN_A}\nPORT=3000\n`;
const SECRET_JSON = JSON.stringify({ service: "payments", ["api" + "_secret"]: SECRET_TOKEN_B, region: "us-west" }, null, 2);

/** A second source whose reading waits on the test, after the staged files were read as the Host reads them. */
const slowSource = { kind: "browser", selected: true, text: "公开的网页文字" };
const slowAfterFiles = (gate: Promise<void>, reached: () => void = () => {}): NonNullable<Parameters<typeof startContextJourney>[2]["readSource"]> => async (home, source, signal) => {
  if (source.kind === "files") return readContextSource(home, source, signal);
  reached(); await gate;
  return { name: "fixture", locator: "fixture://page", files: [{ path: "粘贴.md", bytes: Buffer.from("公开的网页文字") }] };
};

interface JourneySecretHold {
  key: string;
  path: string;
  preview_names: string[];
}

interface JourneyView {
  id: string;
  phase: string;
  project_id: string;
  summary: { title: string; body: string } | null;
  sources: Array<{
    kind: string;
    references?: Array<{ path: string; secret_mode?: string }>;
    held_secrets?: JourneySecretHold[];
  }>;
}

async function setupOnboardingHarness(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "molis-sec-onb-secret-"));
  const host = new MolisWorkLocalHost({ homeDirectory: dir });
  const served = await serveTestHost(null, { home: dir, host });
  const withCatalog = host.ensureWebCatalog(dir, openMolisWorkProjectCatalog).withCatalog;

  t.after(async () => {
    await served.close();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** All a model can be given of a round's materials: reading them calls none, and its conversation gets them through these tools alone. */
  const givenToModel = (journeyId: string) => givenToRound(host, dir, journeyId);

  async function stageFile(journeyId: string, relPath: string, content: string | Buffer): Promise<{ path: string; staged: string }> {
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

  async function listProjectArtifacts(projectId: string) {
    const project = await withCatalog({ homeDirectory: dir }, catalog => catalog.getProject(projectId));
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    const client = bindActionClient(host.actionClient(reference), () => ({
      actor_id: "sec-test",
      project_id: projectId,
      audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: ["artifacts:read"],
    }));
    const result = await client.invoke(artifactsActions.browser, {});
    // A list carries no body: each version is selected so the body it keeps, wherever it is kept, is what these checks read (batch 111-3b).
    return Promise.all((result.versions ?? []).map(async version =>
      (await client.invoke(artifactsActions.browser, { reference: { version_uuid: version.version_uuid } })).selected ?? version));
  }

  return { dir, host, served, givenToModel, stageFile, listProjectArtifacts };
}

test("S-onboarding-secret-hold unapproved secret-like files stay held locally and never reach the model or project stores", async t => {
  // C2, ONB-37, S-onboarding-secret-hold
  const { dir, host, served, givenToModel, stageFile, listProjectArtifacts } = await setupOnboardingHarness(t);
  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });

  const readme = await stageFile(id, "README.md", "# 公开说明\n普通项目介绍。");
  const dotEnv = await stageFile(id, ".env.local", SECRET_ENV);
  const cfgJson = await stageFile(id, "config/settings.json", SECRET_JSON);

  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{
      kind: "files",
      selected: true,
      files: [
        { path: readme.path, staged: readme.staged },
        { path: dotEnv.path, staged: dotEnv.staged },
        { path: cfgJson.path, staged: cfgJson.staged },
      ],
    }],
  });

  await served.web.post(`/api/onboarding/context/${id}/start`, {});
  await waitContextJourney(dir, id);
  const ready = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  assert.equal(ready.phase, "arranging");

  const source = ready.sources.find(s => s.kind === "files")!;
  assert.equal(source.references?.length, 1);
  assert.equal(source.references?.[0]?.path, "README.md");
  assert.equal(source.held_secrets?.length, 2);
  assert.deepEqual(source.held_secrets?.map(h => h.path).sort(), [".env.local", "config/settings.json"]);
  assert.ok(source.held_secrets?.find(h => h.path === ".env.local")?.preview_names.includes("OPENAI_API_KEY"));

  for (const wireBody of await givenToModel(id)) {
    assert.equal(wireBody.includes(SECRET_TOKEN_A), false, "raw .env secret value must never reach model wire");
    assert.equal(wireBody.includes(SECRET_TOKEN_B), false, "raw JSON secret value must never reach model wire");
    assert.equal(wireBody.includes("OPENAI_API_KEY"), false, "unapproved .env variable names stay held too");
  }

  const adopted = await served.web.post<JourneyView>(`/api/onboarding/context/${id}/adopt`, { adoption_id: (await adoptNewProject(host, "安全核验项目")).adoption_id });
  assert.equal(adopted.phase, "complete");
  const store = openPagesStore(dir, adopted.project_id);
  try {
    for (const page of store.list()) {
      const full = JSON.stringify(store.get(page.id).body);
      assert.equal(full.includes(SECRET_TOKEN_A), false);
      assert.equal(full.includes(SECRET_TOKEN_B), false);
    }
  } finally {
    store.close();
  }
  const items = await listProjectArtifacts(adopted.project_id);
  const serialized = JSON.stringify(items);
  assert.equal(serialized.includes(".env.local"), false);
  assert.equal(serialized.includes("settings.json"), false);
  assert.equal(serialized.includes(SECRET_TOKEN_A), false);
  assert.equal(serialized.includes(SECRET_TOKEN_B), false);
});

test("S-onboarding-secret-hold strip redacts secret values while keeping variable names and never imports raw secret files", async t => {
  // C2, S-onboarding-secret-hold
  const { dir, host, served, givenToModel, stageFile, listProjectArtifacts } = await setupOnboardingHarness(t);
  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });

  const dotEnv = await stageFile(id, ".env.local", SECRET_ENV);
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{ kind: "files", selected: true, files: [{ path: dotEnv.path, staged: dotEnv.staged }] }],
  });

  await served.web.post(`/api/onboarding/context/${id}/start`, {});
  await waitContextJourney(dir, id);
  const firstPass = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  assert.equal(firstPass.phase, "arranging");
  assert.equal((await givenToModel(id)).length, 1, "nothing to read when every selected file is held for secret confirmation");

  const held = firstPass.sources.find(s => s.kind === "files")?.held_secrets?.[0];
  assert.ok(held);
  await served.web.post(`/api/onboarding/context/${id}/secret`, { key: held.key, decision: "strip" });
  await waitContextJourney(dir, id);
  const secondPass = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  assert.equal(secondPass.phase, "arranging");
  assert.equal((await givenToModel(id)).length, 2, "the list and the one stripped file");
  for (const wireBody of await givenToModel(id)) {
    assert.equal(wireBody.includes(SECRET_TOKEN_A), false, "stripped prompt must never contain raw secret value");
  }
  assert.ok((await givenToModel(id)).some(p => p.includes("OPENAI_API_KEY=<REDACTED>")), "stripped prompt preserves variable name with REDACTED marker");

  const adopted = await served.web.post<JourneyView>(`/api/onboarding/context/${id}/adopt`, { adoption_id: (await adoptNewProject(host, "脱敏导入项目")).adoption_id });
  assert.equal(adopted.phase, "complete");
  const store = openPagesStore(dir, adopted.project_id);
  try {
    const allBodies = store.list().map(p => JSON.stringify(store.get(p.id).body)).join("\n");
    assert.equal(allBodies.includes(SECRET_TOKEN_A), false, "Pages document must not contain raw secret");
    assert.equal(allBodies.includes("OPENAI_API_KEY=<REDACTED>"), true, "Pages document stores stripped content");
  } finally {
    store.close();
  }
  const items = await listProjectArtifacts(adopted.project_id);
  const serialized = JSON.stringify(items);
  assert.equal(items.some(v => {
    const file = importedDocumentFile(v);
    return Boolean(file?.data_base64 || file?.stored);
  }), false, "raw secret file bytes must never be imported into Artifacts when stripped");
  assert.equal(serialized.includes(SECRET_TOKEN_A), false, "Artifacts must never contain raw secret value");
  assert.equal(serialized.includes("OPENAI_API_KEY=<REDACTED>"), true, "Stripped variable name with REDACTED marker is stored");
});

test("S-onboarding-secret-hold exclude drops the held secret file, raw is refused, and byte edits invalidate prior strip approval", async t => {
  // C2, S-onboarding-secret-hold
  const { dir, served, givenToModel, stageFile } = await setupOnboardingHarness(t);
  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });

  const readme = await stageFile(id, "README.md", "# 说明\n公开内容。");
  const v1 = await stageFile(id, ".env.local", SECRET_ENV);
  const extra = await stageFile(id, "config/creds.json", SECRET_JSON);
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{
      kind: "files",
      selected: true,
      files: [
        { path: readme.path, staged: readme.staged },
        { path: v1.path, staged: v1.staged },
        { path: extra.path, staged: extra.staged },
      ],
    }],
  });

  await served.web.post(`/api/onboarding/context/${id}/start`, {});
  await waitContextJourney(dir, id);
  const ready = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  const heldEnv = ready.sources.find(s => s.kind === "files")!.held_secrets!.find(h => h.path === ".env.local")!;
  const heldJson = ready.sources.find(s => s.kind === "files")!.held_secrets!.find(h => h.path === "config/creds.json")!;

  await served.web.post(`/api/onboarding/context/${id}/secret`, { key: heldJson.key, decision: "exclude" });
  await waitContextJourney(dir, id);
  const afterExclude = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  assert.equal(afterExclude.sources.find(s => s.kind === "files")!.held_secrets!.some(h => h.path === "config/creds.json"), false);

  // 3C #23: "raw" is completely removed and refused fail-closed over both HTTP and the direct service entrypoint.
  await assert.rejects(
    served.web.post(`/api/onboarding/context/${id}/secret`, { key: heldEnv.key, decision: "raw" }),
    (error: unknown) => {
      const err = error as { status?: number; code?: string };
      return err.status === 400 && (err.code === "actions.input_invalid" || err.code === "onboarding.context.invalid");
    },
    "HTTP must refuse raw secret send decision",
  );
  await assert.rejects(
    decideContextSecret(dir, id, { key: heldEnv.key, decision: "raw" as never }, { withCatalog: async (_o, use) => use({} as never) }, {
      beforeEffect: async () => {},
      assertCurrent: () => {},
    }),
    { code: "onboarding.context.invalid" },
    "direct decideContextSecret must refuse raw secret send decision",
  );
  const afterRawRefusal = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  assert.equal(afterRawRefusal.sources.find(s => s.kind === "files")!.held_secrets!.some(h => h.path === ".env.local"), true);
  for (const wireBody of await givenToModel(id)) {
    assert.equal(wireBody.includes(SECRET_TOKEN_A), false, "refused raw secret must never reach the model wire");
  }

  await served.web.post(`/api/onboarding/context/${id}/secret`, { key: heldEnv.key, decision: "strip" });
  await waitContextJourney(dir, id);
  const afterStrip = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  assert.equal(afterStrip.sources.find(s => s.kind === "files")!.references!.some(r => r.path === ".env.local" && r.secret_mode === "strip"), true);

  // Reopen and modify the bytes of .env.local: the old sha256-scoped strip approval must NOT carry over to new secret bytes!
  const newToken = ["sk", "live", "brandnewtoken9999999999999999"].join("-");
  const reopened = await served.web.post<JourneyView>(`/api/onboarding/context/${id}/reopen`, {});
  assert.equal(reopened.phase, "selecting");
  const v2 = await stageFile(id, ".env.local", `${ENV_KEY}=${newToken}\n`);
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{
      kind: "files",
      selected: true,
      files: [
        { path: readme.path, staged: readme.staged },
        { path: v2.path, staged: v2.staged },
      ],
    }],
  });
  await served.web.post(`/api/onboarding/context/${id}/start`, {});
  await waitContextJourney(dir, id);
  const afterEdit = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  const srcAfterEdit = afterEdit.sources.find(s => s.kind === "files")!;
  assert.equal(srcAfterEdit.held_secrets?.some(h => h.path === ".env.local"), true, "edited secret file is held again until re-confirmed");
  for (const wireBody of await givenToModel(id)) {
    assert.equal(wireBody.includes(newToken), false, "edited secret token must never leak via stale strip approval");
  }
  for (const secretPath of [
    "config/client_secret_web.json",
    "config/service_account.json",
    "config/service-account-prod.json",
    "config/secrets.prod.yaml",
    ".env.example.local",
    "auth.json",
    ".npmrc",
    ".netrc",
    ".pypirc",
    ".pgpass",
  ]) {
    assert.equal(contextFileSkip(secretPath), "secret", `${secretPath} must classify as secret in contextFileSkip`);
  }
  for (const safeTemplate of [".env.example", ".env.sample", ".env.template"]) {
    assert.equal(contextFileSkip(safeTemplate), null, `${safeTemplate} must be allowed as safe template in contextFileSkip`);
  }

  // Verify the Host onboarding document classifier matches the exact same filename rules end-to-end:
  const ruleId = randomUUID();
  await served.web.post("/api/onboarding/context", { id: ruleId });
  const ruleFiles = await Promise.all([
    stageFile(ruleId, "config/service_account.json", "{\"project_id\":\"demo\"}"),
    stageFile(ruleId, "config/secrets.prod.yaml", "region: us-east-1\n"),
    stageFile(ruleId, ".env.example.local", "PORT=3000\n"),
    stageFile(ruleId, ".env.example", "OPENAI_API_KEY=your_api_key_here\nPORT=3000\n"),
    stageFile(ruleId, ".env.sample", "PORT=3000\n"),
    stageFile(ruleId, ".env.template", "PORT=3000\n"),
  ]);
  await served.web.post(`/api/onboarding/context/${ruleId}/selection`, {
    sources: [{ kind: "files", selected: true, files: ruleFiles.map(f => ({ path: f.path, staged: f.staged })) }],
  });
  await served.web.post(`/api/onboarding/context/${ruleId}/start`, {});
  await waitContextJourney(dir, ruleId);
  const ruleView = await served.web.get<JourneyView>(`/api/onboarding/context/${ruleId}`);
  const ruleSource = ruleView.sources.find(s => s.kind === "files")!;
  const heldPaths = new Set((ruleSource.held_secrets ?? []).map(h => h.path));
  const refPaths = new Set((ruleSource.references ?? []).map(r => r.path));
  assert.equal(heldPaths.has("config/service_account.json"), true);
  assert.equal(heldPaths.has("config/secrets.prod.yaml"), true);
  assert.equal(heldPaths.has(".env.example.local"), true);
  assert.equal(refPaths.has(".env.example") && !heldPaths.has(".env.example"), true);
  assert.equal(refPaths.has(".env.sample") && !heldPaths.has(".env.sample"), true);
  assert.equal(refPaths.has(".env.template") && !heldPaths.has(".env.template"), true);
});

test("S-onboarding-secret-hold rejected beforeEffect leaves zero staged text files on disk and running decideContextSecret never strands journey in failed", async t => {
  // AGENTS.md beforeEffect + S-onboarding-secret-hold
  const { dir, host, served, stageFile } = await setupOnboardingHarness(t);
  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });
  const dotEnv = await stageFile(id, ".env.local", SECRET_ENV);
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{ kind: "files", selected: true, files: [{ path: dotEnv.path, staged: dotEnv.staged }] }],
  });
  await served.web.post(`/api/onboarding/context/${id}/start`, {});
  await waitContextJourney(dir, id);
  const firstPass = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  const held = firstPass.sources.find(s => s.kind === "files")?.held_secrets?.[0];
  assert.ok(held);

  const textsDir = join(dir, "context-onboarding", "journeys", id, "texts");
  const listTexts = async () => readdir(textsDir).catch(() => [] as string[]);
  assert.deepEqual(await listTexts(), [], "no text file exists before secret approval");

  const realHomeClient = host.homeActionClient.bind(host);
  let revokeAtBeforeEffect = false;
  let revokedInBeforeEffect = false;
  host.homeActionClient = () => {
    const inner = realHomeClient();
    return {
      ...inner,
      invoke: (caller, ref, input) => {
        if (!revokeAtBeforeEffect || ref.capability_id !== "onboarding.context.secret") {
          return inner.invoke(caller, ref, input);
        }
        let checkCount = 0;
        return inner.invoke({
          ...caller,
          validate_authority: async target => {
            checkCount += 1;
            await caller.validate_authority?.(target);
            if (checkCount >= 2) {
              revokedInBeforeEffect = true;
              throw new ActionError("actions.forbidden", "caller_revoked_before_effect", { text_key: "" });
            }
          },
        }, ref, input);
      },
    };
  };

  revokeAtBeforeEffect = true;
  try {
    for (const decision of ["strip"] as const) {
      revokedInBeforeEffect = false;
      const res: Response = await fetch(`${served.origin}/api/onboarding/context/${encodeURIComponent(id)}/secret`, {
        method: "POST",
        headers: {
          origin: served.origin,
          "content-type": "application/json",
          "x-molis-work-control-token": served.controlToken,
          "x-molis-work-idempotency-key": randomUUID(),
        },
        body: JSON.stringify({ key: held.key, decision }),
      });
      assert.equal(revokedInBeforeEffect, true, `beforeEffect revocation triggered on ${decision}`);
      assert.equal(res.status, 403);
      const errBody = await res.json() as { error?: string; code?: string };
      assert.equal(errBody.code, "actions.forbidden");
      assert.equal(errBody.error, pageText("zh")("common.error.forbidden"), "the raise's diagnostic never reaches the person; the shared words for the code do");
      assert.deepEqual(await listTexts(), [], `rejected beforeEffect on ${decision} must write zero files into texts/`);
    }
  } finally {
    revokeAtBeforeEffect = false;
  }
  const unchanged = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  assert.equal(unchanged.sources.find(s => s.kind === "files")?.held_secrets?.length, 1);

  // Now test while an active organize pass is running (`wasReading`):
  const idRun = randomUUID();
  await served.web.post("/api/onboarding/context", { id: idRun });
  const readme = await stageFile(idRun, "README.md", "# 公开说明\n普通项目介绍。");
  const envRun = await stageFile(idRun, ".env.local", SECRET_ENV);
  await served.web.post(`/api/onboarding/context/${idRun}/selection`, {
    sources: [{
      kind: "files",
      selected: true,
      files: [{ path: readme.path, staged: readme.staged }, { path: envRun.path, staged: envRun.staged }],
    }],
  });
  await served.web.post(`/api/onboarding/context/${idRun}/start`, {});
  await waitContextJourney(dir, idRun);
  const readyRun = await served.web.get<JourneyView>(`/api/onboarding/context/${idRun}`);
  const heldRun = readyRun.sources.find(s => s.kind === "files")!.held_secrets![0]!;

  let releaseReading!: () => void;
  const gate = new Promise<void>(resolve => { releaseReading = resolve; });
  await served.web.post(`/api/onboarding/context/${idRun}/reopen`, {});
  await served.web.post(`/api/onboarding/context/${idRun}/selection`, {
    sources: [{
      kind: "files",
      selected: true,
      files: [{ path: readme.path, staged: readme.staged }, { path: envRun.path, staged: envRun.staged }],
    }, slowSource],
  });
  startContextJourney(dir, idRun, { withCatalog: async (_o, use) => use({} as never), readSource: slowAfterFiles(gate) });
  for (let i = 0; i < 40; i++) {
    const cur = await served.web.get<JourneyView>(`/api/onboarding/context/${idRun}`);
    if (cur.sources.find(s => s.kind === "files")?.held_secrets?.length) break;
    await new Promise(r => setTimeout(r, 10));
  }
  const duringRun = await served.web.post<JourneyView>(`/api/onboarding/context/${idRun}/secret`, {
    key: heldRun.key,
    decision: "strip",
  });
  assert.notEqual(duringRun.phase, "failed", "decideContextSecret while running must resume cleanly instead of stranding journey in failed");
  releaseReading();
  const settled = await waitContextJourney(dir, idRun);
  assert.equal(settled.phase, "arranging");
});

test("S-onboarding-secret-hold C-09 a decision whose call ends while its text is staged changes no file, no journey and no running pass", async t => {
  const { dir, host, served, stageFile } = await setupOnboardingHarness(t);
  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });
  const readme = await stageFile(id, "README.md", "# 公开说明\n普通项目介绍。"), env = await stageFile(id, ".env.local", SECRET_ENV);
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{ kind: "files", selected: true, files: [{ path: readme.path, staged: readme.staged }, { path: env.path, staged: env.staged }] }, slowSource],
  });
  // A pass that has read the files and waits on the next source, with the secret file held.
  const asked = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
  startContextJourney(dir, id, { withCatalog: async (_options, use) => use({} as never), readSource: slowAfterFiles(answer.promise, asked.resolve) });
  await asked.promise;
  const row = () => withContextJourneys(dir, store => JSON.stringify(store.get(id)));
  const files = async () => (await readdir(join(dir, "context-onboarding", "journeys", id), { recursive: true })).sort();
  const before = { row: row(), files: await files() }, held = (JSON.parse(before.row) as JourneyView).sources[0]!.held_secrets![0]!;

  const realHomeClient = host.homeActionClient.bind(host);
  let change: "cancelled" | "withdrawn" | "withdrawn and granted again" | null = null;
  let endedByHook = false;
  host.homeActionClient = () => {
    const inner = realHomeClient();
    return { ...inner, invoke: (caller, ref, input) => {
      if (change === null || ref.capability_id !== "onboarding.context.secret") return inner.invoke(caller, ref, input);
      // The call lives on the session it came in with; every check before the decision is staged passes, and the change lands right after the last.
      const cancel = new AbortController(), original = {};
      let session: object | null = original, checks = 0;
      const end = () => {
        endedByHook = true;
        if (change === "cancelled") cancel.abort(new Error("call_ended"));
        else session = change === "withdrawn" ? null : {};
      };
      return inner.invoke({ ...caller, signal: cancel.signal,
        validate_authority: async target => { checks += 1; await caller.validate_authority?.(target); },
        assert_authority_current: (target, required) => {
          if (session !== original) throw new ActionError("actions.forbidden", "call_ended", { text_key: "" });
          caller.assert_authority_current?.(target, required);
          if (checks >= 2) queueMicrotask(end);
        } }, ref, input);
    } };
  };
  for (const decision of ["strip", "exclude"] as const) {
    for (change of ["cancelled", "withdrawn", "withdrawn and granted again"] as const) {
      endedByHook = false;
      const expectedStatus = change === "cancelled" ? 499 : 403;
      const expectedCode = change === "cancelled" ? "actions.cancelled" : "actions.forbidden";
      await assert.rejects(
        served.web.post(`/api/onboarding/context/${id}/secret`, { key: held.key, decision }),
        (error: unknown) => {
          const err = error as { status?: number; code?: string; message?: string };
          return err.status === expectedStatus && err.code === expectedCode
            && (change === "cancelled" || err.message === pageText("zh")("common.error.forbidden"));
        },
        `${decision} ${change}`,
      );
      assert.equal(endedByHook, true, `${decision} ${change}: hook triggered`);
      assert.deepEqual({ row: row(), files: await files() }, before, `${decision} ${change}: the round and its files are as they were`);
    }
  }
  change = null;
  answer.resolve();
  const settled = await waitContextJourney(dir, id);
  assert.deepEqual([settled.phase, settled.sources[1]!.references?.map(ref => ref.path)], ["arranging", ["粘贴.md"]], "the running pass was not stopped");
  assert.equal(settled.sources[0]!.held_secrets?.length, 1, "the file is still held");
  // The next request is served.
  await served.web.post(`/api/onboarding/context/${id}/secret`, { key: held.key, decision: "strip" });
  const decided = await waitContextJourney(dir, id);
  assert.equal(decided.sources[0]!.references?.some(ref => ref.path === ".env.local" && ref.secret_mode === "strip"), true);
});

test("F-hc-13: startContextJourney forwards its AbortSignal to readSource and aborts it on reopen", async t => {
  const { dir, served, stageFile } = await setupOnboardingHarness(t);
  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });
  const readme = await stageFile(id, "README.md", "# 背景\n测试信号传递。");
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{ kind: "files", selected: true, files: [{ path: readme.path, staged: readme.staged }] }],
  });

  let receivedSignal: AbortSignal | undefined;
  let abortedObserved = false;
  const entered = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();

  startContextJourney(dir, id, {
    withCatalog: async () => { throw new Error("unused"); },
    readSource: async (_home, _source, signal) => {
      receivedSignal = signal;
      entered.resolve();
      await new Promise<void>((_resolve, reject) => {
        if (!signal) { reject(new Error("missing signal")); return; }
        if (signal.aborted) { abortedObserved = true; aborted.resolve(); reject(signal.reason); return; }
        signal.addEventListener("abort", () => {
          abortedObserved = true;
          aborted.resolve();
          reject(signal.reason);
        }, { once: true });
      });
      return { name: "fixture", locator: "fixture://files", files: [] };
    },
  });

  await entered.promise;
  assert.ok(receivedSignal instanceof AbortSignal, "readSource receives the journey AbortSignal");
  assert.equal(receivedSignal.aborted, false);
  const reopened = await served.web.post<JourneyView>(`/api/onboarding/context/${id}/reopen`, {});
  assert.equal(reopened.phase, "selecting");
  await aborted.promise;
  assert.equal(abortedObserved, true);
  assert.equal(receivedSignal.aborted, true);
});

test("S-onboarding-secret-hold shared SECRET_TOKEN_PATTERNS prefixes stay held locally and never reach the model wire", async t => {
  const { dir, served, givenToModel, stageFile } = await setupOnboardingHarness(t);
  const id = randomUUID();
  await served.web.post("/api/onboarding/context", { id });

  const targetIds = new Set(["stripe-secret-live", "huggingface", "google-oauth", "npm-token"]);
  const samples = SECRET_TOKEN_SAMPLES.filter(item => targetIds.has(item.id));
  assert.equal(samples.length, targetIds.size);

  const readme = await stageFile(id, "README.md", "# 公开说明\n用于对比的普通文本。");
  const stagedSecrets = await Promise.all(
    samples.map(sample => stageFile(id, `notes/${sample.id}.txt`, `Deployment memo containing ${sample.token} for audit.\n`)),
  );
  await served.web.post(`/api/onboarding/context/${id}/selection`, {
    sources: [{
      kind: "files",
      selected: true,
      files: [
        { path: readme.path, staged: readme.staged },
        ...stagedSecrets.map(item => ({ path: item.path, staged: item.staged })),
      ],
    }],
  });

  await served.web.post(`/api/onboarding/context/${id}/start`, {});
  await waitContextJourney(dir, id);
  const view = await served.web.get<JourneyView>(`/api/onboarding/context/${id}`);
  assert.equal(view.phase, "arranging");
  const source = view.sources.find(s => s.kind === "files")!;
  assert.deepEqual(source.references?.map(r => r.path), ["README.md"]);
  assert.deepEqual(
    source.held_secrets?.map(h => h.path).sort(),
    samples.map(s => `notes/${s.id}.txt`).sort(),
    "every shared SECRET_TOKEN_PATTERNS prefix must be held locally",
  );
  for (const wireBody of await givenToModel(id)) {
    for (const sample of samples) {
      assert.equal(wireBody.includes(sample.token), false, `${sample.id} must never reach model wire`);
    }
  }
});

test("S-onboarding-secret-hold every path on the platform's credential list is held by the Host and never taken in by a folder scan", () => {
  const { sensitive } = JSON.parse(readFileSync(new URL("./fixtures/credential-paths.json", import.meta.url), "utf8")) as { sensitive: string[] };
  assert.ok(sensitive.length > 0);
  for (const path of sensitive) {
    assert.ok(detectMaterialSecret(path, "no secret in the body\n"), `${path} is held`);
    assert.notEqual(contextFileSkip(path), null, `${path} is not taken in`);
  }
  // "secret" rather than "ignored": the person may still pick such a file, and then decides what happens to it.
  for (const path of ["deploy/prod.env", ".git-credentials", ".vault-token"]) assert.equal(contextFileSkip(path), "secret", path);
  for (const path of ["docs/ssh.md", "src/env/config.ts", "src/credentials/form.ts"]) {
    assert.equal(detectMaterialSecret(path, "plain text\n"), null, path);
    assert.equal(contextFileSkip(path), null, path);
  }
});
