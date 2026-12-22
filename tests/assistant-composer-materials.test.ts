import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PermissionCheckRequest } from "@molis-ai/molis-work-contracts/platform/permissions";
import { type MaterialRef, type MaterialsCaptureResult, type MaterialsOpenResult, type MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND, workspaceFileSubjectId, workspaceFolderRevision } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { AssistantStore, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale, localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import { connectorAssistantModel, untilSetup } from "./fixtures/connector-assistant-model.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pageText } from "./fixtures/page-text.js";
import { addProjectFolder, changeProjectDirectories, setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { assertPinnedMaterialNotCredential, checkMaterialEdition, composerPickFailure, readComposerMaterials } from "../apps/local-host/dist/assistant/assistant-attachments.js";

installHostUiText();

const unusedPorts = {
  personalSpace,
  pages: async () => ["home"],
  host: async () => { throw new Error("unused"); },
  authority: async () => { throw new Error("unused"); },
};

test("readComposerMaterials maps a #symbol pick failure (cause === undefined) to workbench.assistant-reference.unreadable instead of common.error.internal", async () => {
  const material = {
    material_id: "sym-1",
    kind: "object" as const,
    title: "render (app.ts)",
    explicit: true,
    reference: {
      material: {
        subject: { kind: "workspace_file", id: "ws:src/app.ts" },
        pin: { mode: "current" as const, read_revision: "rev-1" },
        range: { anchor: "render", line: 12 },
      },
    },
  };
  let readCalled = 0;
  const ports = {
    ...unusedPorts,
    async readMaterial() {
      readCalled += 1;
      throw new Error("readMaterial should not run when symbol lookup is unavailable");
    },
  };

  for (const locale of ["zh", "en", "ja"] as const) {
    const readText = pageText(locale);
    let caught: unknown;
    try {
      await runWithLocale(locale, () => readComposerMaterials([material], { project_ref: personalPartition }, ports));
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof ActionError, `expected ActionError for locale ${locale}`);
    assert.equal(caught.code, "assistant.invalid");
    assert.equal(caught.text_key, "workbench.assistant.error.materials-unreadable");
    const unreadable = (caught.details as { unreadable?: Array<{ material_id: string; code: string; reason: string }> })?.unreadable;
    assert.deepEqual(unreadable, [{
      material_id: "sym-1",
      code: "assistant.invalid",
      reason: readText("workbench.assistant-reference.unreadable", { title: "render (app.ts)" }),
    }]);
    assert.notEqual(unreadable[0]!.reason, readText("common.error.internal"));
  }
  assert.equal(readCalled, 0);
});

test("composerPickFailure maps every cause-less failure_kind to an owner dictionary key and preserves thrown causes", () => {
  const cases = [
    ["not_found", "assistant.not_found", "workbench.assistant-reference.missing", { title: "spec.md" }],
    ["forbidden", "assistant.scope", "workbench.assistant.error.material-scope", undefined],
    ["changed", "assistant.stale", "workbench.assistant-source.changed", undefined],
    ["unavailable", "assistant.invalid", "workbench.assistant-reference.unreadable", { title: "spec.md" }],
  ] as const;

  for (const [failure_kind, expectedCode, expectedKey, expectedArgs] of cases) {
    const mapped = composerPickFailure({ failure_kind, title: "spec.md" });
    assert.equal(mapped.code, expectedCode, failure_kind);
    assert.equal(mapped.text_key, expectedKey, failure_kind);
    for (const locale of ["zh", "en", "ja"] as const) {
      const readText = pageText(locale);
      const body = localizeActionErrorResponse(mapped, locale).body;
      assert.equal(body.code, expectedCode);
      assert.equal(body.error, readText(expectedKey, expectedArgs));
      assert.notEqual(body.error, readText("common.error.internal"));
    }
  }

  const readerRefusal = new ActionError("actions.forbidden", "Denied by reader", {
    kind: "forbidden",
    text_key: "common.error.forbidden",
  });
  const preserved = composerPickFailure({ failure_kind: "forbidden", title: "secret.txt", cause: readerRefusal });
  assert.equal(preserved, readerRefusal);
});

test("readComposerMaterials preserves reader-thrown ActionError causes in details.unreadable", async () => {
  const material = {
    material_id: "file-1",
    kind: "object" as const,
    title: "notes.txt",
    explicit: true,
    reference: {
      material: {
        subject: { kind: "workspace_file", id: "ws:notes.txt" },
        pin: { mode: "current" as const, read_revision: "rev-1" },
      },
    },
  };
  const ports = {
    ...unusedPorts,
    async readMaterial() {
      throw new ActionError("actions.forbidden", "Path denied", { kind: "forbidden", text_key: "common.error.forbidden" });
    },
  };

  let caught: unknown;
  try {
    await runWithLocale("en", () => readComposerMaterials([material], { project_ref: personalPartition }, ports));
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ActionError);
  assert.equal(caught.code, "assistant.invalid");
  assert.deepEqual((caught.details as { unreadable?: unknown })?.unreadable, [{
    material_id: "file-1",
    code: "actions.forbidden",
    reason: pageText("en")("common.error.forbidden"),
  }]);
});

test("readComposerMaterials and checkMaterialEdition refuse snapshot/fixed credential workspace refs under C-03 before calling readMaterial", async t => {
  const version = { version_uuid: randomUUID() };
  const credentialRefs: readonly [string, MaterialRef][] = [
    ["snapshot .env", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:.env" }, pin: { mode: "snapshot", version } }],
    ["snapshot .env.local", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:sub/.env.local" }, pin: { mode: "snapshot", version } }],
    ["snapshot .ssh/id_rsa", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:.ssh/id_rsa" }, pin: { mode: "snapshot", version } }],
    ["snapshot signing.key", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:keys/signing.key" }, pin: { mode: "snapshot", version } }],
    ["snapshot private.pem", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:tls/private.pem" }, pin: { mode: "snapshot", version } }],
    ["snapshot .aws/credentials", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:.aws/credentials" }, pin: { mode: "snapshot", version } }],
    ["snapshot .config/gcloud", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:.config/gcloud/adc.json" }, pin: { mode: "snapshot", version } }],
    ["fixed .env", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:.env" }, pin: { mode: "fixed", version } }],
    ["fixed signing.key", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:signing.key" }, pin: { mode: "fixed", version } }],
  ];
  const isC03Forbidden = (error: unknown): boolean =>
    error instanceof ActionError && error.code === "actions.forbidden" && error.text_key === "common.error.forbidden" && error.details?.floor === "C-03";

  let readCalled = 0;
  const ports = {
    ...unusedPorts,
    async readMaterial(_project: unknown, ref: MaterialRef): Promise<MaterialsReadResult> {
      readCalled += 1;
      return { ref, title: ref.subject.id.split("/").at(-1) ?? "file", read_revision: "rev-ok", comparable: true, state: "ok", text: "safe content" };
    },
  };

  for (const [label, ref] of credentialRefs) {
    assert.throws(() => assertPinnedMaterialNotCredential(ref), isC03Forbidden, `direct guard refuses ${label}`);
    for (const locale of ["zh", "en", "ja"] as const) {
      let caught: unknown;
      try {
        await runWithLocale(locale, () => readComposerMaterials([{
          material_id: `pick-${label}`,
          kind: "object",
          title: label,
          explicit: true,
          reference: { material: ref },
        }], { project_ref: personalPartition }, ports));
      } catch (error) {
        caught = error;
      }
      assert.ok(caught instanceof ActionError, `${label} (${locale}) throws ActionError`);
      assert.equal(caught.code, "assistant.invalid");
      assert.equal(caught.text_key, "workbench.assistant.error.materials-unreadable");
      assert.deepEqual((caught.details as { unreadable?: unknown })?.unreadable, [{
        material_id: `pick-${label}`,
        code: "actions.forbidden",
        reason: pageText(locale)("common.error.forbidden"),
      }], `${label} (${locale}) reports actions.forbidden`);
    }
  }

  // Re-reading a stored round material referencing a credential snapshot is also C-03 refused before hitting readMaterial.
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  t.after(() => store.close());
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Pinned", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const envSnapshotRef: MaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:.env" }, pin: { mode: "snapshot", version } };
  await assert.rejects(
    checkMaterialEdition(work, {
      material_id: "stored-env",
      kind: "object",
      title: ".env",
      explicit: true,
      object: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: "ws:.env", version: "digest-1" },
      text: "SECRET=1",
      reading: {
        source: "picked",
        excerpt: false,
        read: { via: "materials.read", pick: { ref: envSnapshotRef, title: ".env" }, ref: envSnapshotRef, revision: "digest-1", title: ".env", partial: false },
      },
    }, ports),
    isC03Forbidden,
  );
  assert.equal(readCalled, 0, "readMaterial must not run for any refused credential snapshot/fixed ref");

  // Non-credential pinned workspace refs (ordinary files, .env.example, cert.pem) continue to read cleanly.
  for (const id of ["ws:README.md", "ws:.env.example", "ws:cert.pem"]) {
    const safeRef: MaterialRef = { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id }, pin: { mode: "snapshot", version } };
    assert.doesNotThrow(() => assertPinnedMaterialNotCredential(safeRef));
    const [resolved] = await readComposerMaterials([{
      material_id: `safe-${id}`,
      kind: "object",
      title: id,
      explicit: true,
      reference: { material: safeRef },
    }], { project_ref: personalPartition }, ports);
    assert.equal(resolved!.text, "safe content");
  }
  assert.equal(readCalled, 3);

  // Re-reading a stored project-knowledge `workspace_folder` material probes `readMaterial` with a valid folder revision and propagates C-03 refusal.
  const folderProbes: MaterialRef[] = [];
  await assert.rejects(
    checkMaterialEdition(work, {
      material_id: "stored-gcloud-folder",
      kind: "object",
      title: "gcloud",
      explicit: true,
      object: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: "ws:gcloud", version: "rev-1" },
      reference: { subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: "ws:gcloud" } },
      text: "adc.json",
      reading: { source: "project-knowledge", subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: "ws:gcloud" }, remaining: 0, excerpt: false },
    }, {
      ...unusedPorts,
      scopeActions: async () => ({
        discover: async () => [],
        invoke: async () => { throw new Error("knowledge.read must not run after C-03 refusal"); },
      }) as never,
      async readMaterial(_project, ref) {
        folderProbes.push(ref);
        throw new ActionError("actions.forbidden", "Workspace path failed C-03", { text_key: "common.error.forbidden", details: { floor: "C-03" } });
      },
    }),
    isC03Forbidden,
  );
  assert.deepEqual(folderProbes, [{
    subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: "ws:gcloud" },
    pin: { mode: "current", read_revision: "0".repeat(64) },
  }]);
});

test("Assistant @ workspace material reads enforce C-03 on live, snapshot, and fixed refs while normal picks and direct human materials-http previews succeed", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Assistant C-03 Materials");
  const prefix = `/projects/${project.project_id}`;

  const scratch = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-c03-")));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const workspaceDir = join(scratch, "repo");
  const sshRootDir = join(scratch, ".ssh");
  await mkdir(join(workspaceDir, ".ssh"), { recursive: true });
  await mkdir(join(workspaceDir, ".aws"), { recursive: true });
  await mkdir(join(workspaceDir, "src"), { recursive: true });
  await mkdir(sshRootDir, { recursive: true });

  const envSecret = "SUPER_SECRET_ENV_VALUE=never-leak-env\n";
  const localEnvSecret = "LOCAL_SECRET_TOKEN=never-leak-local\n";
  const largeEnvSecret = `PROD_SECRET_WINDOW=${"S".repeat(256 * 1024 + 256)}\n`;
  const sshKeySecret = "synthetic-openssh-key-fixture-NEVER_LEAK_SSH_KEY\n";
  const signingKeySecret = "synthetic-signing-key-fixture-NEVER_LEAK_SIGNING_KEY\n";
  const awsSecret = "[default]\naws_secret_access_key=NEVER_LEAK_AWS\n";
  const sshRootConfigSecret = "Host prod\nIdentityFile NEVER_LEAK_SSH_ROOT_CONFIG\n";
  const readmeBody = "line1\nNORMAL_README_CONTENT_42\nline3\n";
  const largePublicBody = `PUBLIC_WINDOW_LINE\n${"P".repeat(256 * 1024 + 256)}\n`;
  const envExampleBody = "API_KEY=example-placeholder\n";
  const publicCertBody = "-----BEGIN CERTIFICATE-----\nPUBLIC_CERT_OK\n-----END CERTIFICATE-----\n";
  const srcIndexBody = "export const ok = true;\n";

  await writeFile(join(workspaceDir, ".env"), envSecret);
  await writeFile(join(workspaceDir, ".env.local"), localEnvSecret);
  await writeFile(join(workspaceDir, ".env.production"), largeEnvSecret);
  await writeFile(join(workspaceDir, ".ssh", "id_rsa"), sshKeySecret);
  await writeFile(join(workspaceDir, "signing.key"), signingKeySecret);
  await writeFile(join(workspaceDir, ".aws", "credentials"), awsSecret);
  await writeFile(join(workspaceDir, "README.md"), readmeBody);
  await writeFile(join(workspaceDir, "large.txt"), largePublicBody);
  await writeFile(join(workspaceDir, ".env.example"), envExampleBody);
  await writeFile(join(workspaceDir, "cert.pem"), publicCertBody);
  await writeFile(join(workspaceDir, "src", "index.ts"), srcIndexBody);
  await writeFile(join(sshRootDir, "config"), sshRootConfigSecret);

  const repoFolder = await setProjectDefaultFolder(f.web, project.project_id, workspaceDir);
  const sshRootFolder = await addProjectFolder(f.web, project.project_id, sshRootDir);

  const model = await connectorAssistantModel(
    t,
    f.home,
    () => "Checked the allowed project materials.",
    f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog),
  );

  // 1. Direct human non-AI reads & captures through `materials-http.ts` stay completely unaffected for credential files.
  const openAsHuman = async (workspaceId: string, segments: readonly string[]) => {
    const opened = await f.web.post<MaterialsOpenResult>(`${prefix}/api/materials/open`, { workspace_id: workspaceId, path: [...segments] });
    assert.equal(opened.result.outcome, "text", `direct human materials.open succeeds for ${segments.join("/")}`);
    return opened.result;
  };
  const openedEnv = await openAsHuman(repoFolder.workspace_id, [".env"]);
  assert.equal(openedEnv.text, envSecret);
  const openedSshKey = await openAsHuman(repoFolder.workspace_id, [".ssh", "id_rsa"]);
  assert.equal(openedSshKey.text, sshKeySecret);
  const openedSigningKey = await openAsHuman(repoFolder.workspace_id, ["signing.key"]);
  assert.equal(openedSigningKey.text, signingKeySecret);
  const openedSshRootConfig = await openAsHuman(sshRootFolder.workspace_id, ["config"]);
  assert.equal(openedSshRootConfig.text, sshRootConfigSecret);
  const openedReadme = await openAsHuman(repoFolder.workspace_id, ["README.md"]);
  assert.equal(openedReadme.text, readmeBody);
  const openedEnvExample = await openAsHuman(repoFolder.workspace_id, [".env.example"]);
  const openedPublicCert = await openAsHuman(repoFolder.workspace_id, ["cert.pem"]);

  // Direct human non-AI `GET /api/materials/content` and `POST /api/materials/read` still read `.env` and `.ssh/id_rsa`.
  const envLiveRef: MaterialRef = {
    subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, [".env"]) },
    pin: { mode: "current", read_revision: openedEnv.fingerprint },
  };
  const humanReadEnv = await f.web.post<MaterialsReadResult>(`${prefix}/api/materials/read`, { ref: envLiveRef, mode: "text" });
  assert.equal(humanReadEnv.text, envSecret, "direct human materials.read on .env succeeds");
  const largeEnvLiveRef: MaterialRef = {
    subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, [".env.production"]) },
    pin: { mode: "current", read_revision: "size:0" },
  };
  const humanReadLargeEnv = await f.web.post<MaterialsReadResult>(`${prefix}/api/materials/read`, { ref: largeEnvLiveRef, mode: "text" });
  assert.ok(humanReadLargeEnv.text?.startsWith("PROD_SECRET_WINDOW="), "direct human windowed materials.read on large .env.production succeeds");
  assert.ok(humanReadLargeEnv.window?.next_cursor, "large .env.production spans multiple windows");
  const humanPreviewEnv = await f.web.get<{ data?: string }>(`${prefix}/api/materials/content?id=${encodeURIComponent(envLiveRef.subject.id)}`);
  assert.equal(humanPreviewEnv.data, envSecret, "direct human materials/content preview on .env succeeds");
  const humanPreviewKey = await f.web.get<{ data?: string }>(`${prefix}/api/materials/content?id=${encodeURIComponent(workspaceFileSubjectId(repoFolder.workspace_id, [".ssh", "id_rsa"]))}`);
  assert.equal(humanPreviewKey.data, sshKeySecret, "direct human materials/content preview on .ssh/id_rsa succeeds");

  // Capture human snapshots (whole & selection) of credential files and a normal file.
  const captureSnapshot = async (workspaceId: string, segments: readonly string[], fingerprint: string, range?: { start: number; end: number }) => {
    const captured = await f.web.post<MaterialsCaptureResult>(`${prefix}/api/materials/capture`, {
      workspace_id: workspaceId,
      path: [...segments],
      fingerprint,
      ...(range ?? {}),
    });
    return captured.ref;
  };
  const envSnapshotRef = await captureSnapshot(repoFolder.workspace_id, [".env"], openedEnv.fingerprint);
  const sshKeySnapshotRef = await captureSnapshot(repoFolder.workspace_id, [".ssh", "id_rsa"], openedSshKey.fingerprint);
  const signingKeySelectionRef = await captureSnapshot(repoFolder.workspace_id, ["signing.key"], openedSigningKey.fingerprint, { start: 0, end: 24 });
  const sshRootConfigSnapshotRef = await captureSnapshot(sshRootFolder.workspace_id, ["config"], openedSshRootConfig.fingerprint);
  const readmeSnapshotRef = await captureSnapshot(repoFolder.workspace_id, ["README.md"], openedReadme.fingerprint);

  // `fixed` pins naming credential workspace paths (including under a linked `.ssh` root) must also be C-03 refused (`actions.forbidden`),
  // never falling through to `artifacts` (`actions.subject_unavailable`).
  const envFixedRef: MaterialRef = {
    subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, [".env"]) },
    pin: { mode: "fixed", version: { version_uuid: randomUUID() } },
  };
  const signingKeyFixedRef: MaterialRef = {
    subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, ["signing.key"]) },
    pin: { mode: "fixed", version: { version_uuid: randomUUID() } },
  };
  const sshRootConfigFixedRef: MaterialRef = {
    subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(sshRootFolder.workspace_id, ["config"]) },
    pin: { mode: "fixed", version: { version_uuid: randomUUID() } },
  };

  // Spy on real UPS checks to prove live `@`-picked workspace reads go through `bindLocalWebProjectAiActions` (`subject.kind === "assistant"`).
  const permissions = f.host.permissions!.service;
  const seenChecks: PermissionCheckRequest[] = [];
  const originalCheck = permissions.check.bind(permissions);
  t.mock.method(permissions, "check", (request: PermissionCheckRequest) => {
    seenChecks.push(request);
    return originalCheck(request);
  });

  const pickMaterial = (material_id: string, title: string, ref: MaterialRef) => ({
    material_id,
    kind: "object" as const,
    title,
    explicit: true,
    object: { kind: ref.subject.kind, id: ref.subject.id },
    reference: { material: ref },
  });
  const sendMaterials = async (materials: unknown[]) => {
    const response = await f.request(`${prefix}/api/assistant/send`, {
      method: "POST",
      headers: { "accept-language": "en" },
      body: { request_id: randomUUID(), text: "Summarize the picked material", materials },
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };

  // 2. Every C-03 credential pick (live file, line range, folder, absent credential, snapshot, selection snapshot, credential-root snapshot, fixed artifact) is refused and never reaches the model.
  const dummyHash = "0".repeat(64);
  const refusedCases: readonly [string, MaterialRef][] = [
    ["live .env", envLiveRef],
    ["live .env line range", { ...envLiveRef, range: { line: 1, length: 1 } }],
    ["live .env.local", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, [".env.local"]) }, pin: { mode: "current", read_revision: dummyHash } }],
    ["live large .env.production", largeEnvLiveRef],
    ["live .ssh/id_rsa", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, [".ssh", "id_rsa"]) }, pin: { mode: "current", read_revision: openedSshKey.fingerprint } }],
    ["live signing.key", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, ["signing.key"]) }, pin: { mode: "current", read_revision: openedSigningKey.fingerprint } }],
    ["live .aws/credentials", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, [".aws", "credentials"]) }, pin: { mode: "current", read_revision: dummyHash } }],
    ["live absent id_ed25519", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, ["id_ed25519"]) }, pin: { mode: "current", read_revision: dummyHash } }],
    ["live .ssh folder", { subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, [".ssh"]) }, pin: { mode: "current", read_revision: await workspaceFolderRevision([]) } }],
    ["live linked .ssh root config", { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(sshRootFolder.workspace_id, ["config"]) }, pin: { mode: "current", read_revision: openedSshRootConfig.fingerprint } }],
    ["snapshot .env", envSnapshotRef],
    ["snapshot .ssh/id_rsa", sshKeySnapshotRef],
    ["selection snapshot signing.key", signingKeySelectionRef],
    ["snapshot linked .ssh root config", sshRootConfigSnapshotRef],
    ["fixed .env", envFixedRef],
    ["fixed signing.key", signingKeyFixedRef],
    ["fixed linked .ssh root config", sshRootConfigFixedRef],
  ];

  for (const [label, ref] of refusedCases) {
    const materialId = `refused-${label.replace(/[^a-z0-9]+/gi, "-")}`;
    const reply = await sendMaterials([pickMaterial(materialId, label, ref)]);
    assert.equal(reply.status, 400, `${label} must be refused: ${JSON.stringify(reply.body)}`);
    assert.equal(reply.body.code, "assistant.invalid", label);
    assert.deepEqual(
      (reply.body.details as { unreadable?: unknown })?.unreadable,
      [{ material_id: materialId, code: "actions.forbidden", reason: pageText("en")("common.error.forbidden") }],
      `${label} must report actions.forbidden`,
    );
  }
  // Project-knowledge workspace picks (`reference: { subject }`) naming credential files or a linked `.ssh` root are also C-03 refused.
  for (const [label, subjectId] of [
    ["knowledge .env", workspaceFileSubjectId(repoFolder.workspace_id, [".env"])],
    ["knowledge .ssh/id_rsa", workspaceFileSubjectId(repoFolder.workspace_id, [".ssh", "id_rsa"])],
    ["knowledge linked .ssh root config", workspaceFileSubjectId(sshRootFolder.workspace_id, ["config"])],
  ] as const) {
    const materialId = `refused-${label.replace(/[^a-z0-9]+/gi, "-")}`;
    const reply = await sendMaterials([{
      material_id: materialId,
      kind: "object",
      title: label,
      explicit: true,
      object: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: subjectId },
      reference: { subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: subjectId } },
    }]);
    assert.equal(reply.status, 400, `${label} must be refused: ${JSON.stringify(reply.body)}`);
    assert.equal(reply.body.code, "assistant.invalid", label);
    assert.deepEqual(
      (reply.body.details as { unreadable?: unknown })?.unreadable,
      [{ material_id: materialId, code: "actions.forbidden", reason: pageText("en")("common.error.forbidden") }],
      `${label} must report actions.forbidden`,
    );
  }
  assert.equal(model.requests.length, 0, "no model request ran for any refused credential pick");
  assert.equal(model.allRequests.length, 0, "no background model request ran for any refused credential pick");
  assert.deepEqual((await f.web.get<{ items: unknown[] }>(`${prefix}/api/assistant/works`)).items, [], "no work created on refused picks");
  assert.ok(
    seenChecks.some(req => req.subject.kind === "assistant" && req.resourcePath === join(workspaceDir, ".env")),
    "live .env read checked UPS as principal.kind === assistant with resolved resourcePath",
  );
  assert.ok(
    seenChecks.some(req => req.subject.kind === "assistant" && req.resourcePath === join(workspaceDir, ".ssh", "id_rsa")),
    "live .ssh/id_rsa read checked UPS as principal.kind === assistant with resolved resourcePath",
  );

  // A missing `fixed` pin for a normal file passes C-03 and reaches the materials service (`actions.subject_unavailable`, not `actions.forbidden`).
  const missingNormalFixed = await sendMaterials([pickMaterial("missing-fixed-readme", "README.md", {
    subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, ["README.md"]) },
    pin: { mode: "fixed", version: { version_uuid: randomUUID() } },
  })]);
  assert.equal(missingNormalFixed.status, 400);
  assert.equal(
    ((missingNormalFixed.body.details as { unreadable?: Array<{ code: string }> })?.unreadable)?.[0]?.code,
    "actions.subject_unavailable",
  );

  // 3. Normal workspace `@`-picked materials (file, line range, .env.example, cert.pem, folder, snapshot) read cleanly into an Assistant round.
  const readmeLiveRef: MaterialRef = {
    subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, ["README.md"]) },
    pin: { mode: "current", read_revision: openedReadme.fingerprint },
  };
  const normalReply = await sendMaterials([
    pickMaterial("norm-readme", "README.md", readmeLiveRef),
    pickMaterial("norm-range", "README.md (L2)", { ...readmeLiveRef, range: { line: 2, length: 1 } }),
    pickMaterial("norm-example", ".env.example", {
      subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, [".env.example"]) },
      pin: { mode: "current", read_revision: openedEnvExample.fingerprint },
    }),
    pickMaterial("norm-cert", "cert.pem", {
      subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, ["cert.pem"]) },
      pin: { mode: "current", read_revision: openedPublicCert.fingerprint },
    }),
    pickMaterial("norm-folder", "src/", {
      subject: { kind: WORKSPACE_FOLDER_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, ["src"]) },
      pin: { mode: "current", read_revision: await workspaceFolderRevision([{ name: "index.ts", kind: "file" }]) },
    }),
    pickMaterial("norm-snapshot", "README snapshot", readmeSnapshotRef),
    pickMaterial("norm-large", "large.txt", {
      subject: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(repoFolder.workspace_id, ["large.txt"]) },
      pin: { mode: "current", read_revision: "size:0" },
    }),
    {
      material_id: "norm-knowledge-readme",
      kind: "object",
      title: "README.md (knowledge)",
      explicit: true,
      object: { kind: WORKSPACE_FILE_SUBJECT_KIND, id: readmeLiveRef.subject.id },
      reference: { subject: readmeLiveRef.subject },
    },
  ]);
  assert.equal(normalReply.status, 200, JSON.stringify(normalReply.body));
  const sent = normalReply.body as unknown as AssistantSendResult;
  const completed = await untilSetup(async () => {
    const view = await f.web.get<AssistantWorkView>(`${prefix}/api/assistant/works/${sent.work.work_id}`);
    return view.work.state === "completed" ? view : undefined;
  }, "assistant round completes with normal workspace picks");
  assert.equal(completed.work.state, "completed");
  assert.equal(model.requests.length, 1);

  const serializedPrompt = JSON.stringify(model.requests[0]);
  assert.ok(serializedPrompt.includes("NORMAL_README_CONTENT_42"), "normal README enters model prompt");
  assert.ok(serializedPrompt.includes("large.txt"), "normal large windowed file enters round as an on-demand material");
  assert.ok(serializedPrompt.includes("API_KEY=example-placeholder"), ".env.example enters model prompt");
  assert.ok(serializedPrompt.includes("PUBLIC_CERT_OK"), "cert.pem enters model prompt");
  assert.ok(serializedPrompt.includes("index.ts"), "src/ folder listing enters model prompt");
  for (const secret of ["never-leak-env", "never-leak-local", "PROD_SECRET_WINDOW", "NEVER_LEAK_SSH_KEY", "NEVER_LEAK_SIGNING_KEY", "NEVER_LEAK_AWS", "NEVER_LEAK_SSH_ROOT_CONFIG"]) {
    assert.ok(!serializedPrompt.includes(secret), `secret ${secret} must never enter model prompt`);
  }

  // Re-opening normal workspace picks (live, windowed large file, and project-knowledge workspace file) from the completed round still works.
  const reopened = await f.web.get<{ material: { text?: string } }>(`${prefix}/api/assistant/works/${sent.work.work_id}/materials/norm-readme`);
  assert.equal(reopened.material.text, readmeBody);
  const reopenedLarge = await f.web.get<{ material: { text?: string; truncated?: boolean } }>(`${prefix}/api/assistant/works/${sent.work.work_id}/materials/norm-large`);
  assert.ok(reopenedLarge.material.text?.startsWith("PUBLIC_WINDOW_LINE\n"), "windowed large file text was read cleanly");
  assert.equal(reopenedLarge.material.truncated, true);
  const reopenedKnowledge = await f.web.get<{ material: { text?: string } }>(`${prefix}/api/assistant/works/${sent.work.work_id}/materials/norm-knowledge-readme`);
  assert.equal(reopenedKnowledge.material.text, readmeBody);

  // Direct human non-AI `materials-http.ts` preview of `.env` remains unaffected afterwards.
  const humanPreviewAfter = await f.web.get<{ data?: string }>(`${prefix}/api/materials/content?id=${encodeURIComponent(envLiveRef.subject.id)}`);
  assert.equal(humanPreviewAfter.data, envSecret);
});

test("Assistant @ C-03 closes workspace_folder knowledge picks, symlinked/escaping/dangling snapshots, and unlinked credential-root snapshots", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Assistant C-03 Bypasses");
  const prefix = `/projects/${project.project_id}`;

  const scratch = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-c03-bypasses-")));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const workspaceDir = join(scratch, "repo");
  const configRootDir = join(scratch, ".config");
  const sshRootDir = join(scratch, ".ssh");
  const outsideFile = join(scratch, "outside-secret.txt");

  await mkdir(join(workspaceDir, "src"), { recursive: true });
  await mkdir(join(configRootDir, "gcloud"), { recursive: true });
  await mkdir(join(sshRootDir, "sub"), { recursive: true });

  const gcloudSecret = "{\"client_secret\":\"NEVER_LEAK_GCLOUD_FOLDER\"}\n";
  const sshPrivSecret = "NEVER_LEAK_UNLINKED_SSH_PRIV\n";
  const sshIdRsaSecret = "NEVER_LEAK_SYMLINK_ID_RSA\n";
  const outsideSecret = "NEVER_LEAK_ESCAPING_OUTSIDE\n";
  const notesBody = "Initial safe notes content\n";
  const readmeBody = "Safe README after unlink\n";

  await writeFile(join(configRootDir, "gcloud", "adc.json"), gcloudSecret);
  await writeFile(join(sshRootDir, "my_priv"), sshPrivSecret);
  await writeFile(join(sshRootDir, "id_rsa"), sshIdRsaSecret);
  await writeFile(join(sshRootDir, "sub", "nested"), "NEVER_LEAK_SSH_SUB\n");
  await writeFile(outsideFile, outsideSecret);
  await writeFile(join(workspaceDir, "notes.txt"), notesBody);
  await writeFile(join(workspaceDir, "README.md"), readmeBody);
  await writeFile(join(workspaceDir, "src", "index.ts"), "export const v = 1;\n");
  await symlink(sshRootDir, join(workspaceDir, "link-ssh-dir"));
  await symlink(join(sshRootDir, "id_rsa"), join(workspaceDir, "link-id-rsa.txt"));

  const repoFolder = await setProjectDefaultFolder(f.web, project.project_id, workspaceDir);
  const configFolder = await addProjectFolder(f.web, project.project_id, configRootDir);
  const sshRootFolder = await addProjectFolder(f.web, project.project_id, sshRootDir);

  const model = await connectorAssistantModel(
    t,
    f.home,
    () => "Done.",
    f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog),
  );

  const permissions = f.host.permissions!.service;
  const seenChecks: PermissionCheckRequest[] = [];
  const originalCheck = permissions.check.bind(permissions);
  t.mock.method(permissions, "check", (request: PermissionCheckRequest) => {
    seenChecks.push(request);
    return originalCheck(request);
  });

  const openAndCapture = async (workspaceId: string, segments: readonly string[]) => {
    const opened = await f.web.post<MaterialsOpenResult>(`${prefix}/api/materials/open`, { workspace_id: workspaceId, path: [...segments] });
    assert.equal(opened.result.outcome, "text");
    const captured = await f.web.post<MaterialsCaptureResult>(`${prefix}/api/materials/capture`, {
      workspace_id: workspaceId,
      path: [...segments],
      fingerprint: opened.result.fingerprint,
    });
    return captured.ref;
  };
  const sendMaterials = async (materials: unknown[]) => {
    const response = await f.request(`${prefix}/api/assistant/send`, {
      method: "POST",
      headers: { "accept-language": "en" },
      body: { request_id: randomUUID(), text: "Inspect attached material", materials },
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const pickMaterial = (material_id: string, title: string, ref: MaterialRef) => ({
    material_id,
    kind: "object" as const,
    title,
    explicit: true,
    object: { kind: ref.subject.kind, id: ref.subject.id },
    reference: { material: ref },
  });
  const pickKnowledge = (material_id: string, title: string, kind: string, id: string) => ({
    material_id,
    kind: "object" as const,
    title,
    explicit: true,
    object: { kind, id },
    reference: { subject: { kind, id } },
  });

  // (a) Knowledge picks (`reference: { subject }`) for BOTH `workspace_folder` and `workspace_file` check linked folder canonical_path + symlinks.
  const refusedKnowledgePicks: readonly [string, string, string, boolean][] = [
    ["knowledge workspace_folder .config/gcloud", WORKSPACE_FOLDER_SUBJECT_KIND, workspaceFileSubjectId(configFolder.workspace_id, ["gcloud"]), true],
    ["knowledge workspace_folder .ssh/sub", WORKSPACE_FOLDER_SUBJECT_KIND, workspaceFileSubjectId(sshRootFolder.workspace_id, ["sub"]), true],
    ["knowledge workspace_folder linked .ssh root", WORKSPACE_FOLDER_SUBJECT_KIND, sshRootFolder.workspace_id, true],
    ["knowledge workspace_folder symlink to .ssh", WORKSPACE_FOLDER_SUBJECT_KIND, workspaceFileSubjectId(repoFolder.workspace_id, ["link-ssh-dir"]), false],
    ["knowledge workspace_file symlink to .ssh/id_rsa", WORKSPACE_FILE_SUBJECT_KIND, workspaceFileSubjectId(repoFolder.workspace_id, ["link-id-rsa.txt"]), false],
  ];
  for (const [label, kind, subjectId, expectCommonForbidden] of refusedKnowledgePicks) {
    const materialId = `refused-${label.replace(/[^a-z0-9]+/gi, "-")}`;
    const reply = await sendMaterials([pickKnowledge(materialId, label, kind, subjectId)]);
    assert.equal(reply.status, 400, `${label} must be refused: ${JSON.stringify(reply.body)}`);
    assert.equal(reply.body.code, "assistant.invalid", label);
    const unreadable = (reply.body.details as { unreadable?: Array<{ material_id: string; code: string; reason: string }> })?.unreadable;
    assert.equal(unreadable?.length, 1, label);
    assert.equal(unreadable![0]!.material_id, materialId, label);
    assert.equal(unreadable![0]!.code, "actions.forbidden", label);
    if (expectCommonForbidden) {
      assert.equal(unreadable![0]!.reason, pageText("en")("common.error.forbidden"), label);
    }
  }
  assert.ok(
    seenChecks.some(req => req.subject.kind === "assistant" && req.resourcePath === join(configRootDir, "gcloud")),
    "workspace_folder knowledge pick checked UPS as principal.kind === assistant with resolved .config/gcloud path",
  );

  // (b) Pinned workspace snapshot whose on-disk path becomes a credential, escaping, or dangling symlink is refused via realpathSync.
  const notesSnapshotRef = await openAndCapture(repoFolder.workspace_id, ["notes.txt"]);
  for (const [label, target] of [
    ["symlink to .ssh/id_rsa", join(sshRootDir, "id_rsa")],
    ["escaping symlink outside root", outsideFile],
    ["dangling symlink", join(scratch, "missing-target-never-created")],
  ] as const) {
    await unlink(join(workspaceDir, "notes.txt"));
    await symlink(target, join(workspaceDir, "notes.txt"));
    const materialId = `symlink-snapshot-${label.replace(/[^a-z0-9]+/gi, "-")}`;
    const reply = await sendMaterials([pickMaterial(materialId, "notes.txt", notesSnapshotRef)]);
    assert.equal(reply.status, 400, `${label} must be refused: ${JSON.stringify(reply.body)}`);
    assert.deepEqual(
      (reply.body.details as { unreadable?: unknown })?.unreadable,
      [{ material_id: materialId, code: "actions.forbidden", reason: pageText("en")("common.error.forbidden") }],
      `${label} must report C-03 actions.forbidden`,
    );
  }
  await unlink(join(workspaceDir, "notes.txt"));

  // (c) Capture-time c03_sensitive safeguard persists in SQLite so unlinking a credential root still refuses AI while human reads still work.
  const sshPrivSnapshotRef = await openAndCapture(sshRootFolder.workspace_id, ["my_priv"]);
  const readmeSnapshotRef = await openAndCapture(repoFolder.workspace_id, ["README.md"]);

  // Unlink `.ssh` root from the project.
  await changeProjectDirectories(f.web, project.project_id, "remove", { workspace_id: sshRootFolder.workspace_id });

  // Direct human read of the captured `.ssh/my_priv` snapshot remains unaffected after unlinking.
  const humanReadAfterUnlink = await f.web.post<MaterialsReadResult>(`${prefix}/api/materials/read`, { ref: sshPrivSnapshotRef, mode: "text" });
  assert.equal(humanReadAfterUnlink.text, sshPrivSecret, "direct human read of credential snapshot still succeeds after unlinking");

  // Assistant send with the unlinked `.ssh/my_priv` snapshot MUST still fail closed with C-03 actions.forbidden.
  const unlinkedCredentialReply = await sendMaterials([pickMaterial("unlinked-ssh-priv", "my_priv", sshPrivSnapshotRef)]);
  assert.equal(unlinkedCredentialReply.status, 400, JSON.stringify(unlinkedCredentialReply.body));
  assert.deepEqual(
    (unlinkedCredentialReply.body.details as { unreadable?: unknown })?.unreadable,
    [{ material_id: "unlinked-ssh-priv", code: "actions.forbidden", reason: pageText("en")("common.error.forbidden") }],
    "unlinking credential root must never fail open for captured snapshots",
  );
  assert.equal(model.requests.length, 0, "no model request ran for any refused bypass case");

  // Normal snapshot whose original regular file was deleted (notes.txt) and normal snapshot (README.md) continue to work cleanly.
  const normalReply = await sendMaterials([
    pickMaterial("deleted-regular-notes-snapshot", "notes.txt", notesSnapshotRef),
    pickMaterial("normal-readme-snapshot", "README.md", readmeSnapshotRef),
  ]);
  assert.equal(normalReply.status, 200, JSON.stringify(normalReply.body));
  const sent = normalReply.body as unknown as AssistantSendResult;
  const completed = await untilSetup(async () => {
    const view = await f.web.get<AssistantWorkView>(`${prefix}/api/assistant/works/${sent.work.work_id}`);
    return view.work.state === "completed" ? view : undefined;
  }, "assistant round completes with safe snapshots");
  assert.equal(completed.work.state, "completed");
  assert.equal(model.requests.length, 1);
  const serializedPrompt = JSON.stringify(model.requests[0]);
  assert.ok(serializedPrompt.includes("Initial safe notes content"));
  assert.ok(serializedPrompt.includes("Safe README after unlink"));
  for (const secret of ["NEVER_LEAK_GCLOUD_FOLDER", "NEVER_LEAK_UNLINKED_SSH_PRIV", "NEVER_LEAK_SYMLINK_ID_RSA", "NEVER_LEAK_ESCAPING_OUTSIDE", "NEVER_LEAK_SSH_SUB"]) {
    assert.ok(!serializedPrompt.includes(secret), `${secret} must never enter model prompt`);
  }
});
