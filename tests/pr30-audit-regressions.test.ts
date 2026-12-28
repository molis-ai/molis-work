import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ActionError, SHARED_REFUSAL_TEXT_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionErrorFromResponse, createSyncJsonContent, decodeMaterialUpload, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { subtaskDraft } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { connectRealtimeRoom } from "@molis-ai/molis-work-plugin-sdk/realtime-room";
import { namedSkillsRefused } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { createUiRequest, registerPlatformText, registerPluginText, type UiFetchInit } from "@molis-ai/molis-work-ui-host";
import { sentTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { declarationManifest } from "./fixtures/declaration-manifest.js";

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

test("P1-31: every text_key / error key literal in packages/plugin-sdk/src belongs to SHARED_REFUSAL_TEXT_KEYS (never workbench.*)", () => {
  const root = join(process.cwd(), "packages/plugin-sdk/src");
  const offenders: string[] = [];
  const pattern = /\b(?:text_key|key)\s*:\s*"((?:common|workbench)\.[^"]+)"/gu;
  const nonRefusalFiles = new Set([
    "manifest-advisories.ts",
    "action-cards.ts",
    "declaration-problems.ts",
    "presentation.ts",
    "presentation-form.ts",
    // The words of a directory's own search and state fields.
    "subject-pages.ts",
  ]);
  const hostManifestKeys = new Set(["common.plugin-manifest.unknown-top-level-field"]);
  for (const file of walkTs(root)) {
    const source = readFileSync(file, "utf8");
    const base = file.split("/").at(-1) ?? "";
    for (const match of source.matchAll(pattern)) {
      const key = match[1]!;
      if (key.startsWith("workbench.")) offenders.push(`${file}: ${key}`);
      else if (!nonRefusalFiles.has(base) && !hostManifestKeys.has(key) && !SHARED_REFUSAL_TEXT_KEYS.has(key)) offenders.push(`${file}: ${key}`);
    }
  }
  assert.deepEqual(offenders, []);
  assert.throws(
    () => decodeMaterialUpload({ file_name: "../escape.txt", data_base64: "eA==" }),
    (error: unknown) => error instanceof ActionError && error.text_key === "common.error.invalid-filename" && SHARED_REFUSAL_TEXT_KEYS.has(error.text_key),
  );
});

test("P1-31: namedSkillsRefused avoids hardcoded Chinese and raw reason enum codes without t, and uses t when present", () => {
  const message = namedSkillsRefused([{ name: "Summary", reason: "plugin_disabled", detail: "notes" }]);
  assert.doesNotMatch(message, /[\p{Script=Han}]/u);
  assert.doesNotMatch(message, /plugin_disabled/u);
  assert.match(message, /Summary/u);
  assert.match(message, /notes/u);

  const original = Object.getOwnPropertyDescriptor(globalThis, "t");
  const seen: string[] = [];
  Object.defineProperty(globalThis, "t", {
    configurable: true,
    value: {
      text: (key: string, values?: Record<string, string | number>) => {
        seen.push(key);
        if (key === "common.skill-refused.summary") return `SUMMARY:${String(values?.items ?? "")}`;
        if (key === "common.skill-refused.item") return `ITEM:${String(values?.name ?? "")}:${String(values?.reason ?? "")}`;
        return `KEY:${key}`;
      },
    },
  });
  try {
    assert.equal(namedSkillsRefused([{ name: "S", reason: "off" }]), "SUMMARY:ITEM:S:KEY:common.skill-refused.off");
    assert.deepEqual(seen, [
      "common.skill-refused.separator",
      "common.skill-refused.off",
      "common.skill-refused.item",
      "common.skill-refused.summary",
    ]);
  } finally {
    if (original) Object.defineProperty(globalThis, "t", original);
    else Reflect.deleteProperty(globalThis, "t");
  }
});

test("P1-31: connectRealtimeRoom throws structured ActionError with shared refusal text keys", () => {
  assert.throws(
    () => connectRealtimeRoom({}, "shared", () => {}),
    (error: unknown) => error instanceof ActionError && error.code === "realtime.unavailable"
      && error.kind === "unavailable" && error.text_key === "common.error.unavailable"
      && /REALTIME_UNAVAILABLE/u.test(error.message),
  );
  const room = connectRealtimeRoom({ realtime: { open: () => ({ send() {}, close() {} }) } }, "shared", () => {});
  room.close();
  assert.throws(
    () => room.submit("after-close"),
    (error: unknown) => error instanceof ActionError && error.code === "realtime.closed"
      && error.kind === "conflict" && error.text_key === "common.error.conflict"
      && /REALTIME_CLOSED/u.test(error.message),
  );
});

test("P1-33: text-sources tracks each owner per shared prefix and blocks platform conflicts until all release", () => {
  const prefix = `pr30shared${Date.now()}`;
  const pack = (owner: string) => ({
    owner,
    textOwner: sentTextOwner(owner, prefix)!,
    default: "en",
    pack: () => ({ format_version: 1 as const, owner, locale: "en", messages: { [`${prefix}.k`]: owner } }),
  });
  const releaseA = registerPluginText(pack("owner-a"), { activation: {}, t: true });
  const releaseB = registerPluginText(pack("owner-b"), { activation: {}, t: true });
  try {
    releaseB();
    releaseB();
    assert.throws(
      () => registerPlatformText(pack("platform-claimer")),
      (error: unknown) => error instanceof ActionError && error.code === "ui.text_owner_conflict",
      "releasing owner-b must not erase owner-a's live prefix claim",
    );
  } finally {
    releaseA();
  }
  registerPlatformText(pack("platform-claimer-after"));
});

test("P1-33: request-client merges scope signal on intercept and forces unknownMessage on unknown write replies", async () => {
  const origin = "http://127.0.0.1:4173";
  let seenSignal: AbortSignal | undefined;
  let fallbackNullPassed: AbortSignal | undefined;
  const scopeController = new AbortController();
  const callController = new AbortController();
  const scope = {
    signal: scopeController.signal,
    fetch: async (_input: string, init: object) => {
      fallbackNullPassed = (init as UiFetchInit).signal;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    assertCurrent: (signal?: AbortSignal) => {
      scopeController.signal.throwIfAborted();
      signal?.throwIfAborted();
    },
  };
  const request = createUiRequest({
    origin,
    token: () => "tok",
    newKey: () => "key-1",
    readText: (key) => key,
    fetch: async () => new Response("{}", { status: 200 }),
    intercept: (_input, init) => {
      seenSignal = init.signal;
      if (_input.endsWith("/pass")) return null;
      return Promise.resolve(new Response("not-json", { status: 200 }));
    },
  }, UI_HOST_CLIENT_CODES);

  await assert.rejects(
    request("/api/write", { body: {}, fallback: "please retry", scope, signal: callController.signal }),
    (error: unknown) => (error as { code?: string; message?: string; recovery?: string }).code === "ui_host.invalid_response"
      && (error as { message?: string }).message === "common.request-client.we-can-t-tell-whether-finished-refresh-page"
      && (error as { recovery?: string }).recovery === "check_result",
  );
  assert.ok(seenSignal);
  assert.equal(seenSignal.aborted, false);
  scopeController.abort(new DOMException("unmounted", "AbortError"));
  assert.equal(seenSignal.aborted, true, "aborting scope must abort the signal handed to intercept");

  // Uncoded write refusal must also ignore retry fallback.
  const refusedRequest = createUiRequest({
    origin,
    token: () => "tok",
    newKey: () => "key-2",
    readText: (key) => key,
    fetch: async () => new Response("{}", { status: 500 }),
  }, UI_HOST_CLIENT_CODES);
  await assert.rejects(
    refusedRequest("/api/write", { body: {}, fallback: "please retry" }),
    (error: unknown) => (error as { code?: string; message?: string; recovery?: string }).code === "ui_host.uncoded"
      && (error as { message?: string }).message === "common.request-client.we-can-t-tell-whether-finished-refresh-page"
      && (error as { recovery?: string }).recovery === "check_result",
  );

  // Returning null from intercept leaves options.signal untouched for scope.fetch.
  const liveScope = { ...scope, signal: new AbortController().signal, assertCurrent: () => {} };
  await request("/api/pass", { scope: liveScope, signal: callController.signal });
  assert.equal(fallbackNullPassed, callController.signal);
});

test("P1-33: actionErrorFromResponse maps 401 to forbidden and prefers platformErrorKind", () => {
  const unauth = actionErrorFromResponse(401, { error: "Unauthorized" });
  assert.equal(unauth.kind, "forbidden");
  assert.equal(unauth.text_key, "common.error.forbidden");
  const conflict = actionErrorFromResponse(400, { code: "actions.conflict", error: "Conflict" });
  assert.equal(conflict.kind, "conflict");
});

test("P1-33: sync-content decode does not pre-allocate declared size before verifying parts", async () => {
  const codec = createSyncJsonContent({ spaceId: "alice", authorize() {} });
  const parts = Array.from({ length: 64 }, () => ({ digest: "a".repeat(64), size: 1024 * 1024 }));
  const manifest = {
    sync_content: 1,
    spaceId: "alice",
    key: "big",
    size: 64 * 1024 * 1024,
    digest: "b".repeat(64),
    parts,
  };
  let readCount = 0;
  const before = process.memoryUsage().arrayBuffers;
  await assert.rejects(
    codec.decode("big", manifest, async () => {
      readCount += 1;
      return Buffer.alloc(1024 * 1024, 1);
    }),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.sync_invalid",
  );
  const delta = process.memoryUsage().arrayBuffers - before;
  assert.ok(readCount <= 4);
  assert.ok(delta < 32 * 1024 * 1024, `expected no 64 MiB eager allocation, saw +${delta} bytes`);
});

test("P1-33: subtaskDraft tolerates corrupted JSON and bounds CAS retries", async () => {
  let raw: string | null = "{broken-json";
  let casCalls = 0;
  const store = {
    read: async () => raw,
    write: async (_k: string, value: string | null) => { raw = value; },
    compareAndSwap: async () => {
      casCalls += 1;
      return false;
    },
  };
  const draft = subtaskDraft(store, "target-1");
  assert.equal(await draft.adapter.read(new AbortController().signal), "");
  assert.deepEqual(await draft.pendings(), []);
  await assert.rejects(
    draft.adapter.write("hello"),
    /Subtask draft changed elsewhere/u,
  );
  assert.equal(casCalls, 4, "1 initial attempt + REDO_LIMIT (3) retries");
});

test("3C #14: refuseDeclarations adds English message and localized overflow code/text_key", () => {
  const routes = Array.from({ length: 32 }, (_, index) => ({
    route_id: `r${index}`,
    method: "TRACE",
    path: `/p/${index}`,
  }));
  assert.throws(
    () => parsePluginManifest(declarationManifest({ routes })),
    (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "plugin.declaration_invalid");
      const problems = error.details?.problems as readonly { code?: string; reason: string; text_key?: string; text_args?: { count?: number } }[];
      assert.equal(problems.length, 31);
      assert.equal(problems[0]?.reason, "Route r0 has invalid method");
      assert.deepEqual(problems[30], {
        code: "plugin.declaration.more_problems",
        reason: "2 more problems",
        text_key: "common.plugin-declaration.more-problems",
        text_args: { count: 2 },
      });
      return true;
    },
  );
  for (const lang of ["en", "zh", "ja"]) {
    const data = JSON.parse(readFileSync(join(process.cwd(), `apps/workbench/resources/locales/${lang}.json`), "utf8")) as { messages: Record<string, string> };
    assert.ok(data.messages["common.plugin-declaration.more-problems"], `${lang} missing overflow key`);
  }
});
