import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createActionMcpPorts, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  DEMO_PROJECT_ID,
  molisWorkHostProjectReference,
  seedDemoBoard,
  syncDocumentFiles,
} from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { openShelfService, SHELF_DOCUMENT_PATH } from "@molis-ai/molis-work-module-shelf";
import {
  createShelfActionHandlers,
  createShelfRouteHandlers,
  SHELF_ACTION_PERMISSIONS,
  SHELF_OWNER_FILES,
  shelfActions as a,
  shelfProjectActions,
  shelfStorePorts,
  type ShelfAdmitActionInput,
} from "@molis-ai/molis-work-module-shelf/surface";
import { createAtomicFileDocument } from "@molis-ai/molis-work-storage";
import { openTestShelfFiles, openTestShelfStore, testShelfRoot } from "./shelf-direct-actions.js";
import { shelfTestAi } from "./shelf-test-ai.js";

function isC03ShelfForbidden(error: unknown): boolean {
  const err = error as { code?: unknown; details?: { floor?: unknown } } | null;
  return err?.code === "shelf.forbidden" && err?.details?.floor === "C-03";
}

test("P1-19 D12 large files are admitted to Shelf as reference_only without copying bytes, excluded from cloud sync, and cleaned up on delete", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-d12-ref-"));
  const previous = process.env.MOLIS_WORK_LOCAL_TOOLS;
  process.env.MOLIS_WORK_LOCAL_TOOLS = "off";
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const human: ActionCallContext = {
    actor_id: "web-user",
    project_id: null,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: SHELF_ACTION_PERMISSIONS,
  };
  const agent: ActionCallContext = {
    actor_id: "agent:assistant",
    project_id: null,
    audience: "agent",
    principal: { kind: "assistant" },
    permissions: SHELF_ACTION_PERMISSIONS,
  };
  const client = host.homeActionClient();
  const humanClient = bindActionClient(client, () => human);
  const agentClient = bindActionClient(client, () => agent);
  try {
    const hugeSize = 64 * 1024 * 1024;
    // Non-human callers cannot forge reference_only admissions.
    await assert.rejects(
      agentClient.invoke(a.admit, { filename: "huge.bin", reference_only: true, size_bytes: hugeSize }),
      { code: "shelf.forbidden" },
    );

    // Direct human / desktop intake admits oversized file as reference_only without writing file bytes into Shelf.
    const { item } = await humanClient.invoke(a.admit, {
      filename: "huge-archive.bin",
      reference_only: true,
      size_bytes: hugeSize,
      mime: "application/octet-stream",
    });
    assert.equal(item.reference_only, true);
    assert.equal(item.size_bytes, hugeSize);
    assert.equal(item.relative_path, "");
    assert.equal(item.preview_text, null);
    assert.equal(existsSync(join(testShelfRoot(home), "files", item.item_id)), false, "no file copy should be written on disk");

    // Reference-only items refuse copy reads and local/AI jobs cleanly.
    await assert.rejects(humanClient.invoke(a.readText, { item_id: item.item_id }), { code: "shelf.missing_output" });
    await assert.rejects(humanClient.invoke(a.file, { item_id: item.item_id }), { code: "shelf.missing_output" });
    await assert.rejects(
      humanClient.invoke(a.fileContent, { subject: { kind: "shelf_item", id: item.item_id } }),
      { code: "shelf.missing_output" },
    );
    const storeWithAi = openTestShelfStore(home, {}, shelfTestAi());
    await assert.rejects(
      storeWithAi.runJob({ recipe: "summarize", item_id: item.item_id }),
      { code: "shelf.invalid" },
    );

    // HTTP route handler forwards reference_only + size_bytes and invokes original registration when body.original is true.
    const bigFile = join(home, "source-large.bin");
    writeFileSync(bigFile, "marker");
    const routeCalls: Array<{ capability: string; input: unknown }> = [];
    const handlers = createShelfRouteHandlers({
      actions: {
        discover: async () => [],
        discoverOne: async () => undefined,
        async invoke(definition, input) {
          routeCalls.push({ capability: definition.capability_id, input });
          if (definition.capability_id === a.admit.capability_id) {
            return await humanClient.invoke(a.admit, input as ShelfAdmitActionInput) as never;
          }
          if (definition.capability_id === a.original.capability_id) {
            return { registered: true as const } as never;
          }
          if (definition.capability_id === a.snapshot.capability_id) {
            return await humanClient.invoke(a.snapshot, {}) as never;
          }
          throw new Error(`unexpected action ${definition.capability_id}`);
        },
      },
    });
    const routed = await handlers["shelf.admit"]!({
      params: {},
      request: {
        method: "POST",
        pathname: "/items",
        query: new URLSearchParams(),
        body: { filename: "source-large.bin", reference_only: true, size_bytes: hugeSize, original: true },
      },
    });
    assert.equal(routed.status, 200);
    assert.equal((routed.body as { original_registered?: boolean }).original_registered, true);
    assert.ok(routeCalls.some(call => call.capability === a.original.capability_id), "original registration must run for reference_only items");

    // Delete cleans up reference_only rows cleanly.
    await humanClient.invoke(a.delete, { item_id: item.item_id });
    assert.equal((await humanClient.invoke(a.snapshot, {})).materials.some(row => row.item_id === item.item_id), false);

    // Cloud sync replica must skip reference_only items (and verifyShelfFileCommit must accept them).
    const syncHome = await mkdtemp(join(tmpdir(), "shelf-d12-sync-"));
    try {
      const root = testShelfRoot(syncHome);
      mkdirSync(root, { recursive: true });
      const syncStore = openShelfService(root, openTestShelfFiles(syncHome), {}, undefined, {
        spaceId: "personal:d12",
        authorize: () => {},
        storage: {
          ...createAtomicFileDocument(join(root, SHELF_DOCUMENT_PATH), () => {}),
          files: syncDocumentFiles(root, SHELF_OWNER_FILES, () => {}, () => {}),
        },
      });
      const refItem = await syncStore.admitFile({ filename: "huge.iso", reference_only: true, size_bytes: hugeSize });
      assert.equal(refItem.reference_only, true);
      assert.equal(syncStore.replica().next(), null, "reference_only item must never queue for cloud sync");
    } finally {
      await rm(syncHome, { recursive: true, force: true });
    }
  } finally {
    if (previous === undefined) delete process.env.MOLIS_WORK_LOCAL_TOOLS; else process.env.MOLIS_WORK_LOCAL_TOOLS = previous;
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("P1-19 D12 C-03 sensitive files are admitted with sensitive flag for the person while blocked from plugins, AI, workflows, MCP, search, AI recipes, project export, and cloud sync", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-d12-sensitive-"));
  const previous = process.env.MOLIS_WORK_LOCAL_TOOLS;
  process.env.MOLIS_WORK_LOCAL_TOOLS = "off";
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const human: ActionCallContext = {
    actor_id: "web-user",
    project_id: null,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: SHELF_ACTION_PERMISSIONS,
  };
  const agent: ActionCallContext = {
    actor_id: "agent:assistant",
    project_id: null,
    audience: "agent",
    principal: { kind: "assistant" },
    permissions: SHELF_ACTION_PERMISSIONS,
  };
  const workflow: ActionCallContext = {
    actor_id: "workflow:runner",
    project_id: null,
    audience: "workflow",
    principal: { kind: "workflow", workflow_id: "wf-1" },
    permissions: SHELF_ACTION_PERMISSIONS,
  };
  const plugin: ActionCallContext = {
    actor_id: "plugin:third-party",
    project_id: null,
    audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: "00000000-0000-4000-8000-000000000099" },
    permissions: SHELF_ACTION_PERMISSIONS,
  };
  const client = host.homeActionClient();
  const humanClient = bindActionClient(client, () => human);
  const agentClient = bindActionClient(client, () => agent);
  const workflowClient = bindActionClient(client, () => workflow);
  try {
    const secretEnv = "API_SECRET=dummy-env-secret-value-987654321\n";
    const secretKey = "DUMMY_SSH_KEY_MATERIAL_TOPSECRETKEYDATA\n";
    const sshConfig = "Host prod\n  IdentityFile ~/.ssh/id_ed25519\n";
    const safeTemplate = "API_SECRET=replace-me\n";

    // Admit `.env`, `id_rsa`, a path-derived `~/.ssh/config` (without explicit sensitive flag), a folder with `.env.local`, and `.env.example`.
    const envItem = (await humanClient.invoke(a.admit, {
      filename: ".env",
      bytes_base64: Buffer.from(secretEnv, "utf8").toString("base64"),
      mime: "text/plain",
    })).item;
    const keyItem = (await humanClient.invoke(a.admit, {
      filename: "id_rsa",
      bytes_base64: Buffer.from(secretKey, "utf8").toString("base64"),
      mime: "text/plain",
    })).item;
    const sshOriginClient = bindActionClient(client, () => ({
      ...human,
      original_file: { path: "/Users/tester/.ssh/config", install_id: "system.shelf" },
    }));
    const sshConfigItem = (await sshOriginClient.invoke(
      a.admit,
      { filename: "config", bytes_base64: Buffer.from(sshConfig, "utf8").toString("base64"), mime: "text/plain" },
    )).item;
    const sensitiveFolder = (await humanClient.invoke(a.admitFolder, {
      name: "secrets-bundle",
      entries: [{ relative: "nested/.env.local", bytes_base64: Buffer.from(secretEnv, "utf8").toString("base64"), mime: "text/plain" }],
    })).item;
    const templateItem = (await humanClient.invoke(a.admit, {
      filename: ".env.example",
      bytes_base64: Buffer.from(safeTemplate, "utf8").toString("base64"),
      mime: "text/plain",
    })).item;

    for (const item of [envItem, keyItem, sshConfigItem, sensitiveFolder]) {
      assert.equal(item.sensitive, true, `${item.name} must be marked sensitive`);
      assert.equal(item.preview_text, null, `${item.name} must never store preview_text`);
    }
    assert.notEqual(templateItem.sensitive, true, ".env.example must not be marked sensitive");
    assert.ok(templateItem.preview_text?.includes("API_SECRET=replace-me"));

    // Direct human can still inspect, download, and edit their own admitted sensitive files,
    // and editing must keep `preview_text` null so secrets never persist into catalog previews.
    const humanRead = await humanClient.invoke(a.readText, { item_id: envItem.item_id });
    assert.equal(humanRead.text, secretEnv);
    const editedEnvText = `${secretEnv}SECOND_SECRET=dummy-edited-value\n`;
    const editedEnv = await humanClient.invoke(a.edit, {
      item_id: envItem.item_id,
      text: editedEnvText,
      expected_content_hash: humanRead.content_hash,
    });
    assert.equal(editedEnv.item.sensitive, true);
    assert.equal(editedEnv.item.preview_text, null, "human edit of a sensitive file must keep preview_text null");
    const catalogJson = readFileSync(join(testShelfRoot(home), "catalog.json"), "utf8");
    assert.doesNotMatch(catalogJson, /dummy-edited-value|dummy-env-secret-value/u, "catalog.json must never store sensitive preview_text");
    const humanFile = await humanClient.invoke(a.file, { item_id: keyItem.item_id });
    assert.equal(Buffer.from(humanFile.bytes_base64, "base64").toString("utf8"), secretKey);

    // Both AI recipes AND local `extract_text` are ALWAYS refused on sensitive items (even for direct human)
    // so sensitive PDFs/images cannot be laundered into non-sensitive result items.
    const sensitivePdf = (await humanClient.invoke(a.admit, {
      filename: "vault.pdf",
      bytes_base64: Buffer.from("%PDF-1.4\n", "utf8").toString("base64"),
      mime: "application/pdf",
      sensitive: true,
    })).item;
    assert.equal(sensitivePdf.sensitive, true);
    assert.equal(sensitivePdf.preview_text, null);
    await assert.rejects(
      humanClient.invoke(a.extract, { recipe: "extract_text", item_id: sensitivePdf.item_id }),
      isC03ShelfForbidden,
      "extract_text action must refuse sensitive PDFs with C-03",
    );
    const storeWithAi = openTestShelfStore(home, {
      extract: async () => ({
        text: "extracted secret",
        extractor: "test",
        pages: [],
        coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] },
      }),
    }, shelfTestAi());
    await assert.rejects(
      storeWithAi.runJob({ recipe: "extract_text", item_id: sensitivePdf.item_id }),
      isC03ShelfForbidden,
      "planJob must refuse extract_text on sensitive items with C-03",
    );
    await assert.rejects(
      storeWithAi.runJob({ recipe: "summarize", item_id: envItem.item_id }),
      isC03ShelfForbidden,
      "AI recipes must refuse sensitive items with C-03",
    );
    await assert.rejects(
      storeWithAi.runJob({ recipe: "summarize", item_id: keyItem.item_id }),
      isC03ShelfForbidden,
      "AI recipes must refuse private keys with C-03",
    );

    // Project material preview/save refuses sensitive items so they never enter project artifacts.
    const database = join(home, "project.sqlite");
    seedDemoBoard(database);
    const project = molisWorkHostProjectReference({ databasePath: database, projectId: DEMO_PROJECT_ID });
    const projectHuman: ActionCallContext = {
      ...human,
      project_id: DEMO_PROJECT_ID,
      permissions: [...SHELF_ACTION_PERMISSIONS, "artifact:read", "artifacts:read", "artifacts:write", "actions:invoke"],
    };
    const projectClient = bindActionClient(host.actionClient(project), () => projectHuman);
    await assert.rejects(
      projectClient.invoke(shelfProjectActions.previewMaterial, { item_id: envItem.item_id }),
      isC03ShelfForbidden,
      "sensitive Shelf items cannot be previewed into project materials",
    );
    await assert.rejects(
      projectClient.invoke(shelfProjectActions.saveMaterial, { item_id: envItem.item_id, expected_fingerprint: "0".repeat(64) }),
      isC03ShelfForbidden,
      "sensitive Shelf items cannot be saved into project materials",
    );

    // Agent and Workflow callers are refused with C-03 on read, edit and both paged readers.
    for (const nonHuman of [agentClient, workflowClient]) {
      for (const item of [envItem, keyItem, sshConfigItem]) {
        await assert.rejects(nonHuman.invoke(a.readText, { item_id: item.item_id }), isC03ShelfForbidden);
        await assert.rejects(
          nonHuman.invoke(a.edit, { item_id: item.item_id, text: "tampered", expected_content_hash: "0".repeat(64) }),
          isC03ShelfForbidden,
        );
        for (const reader of [a.subject, a.readDocument]) {
          await assert.rejects(nonHuman.invoke(reader, { subject_id: item.item_id }), isC03ShelfForbidden);
        }
        // `shelf.files.content` is already restricted to local user at the capability boundary too.
        await assert.rejects(
          nonHuman.invoke(a.fileContent, { subject: { kind: "shelf_item", id: item.item_id } }),
          { code: "actions.forbidden" },
        );
      }
      // Search entries omit sensitive items while keeping `.env.example`.
      const searchEntries = await nonHuman.invoke(a.searchEntries, { cursor: null, limit: 50 });
      assert.equal(searchEntries.entries.some(entry => entry.subject.id === envItem.item_id), false);
      assert.equal(searchEntries.entries.some(entry => entry.subject.id === keyItem.item_id), false);
      assert.equal(searchEntries.entries.some(entry => entry.subject.id === sshConfigItem.item_id), false);
      assert.equal(searchEntries.entries.some(entry => entry.subject.id === sensitiveFolder.item_id), false);
      assert.equal(searchEntries.entries.some(entry => entry.subject.id === templateItem.item_id), true);

      // `shelf.files.entries` is restricted to local user at the capability boundary.
      await assert.rejects(nonHuman.invoke(a.files, { cursor: null, limit: 50 }), { code: "actions.forbidden" });

      // List returns metadata with `sensitive: true` and `preview_text: null` (never leaks file contents).
      const listed = await nonHuman.invoke(a.list, {});
      const serialized = JSON.stringify(listed);
      assert.doesNotMatch(serialized, /dummy-env-secret-value|TOPSECRETKEYDATA|IdentityFile/u);
      assert.equal(listed.materials.find(row => row.item_id === envItem.item_id)?.preview_text, null);

      // Non-sensitive template stays readable to AI/workflows.
      const templateRead = await nonHuman.invoke(a.readText, { item_id: templateItem.item_id });
      assert.equal(templateRead.text, safeTemplate);
    }

    // Delegated human caller is refused on `shelf.items.read`, `shelf.files.content`, and omitted from `shelf.files.entries`. It is built
    // as the Host builds a call a plugin's action directory hands on from the person's direct entry (P0-B: it carries the entry's proof).
    const delegatedClient = bindActionClient(client, () => ({
      ...human,
      delegated_by: "00000000-0000-4000-8000-000000000099",
      delegated_audience: "user",
      delegated_from_person: true,
    }));
    // Without that proof, the plugin that handed it on answers for the target itself and is refused before Shelf is reached.
    await assert.rejects(
      client.invoke({ ...human, delegated_by: "00000000-0000-4000-8000-000000000099" }, a.readText, { item_id: envItem.item_id }),
      { code: "actions.plugin_permission" },
    );
    await assert.rejects(delegatedClient.invoke(a.readText, { item_id: envItem.item_id }), isC03ShelfForbidden);
    await assert.rejects(
      delegatedClient.invoke(a.fileContent, { subject: { kind: "shelf_item", id: envItem.item_id } }),
      isC03ShelfForbidden,
    );
    const delegatedFiles = await delegatedClient.invoke(a.files, { cursor: null, limit: 50 });
    assert.equal(delegatedFiles.entries.some(entry => entry.subject.id === envItem.item_id), false);
    assert.equal(delegatedFiles.entries.some(entry => entry.subject.id === templateItem.item_id), true);

    // Plugin-enclosed human caller is refused at the Host permission boundary AND directly inside Shelf's own handlers.
    const enclosedContext: ActionCallContext = {
      ...human,
      enclosing_plugins: ["00000000-0000-4000-8000-000000000099"],
    };
    await assert.rejects(
      client.invoke(enclosedContext, a.readText, { item_id: envItem.item_id }),
      { code: "actions.plugin_permission" },
    );

    // Plugin caller is refused at the Host caller-verification boundary AND directly inside Shelf's action handlers with C-03.
    await assert.rejects(
      client.invoke(plugin, a.readText, { item_id: envItem.item_id }),
      { code: "host.plugin_caller_invalid" },
    );
    const directStore = openTestShelfStore(home);
    const directHandlers = createShelfActionHandlers(
      shelfStorePorts(() => directStore, () => ({ available: false, code: "actions.connection_required", reason: "test" })),
    );
    const directRead = directHandlers.find(binding => binding.capability_id === a.readText.capability_id)!;
    const directFileContent = directHandlers.find(binding => binding.capability_id === a.fileContent.capability_id)!;
    const directSnapshot = directHandlers.find(binding => binding.capability_id === a.snapshot.capability_id)!;
    for (const nonDirect of [plugin, enclosedContext]) {
      const directExec = {
        ...nonDirect,
        signal: new AbortController().signal,
        beforeEffect: async () => {},
        assert_authority_current: () => {},
      };
      await assert.rejects(
        async () => await directRead.handle(directExec, { item_id: envItem.item_id }),
        isC03ShelfForbidden,
        "Shelf's own readText handler must refuse plugin/enclosed callers with C-03",
      );
      await assert.rejects(
        async () => await directFileContent.handle(directExec, { subject: { kind: "shelf_item", id: envItem.item_id } }),
        isC03ShelfForbidden,
        "Shelf's own fileContent handler must refuse plugin/enclosed callers with C-03",
      );
      await assert.rejects(
        async () => await directSnapshot.handle(directExec, {}),
        isC03ShelfForbidden,
        "Shelf's own snapshot handler must refuse plugin/enclosed callers with C-03",
      );
    }

    // MCP client is refused on sensitive items and cannot read secrets, while reading `.env.example` succeeds.
    const mcp = createActionMcpPorts({
      service: client,
      serverInfo: { name: "shelf", version: "1" },
      context: () => ({
        actor_id: "runtime:mcp-reader",
        project_id: null,
        audience: "mcp",
        principal: { kind: "mcp_client", client_id: "runtime:mcp-reader" },
        // Grant both readers so C-03 inside Shelf is what refuses the sensitive item.
        permissions: ["shelf:read", "materials:read"],
      }),
    });
    const mcpSensitiveRead = await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shelf.items.read", arguments: { item_id: envItem.item_id } } },
      mcp,
    );
    assert.match(JSON.stringify(mcpSensitiveRead), /shelf\.forbidden/u);
    assert.doesNotMatch(JSON.stringify(mcpSensitiveRead), /dummy-env-secret-value/u);

    for (const name of ["shelf.subject.read", "shelf.documents.read"]) {
      const response = await handleMcpMessage(
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { subject_id: keyItem.item_id } } },
        mcp,
      );
      assert.match(JSON.stringify(response), /shelf\.forbidden/u);
      assert.doesNotMatch(JSON.stringify(response), /TOPSECRETKEYDATA/u);
    }

    const mcpTemplateRead = await handleMcpMessage(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "shelf.items.read", arguments: { item_id: templateItem.item_id } } },
      mcp,
    ) as { result: { structuredContent: { text: string } } };
    assert.equal(mcpTemplateRead.result.structuredContent.text, safeTemplate);

    // Cloud sync replica never queues sensitive items while normal items still sync.
    const syncHome = await mkdtemp(join(tmpdir(), "shelf-d12-sens-sync-"));
    try {
      const root = testShelfRoot(syncHome);
      mkdirSync(root, { recursive: true });
      const syncStore = openShelfService(root, openTestShelfFiles(syncHome), {}, undefined, {
        spaceId: "personal:d12-sens",
        authorize: () => {},
        storage: {
          ...createAtomicFileDocument(join(root, SHELF_DOCUMENT_PATH), () => {}),
          files: syncDocumentFiles(root, SHELF_OWNER_FILES, () => {}, () => {}),
        },
      });
      await syncStore.admitFile({ filename: ".env", bytes: Buffer.from(secretEnv, "utf8") });
      await syncStore.admitFolder({
        name: "creds",
        entries: [{ relative: ".ssh/id_rsa", bytes: Buffer.from(secretKey, "utf8") }],
      });
      assert.equal(syncStore.replica().next(), null, "sensitive items and folders must never sync to cloud");
      const plain = await syncStore.admitFile({ filename: ".env.example", bytes: Buffer.from(safeTemplate, "utf8") });
      const op = syncStore.replica().next();
      assert.ok(op, "non-sensitive .env.example should still sync");
      assert.equal(op.key, JSON.stringify(["item", plain.item_id]));
    } finally {
      await rm(syncHome, { recursive: true, force: true });
    }
  } finally {
    if (previous === undefined) delete process.env.MOLIS_WORK_LOCAL_TOOLS; else process.env.MOLIS_WORK_LOCAL_TOOLS = previous;
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
