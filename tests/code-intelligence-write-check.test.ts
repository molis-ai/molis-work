// The check before review of a Coding write (specs/coding-plugin/next-requirements.md A4-2; docs/design/coding-daily-basics
// scheme A): the proposed text is formatted by the language server, only the errors the change brings are reported, and the
// formatted text is what goes up for review (F-1). A file type no server answers for is "not checked" with the reason, never
// "no errors". CLS-03: a server that is missing or fails does not pass for a clean check.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { registerWriteChecks, writeCheckKey, symbolReplies, isProtectedWorkspacePath } from "@molis-ai/molis-work-service-agent-host/testing";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { createCodeIntelligence } from "@molis-ai/molis-work-service-code-intelligence";
import { languageServersFrom, checkProposedWrite, CheckCauseError } from "@molis-ai/molis-work-service-code-intelligence/testing";

test("write-check causes are source facts even when an error's wording resembles another cause", async () => {
  const failure = async (error: Error) => checkProposedWrite({ clientFor: async () => { throw error; }, closeDocument() {} }, { absolute: "/isolated/a.ts", before: undefined, after: "const n = 1;" });
  const typed = await failure(new CheckCauseError("missing", "Program missing", { report: "different wording" }));
  assert.deepEqual(typed.checks.diagnostics, { state: "unchecked", cause: "missing", reason: "different wording" });
  const lookalike = await failure(new Error("no language server is configured; no diagnostics"));
  assert.deepEqual(lookalike.checks.diagnostics, { state: "unchecked", cause: "failed", reason: "" });
});

/** How the Host finds a program (`agent-host-composition.ts`): absolute `PATH` entries only. */
const findProgram = (name: string): string | null => resolveLocalExecutable(name, process.env.PATH ?? "");

const fake = join(fileURLToPath(new URL(".", import.meta.url)), "fixtures/fake-format-lsp-server.mjs");

function round(t: test.TestContext, env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "molis-write-check-"));
  mkdirSync(join(root, "src"));
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const servers = languageServersFrom({ servers: [
    { extensions: [".go"], command: process.execPath, args: [fake], languageId: "go" },
    { extensions: [".ts"], command: process.execPath, args: [fake], languageId: "typescript" },
  ] });
  const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers, rootPath: root });
  t.after(async () => {
    await intelligence.close(); rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });
  return { root, intelligence };
}

test("A4-2 CLS-01: a write is formatted before review and only the errors it brings are reported", async (t) => {
  const { root, intelligence } = round(t);
  writeFileSync(join(root, "src/a.go"), "package a\nBAD old\n");
  const checked = await intelligence.checkWrite({ path: "src/a.go", before: "package a\nBAD old\n", after: "package a   \nBAD old\nBAD new\nx := 1  \n" });
  assert.equal(checked.text, "package a\nBAD old\nBAD new\nx := 1\n", "go: the whole file is the formatter's");
  assert.deepEqual(checked.checks.formatting, { state: "formatted", source: "node", lines: 2, as_written: "package a   \nBAD old\nBAD new\nx := 1  \n" });
  assert.deepEqual(checked.checks.diagnostics, { state: "errors", source: "node", errors: [{ code: "E1", line: 3, text: "bad line" }], more: 0 },
    "the error the file already had is not new; the one the change brings is, on its line, with the first line of its message");
});

test("115-7: a long error is cut where no key is, for it goes on into the conversation and the copy of it (C-02)", async (t) => {
  const { root, intelligence } = round(t, { FAKE_LSP_MESSAGE: `${"wrong ".repeat(46)}https://me:${"hunter2".repeat(3)}@example.test/` });
  writeFileSync(join(root, "src/a.go"), "package a\n");
  const { diagnostics } = (await intelligence.checkWrite({ path: "src/a.go", before: "package a\n", after: "package a\nBAD new\n" })).checks;
  assert.deepEqual(diagnostics.state === "errors" && diagnostics.errors.map(one => one.text), [`${"wrong ".repeat(46).trim()}…`]);
});

test("A4-2: elsewhere only the lines the change touched are formatted; a clean change says so", async (t) => {
  const { root, intelligence } = round(t, { FAKE_LSP_PULL: "1" });
  writeFileSync(join(root, "src/b.ts"), "keep  \nold\n");
  const checked = await intelligence.checkWrite({ path: "src/b.ts", before: "keep  \nold\n", after: "keep  \nnew  \n" });
  assert.equal(checked.text, "keep  \nnew\n", "the untouched line keeps its own form");
  assert.deepEqual(checked.checks.diagnostics, { state: "clean", source: "node" }, "pulled diagnostics");
});

test("B35-R8 a stale empty push cannot clear new diagnostics, including after the symbol tool opened the file", async t => {
  const { root, intelligence } = round(t, { FAKE_LSP_STALE: "1" });
  const path = "src/a.ts", before = "export const n = 1;\n";
  writeFileSync(join(root, path), before);
  await intelligence.symbolIndex({ args: { path } } as never);
  for (const after of ["BAD new\n", "BAD new  \n"]) {
    const checked = await intelligence.checkWrite({ path, before, after });
    assert.equal(checked.text, "BAD new\n");
    assert.equal(checked.checks.diagnostics.state, "errors");
  }
});

test("B35-R8 unversioned diagnostics leave the current text unchecked", async t => {
  const { intelligence } = round(t, { FAKE_LSP_UNVERSIONED: "1" });
  const checked = await intelligence.checkWrite({ path: "src/new.go", before: undefined, after: "package test\n" });
  assert.equal(checked.checks.diagnostics.state, "unchecked");
});

test("B35-R8 TypeScript's advertised pull reports the error in the current formatted document", async t => {
  const { root, intelligence } = round(t, { FAKE_LSP_UNVERSIONED: "1", FAKE_LSP_TS_REQUEST: "1" });
  const path = "src/pull.ts", before = "export const n = 1;\n";
  writeFileSync(join(root, path), before);
  const checked = await intelligence.checkWrite({ path, before, after: "BAD new  \n" });
  assert.equal(checked.text, "BAD new\n");
  assert.deepEqual(checked.checks.diagnostics, { state: "errors", source: "node", errors: [{ code: "1001", line: 1, text: "bad line" }], more: 0 });
});

test("A4-2 CLS-03: no server, no formatter or a failing one are said as such, never as clean", async (t) => {
  const { intelligence } = round(t, { FAKE_LSP_FORMAT_ERROR: "1" });
  const none = await intelligence.checkWrite({ path: "src/c.zig", before: undefined, after: "const x = 1;\n" });
  assert.equal(none.text, "const x = 1;\n");
  assert.equal(none.checks.diagnostics.state, "unchecked");
  assert.equal(none.checks.formatting.state, "unavailable");
  const failed = await intelligence.checkWrite({ path: "src/new.go", before: undefined, after: "package new  \n" });
  assert.equal(failed.text, "package new  \n", "a formatter that failed leaves the text as written");
  assert.deepEqual(failed.checks.formatting, { state: "failed", source: "node", reason: "rustfmt.toml: unknown key `max_widht`" });
  assert.equal(failed.checks.diagnostics.state, "clean", "a new file has no old errors to subtract");
  await assert.rejects(intelligence.checkWrite({ path: "../outside.go", before: undefined, after: "x" }), /outside/);
});

test("A4-2 F-1: the round's hook rewrites a write and an edit to the formatted text and keeps the facts for that exact text", async (t) => {
  const { root, intelligence } = round(t);
  writeFileSync(join(root, "src/a.go"), "package a\nold\n");
  let handler: ((context: { toolName?: string; input: unknown }) => Promise<{ kind: string; input?: unknown }>) | undefined;
  const hooks = { register: (hook: { handler: typeof handler }) => { handler = hook.handler; }, unregister: () => { handler = undefined; } };
  const store = new Map();
  const stop = registerWriteChecks({ hooks } as never, store, { sessionId: "s1", rootPath: root, intelligence });
  assert.deepEqual(await handler!({ toolName: "read", input: { path: "src/a.go" } }), { kind: "allow" }, "other tools pass untouched");
  const write = await handler!({ toolName: "write", input: { path: "src/a.go", text: "package a  \nnew\n" } });
  assert.deepEqual(write, { kind: "rewrite", input: { path: "src/a.go", text: "package a\nnew\n" }, why: "Format before review" });
  assert.equal(store.get(writeCheckKey("s1", "src/a.go", "package a\nnew\n"))?.formatting.state, "formatted", "the card finds the facts by the reviewed text");
  assert.equal(store.get(writeCheckKey("s1", "src/a.go", "package a  \nnew\n")), undefined, "and only by it");
  const edit = await handler!({ toolName: "edit", input: { path: "src/a.go", find: "old", replace: "new  " } });
  assert.deepEqual(edit, { kind: "rewrite", input: { path: "src/a.go", find: "package a\nold\n", replace: "package a\nnew\n" }, why: "Format before review" });
  assert.deepEqual(await handler!({ toolName: "edit", input: { path: "src/a.go", find: "zzz", replace: "q" } }), { kind: "allow" }, "an edit that cannot be worked out passes as it is");
  stop();
  assert.equal(handler, undefined, "the hook goes when the round ends");
});

test("A4-2 the round's hook reads nothing outside the round's directory: through `..` or a link, a write passes on untouched", async (t) => {
  const { root, intelligence } = round(t);
  const outside = mkdtempSync(join(tmpdir(), "write-check-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, "secret.go"), "package secret\nold\n");
  symlinkSync(join(outside, "secret.go"), join(root, "src", "linked.go"));
  let handler: ((context: { toolName?: string; input: unknown }) => Promise<{ kind: string; input?: unknown }>) | undefined;
  const store = new Map();
  registerWriteChecks({ hooks: { register: (hook: { handler: typeof handler }) => { handler = hook.handler; }, unregister: () => undefined } } as never, store, { sessionId: "s2", rootPath: root, intelligence });
  for (const input of [{ path: "src/linked.go", find: "old", replace: "new  " }, { path: `../${basename(outside)}/secret.go`, find: "old", replace: "new  " }]) {
    assert.deepEqual(await handler!({ toolName: "edit", input }), { kind: "allow" }, input.path);
  }
  assert.equal(store.size, 0, "nothing was read or checked for a file outside the directory");
});

test("B35 P1-E1: LSP applyEdits clamps oversized character positions to each line end (LF and CRLF) and keeps same-start edits deterministic", async (t) => {
  // Case 1: character = 2147483647 on line 0 with CRLF must clamp before \r\n without swallowing line 1.
  const crlfEdits = [
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2147483647 } }, newText: "package main" },
  ];
  {
    const { intelligence } = round(t, { FAKE_LSP_CUSTOM_EDITS: JSON.stringify(crlfEdits) });
    const checked = await intelligence.checkWrite({ path: "src/crlf.go", before: undefined, after: "package main   \r\nvar x = 1\r\n" });
    assert.equal(checked.text, "package main\r\nvar x = 1\r\n");
  }

  // Case 2: same-start insertion + replacement (in either order) and multiple zero-width insertions at one position.
  const sameStartForward = [
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: "/*a*/" },
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: "/*b*/" },
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } }, newText: "package" },
  ];
  {
    const { intelligence } = round(t, { FAKE_LSP_CUSTOM_EDITS: JSON.stringify(sameStartForward) });
    const checked = await intelligence.checkWrite({ path: "src/same-start-a.go", before: undefined, after: "pkg_old main\n" });
    assert.equal(checked.text, "/*a*//*b*/package main\n");
  }

  const sameStartReverse = [
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } }, newText: "package" },
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: "/*pre*/" },
  ];
  {
    const { intelligence } = round(t, { FAKE_LSP_CUSTOM_EDITS: JSON.stringify(sameStartReverse) });
    const checked = await intelligence.checkWrite({ path: "src/same-start-b.go", before: undefined, after: "pkg_old main\n" });
    assert.equal(checked.text, "/*pre*/package main\n");
  }

  // Case 3 (P2-5): overlapping, inverted, fractional, or null/NaN LSP edits must fail formatting safely and keep original text.
  const original = "package main  \nvar x = 1\n";
  const malformedCases: Array<[string, unknown[]]> = [
    ["overlapping ranges", [
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } }, newText: "A" },
      { range: { start: { line: 0, character: 3 }, end: { line: 0, character: 9 } }, newText: "B" },
    ]],
    ["same-start overlapping replacements", [
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } }, newText: "A" },
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } }, newText: "B" },
    ]],
    ["inverted range", [
      { range: { start: { line: 0, character: 7 }, end: { line: 0, character: 2 } }, newText: "X" },
    ]],
    ["fractional coordinate", [
      { range: { start: { line: 0, character: 1.5 }, end: { line: 0, character: 3 } }, newText: "X" },
    ]],
    ["null/NaN coordinate", [
      { range: { start: { line: Number.NaN, character: 0 }, end: { line: 0, character: 2 } }, newText: "X" },
    ]],
  ];
  for (const [label, edits] of malformedCases) {
    const { intelligence } = round(t, { FAKE_LSP_CUSTOM_EDITS: JSON.stringify(edits) });
    const checked = await intelligence.checkWrite({ path: "src/malformed.go", before: undefined, after: original });
    assert.equal(checked.text, original, `${label}: original text must remain intact`);
    assert.equal(checked.checks.formatting.state, "failed", `${label}: formatting must report failed`);
  }
});

// Decision 90 / CQ §8 R4: why a write was not checked is the cause set where the failure was thrown, never read back from its words.
test("A4-2 CLS-03: the cause of an unchecked write is the one thrown with it; words that read like a cause are not one", async (t) => {
  const { root, intelligence } = round(t, { FAKE_LSP_UNVERSIONED: "1" });
  const none = await intelligence.checkWrite({ path: "src/c.zig", before: undefined, after: "const x = 1;\n" });
  assert.equal(none.checks.diagnostics.state === "unchecked" && none.checks.diagnostics.cause, "no-server", "no server for the file type");
  const silent = await intelligence.checkWrite({ path: "src/new.go", before: undefined, after: "package test\n" });
  assert.equal(silent.checks.diagnostics.state === "unchecked" && silent.checks.diagnostics.cause, "silent", "a server that gave no diagnostics for this version");
  const absent = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram: () => null, rootPath: root,
    servers: languageServersFrom({ servers: [{ extensions: [".go"], command: "molis-no-such-language-server", languageId: "go" }] }) });
  t.after(() => absent.close());
  const missing = await absent.checkWrite({ path: "src/new.go", before: undefined, after: "package test\n" });
  assert.equal(missing.checks.diagnostics.state === "unchecked" && missing.checks.diagnostics.cause, "missing", "its program is not on this machine");
  // A failure whose own words happen to say "not on this machine" or "no language server is configured" is still only a failure.
  const { checkProposedWrite } = await import("@molis-ai/molis-work-service-code-intelligence/testing");
  for (const words of ["the wrapper said: npm is not on this machine", "no language server is configured, it claims", "no diagnostics, it says"]) {
    const checked = await checkProposedWrite({ clientFor: async () => { throw new CheckCauseError("failed", "Server failed", { report: words }); }, closeDocument: () => undefined },
      { absolute: join(root, "src/x.go"), before: undefined, after: "package x\n" });
    assert.deepEqual(checked.checks.diagnostics, { state: "unchecked", cause: "failed", reason: words }, words);
  }
});

test("ending a round during its write check refuses the write and records the unfinished check", async t => {
  const { root, intelligence } = round(t);
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<Awaited<ReturnType<typeof intelligence.checkWrite>>>();
  t.mock.method(intelligence, "checkWrite", () => { started.resolve(); return result.promise; });
  const roundEnd = new AbortController(), store = new Map();
  let handle!: (context: { toolName: string; input: unknown }) => Promise<{ kind: string }>;
  const hooks = { register: (hook: { handler: typeof handle }) => { handle = hook.handler; }, unregister() {} };
  const stop = registerWriteChecks({ hooks } as never, store, { sessionId: "closing", rootPath: root, intelligence, signal: roundEnd.signal });
  t.after(stop);
  const path = "src/save.go", text = "package save";
  const checked = handle({ toolName: "write", input: { path, text } });
  await started.promise;
  roundEnd.abort();
  assert.equal((await checked).kind, "deny");
  const key = writeCheckKey("closing", path, text);
  assert.equal(store.get(key)?.diagnostics.cause, "incomplete");
  result.reject(new Error("server closed"));
  await result.promise.catch(() => undefined);
  assert.equal(store.get(key)?.formatting.cause, "incomplete");
});

test("P0-08: registerWriteChecks skips .git and symlink-to-.env targets with zero LSP reads", async t => {
  const { mkdirSync, symlinkSync, writeFileSync } = await import("node:fs");
  const { root, intelligence } = round(t);
  mkdirSync(join(root, ".git", "hooks"), { recursive: true });
  writeFileSync(join(root, ".git", "hooks", "editme.ts"), "export const a = 1;\n");
  writeFileSync(join(root, ".env.ts"), "export const SECRET = 1;\n");
  symlinkSync(join(root, ".env.ts"), join(root, "alias-env.ts"));
  let calls = 0;
  t.mock.method(intelligence, "checkWrite", async () => { calls += 1; throw new Error("must not call LSP"); });
  let handle!: (context: { toolName: string; input: unknown }) => Promise<{ kind: string }>;
  const hooks = { register: (hook: { handler: typeof handle }) => { handle = hook.handler; }, unregister() {} };
  const stop = registerWriteChecks({ hooks } as never, new Map(), { sessionId: "p0-08", rootPath: root, intelligence });
  t.after(stop);
  for (const file of [".git/hooks/editme.ts", "alias-env.ts"]) {
    const verdict = await handle({ toolName: "write", input: { path: file, text: "export const b = 2;\n" } });
    assert.equal(verdict.kind, "allow");
  }
  assert.equal(calls, 0, "protected paths and symlinks to them must never be sent to LSP");
});

test("C-03 P1-2: isProtectedWorkspacePath and write checks refuse .key private keys, symlinks to .key, and NTFS stream paths (.env::$DATA) with zero LSP reads", async t => {
  for (const blocked of ["server.key", "tls/private.key", "tls\\private.key", "SERVER.KEY", ".env::$DATA", "sub/.env::$DATA", "tls/server.key::$DATA", ".git::$DATA/config"]) {
    assert.equal(isProtectedWorkspacePath(blocked), true, `expected protected: ${blocked}`);
  }
  for (const allowed of ["src/a.ts", "tls/server.key.pub", ".env.example"]) {
    assert.equal(isProtectedWorkspacePath(allowed), false, `expected allowed: ${allowed}`);
  }

  const { root, intelligence } = round(t);
  mkdirSync(join(root, "tls"), { recursive: true });
  writeFileSync(join(root, "server.key"), "PRIVATE KEY MATERIAL\n");
  writeFileSync(join(root, "tls", "private.key"), "PRIVATE KEY MATERIAL\n");
  symlinkSync(join(root, "tls", "private.key"), join(root, "alias-key.ts"));

  for (const blocked of ["server.key", "tls/private.key", "alias-key.ts", ".env::$DATA", "tls/private.key::$DATA"]) {
    await assert.rejects(intelligence.checkWrite({ path: blocked, before: undefined, after: "edited\n" }), /outside/u, blocked);
  }

  let calls = 0;
  t.mock.method(intelligence, "checkWrite", async () => { calls += 1; throw new Error("must not call LSP"); });
  let handle!: (context: { toolName: string; input: unknown }) => Promise<{ kind: string }>;
  const hooks = { register: (hook: { handler: typeof handle }) => { handle = hook.handler; }, unregister() {} };
  const stop = registerWriteChecks({ hooks } as never, new Map(), { sessionId: "c03-key", rootPath: root, intelligence });
  t.after(stop);
  for (const file of ["server.key", "tls/private.key", "alias-key.ts", ".env::$DATA", "tls/private.key::$DATA"]) {
    assert.deepEqual(await handle({ toolName: "write", input: { path: file, text: "replaced\n" } }), { kind: "allow" }, `write ${file}`);
    assert.deepEqual(await handle({ toolName: "edit", input: { path: file, find: "PRIVATE", replace: "REDACTED" } }), { kind: "allow" }, `edit ${file}`);
  }
  assert.equal(calls, 0, ".key private keys, symlinks to them, and NTFS stream paths must never be read or sent to LSP");
});
