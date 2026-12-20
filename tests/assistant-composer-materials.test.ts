import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import { pageText } from "./fixtures/page-text.js";
import { localizeActionErrorResponse } from "../apps/local-host/dist/ui-error-words.js";
import { composerPickFailure, readComposerMaterials } from "../apps/local-host/dist/assistant/assistant-composer-materials.js";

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
