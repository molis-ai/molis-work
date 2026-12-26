// RAC-2160–2163: the name a plugin page's download is saved under (apps/workbench/src/browser/plugin-frame/links.ts). Two roads end in
// one cut: a page hands the shell a file it named (`downloadPageBlob`), and a page link marked `download` is fetched under the page's
// authority and named by the response's Content-Disposition (`downloadFrameFile`). The name is at most 200 whole characters (a
// two-unit character such as an emoji is one), and a cut keeps the extension. The source runs bundled, on a small page port that
// records the `download` attribute of the link the shell clicks.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createUiFailureView } from "@molis-ai/molis-work-ui-host";
import { buildSync } from "esbuild";

const LINKS = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/links.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "Links", platform: "browser", target: "es2022" }).outputFiles[0]!.text;
const FILES = buildSync({ entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/links.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "Files", platform: "browser", target: "es2022" }).outputFiles[0]!.text;

type Scope = { signal: undefined; assertCurrent(): void; own(release: () => void): void };
type Links = { downloadPageBlob(blob: Blob, filename: string, scope: Scope): void; downloadFrameFile(url: URL, pageId: string, scope: Scope): Promise<void> };

/** The shell's page, as links.ts uses it: links that remember their `download` when clicked, and a response that says what the case gives. */
const shell = () => {
  const saved: string[] = [];
  let disposition: string | null = null;
  const request = Object.assign(async () => ({ ok: true, headers: { get: () => disposition }, blob: async () => new Blob(["x"]), json: async () => ({}) }), { text: String });
  const context = vm.createContext({ URL, Blob, location: { origin: "http://localhost" }, molisWorkRequest: request,
    document: { createElement: () => ({ download: "", href: "", hidden: false, click() { saved.push(this.download); }, remove() {} }), body: { append() {} } } });
  // Adds up the UTF-16 units of every string the page code spreads into characters.
  vm.runInContext("globalThis.spread = 0; { const iterate = String.prototype[Symbol.iterator]; String.prototype[Symbol.iterator] = function () { spread += this.length; return iterate.call(this); }; }", context);
  vm.runInContext(LINKS, context);
  const links = vm.runInContext("Links", context) as Links;
  const scope: Scope = { signal: undefined, assertCurrent() {}, own() {} };
  return {
    spread: () => vm.runInContext("spread", context) as number,
    /** The name a page's own `host.download(blob, name)` is saved under. */
    byPage(name: string): string { saved.length = 0; links.downloadPageBlob(new Blob(["x"]), name, scope); return saved[0]!; },
    /** The name a link marked `download` is saved under, when the response says `Content-Disposition: attachment; filename*=UTF-8''<name>` (none: no header). */
    async byLink(name: string | null): Promise<string> {
      saved.length = 0; disposition = name === null ? null : `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
      await links.downloadFrameFile(new URL("http://localhost/api/plugins/x/file"), "page-1", scope); return saved[0]!;
    },
  };
};

const E = "😀"; // U+1F600: two UTF-16 units, one character
/** Every case goes down both roads, and both must save the same name. */
const both = async (t: TestContext, cases: Array<[string, string, string]>) => {
  const page = shell();
  for (const [name, given, saved] of cases) {
    await t.test(`page: ${name}`, () => assert.equal(page.byPage(given), saved));
    await t.test(`link: ${name}`, async () => assert.equal(await page.byLink(given), saved));
  }
};

test("RAC-2160 a name over 200 characters is cut between characters, never inside a two-unit one", async t => {
  await both(t, [
    ["the 200th character is a two-unit one", "a".repeat(199) + E + "尾".repeat(10), "a".repeat(199) + E],
    ["only two-unit characters", E.repeat(250), E.repeat(200)],
    ["one character over, no two-unit character", "尾".repeat(201), "尾".repeat(200)],
  ]);
});

test("RAC-2161 a cut keeps the extension: a dot and up to ten letters or digits at the end", async t => {
  await both(t, [
    ["a long name", "a".repeat(230) + ".pdf", "a".repeat(196) + ".pdf"],
    ["a long name of two-unit characters", E.repeat(250) + ".md", E.repeat(197) + ".md"],
    ["the cut falls on a two-unit character", "b".repeat(194) + E + "尾".repeat(30) + ".html", "b".repeat(194) + E + ".html"],
    ["only the last part of .tar.gz", "c".repeat(250) + ".tar.gz", "c".repeat(197) + ".gz"],
    ["an extension of ten letters", "d".repeat(250) + ".abcdefghij", "d".repeat(189) + ".abcdefghij"],
    ["a part of eleven letters is no extension", "d".repeat(250) + ".abcdefghijk", "d".repeat(200)],
    ["a part that is not letters and digits is no extension", "e".repeat(250) + ".中文", "e".repeat(200)],
  ]);
});

test("RAC-2162 the limit is 200 characters, not 200 UTF-16 units: a name that fits is saved as it is", async t => {
  const fits: Array<[string, string]> = [
    ["a short name", "季度回顾.pptx"],
    ["exactly 200 plain characters", "g".repeat(195) + ".html"],
    ["200 two-unit characters, 400 units", E.repeat(200)],
    ["150 two-unit characters and an extension, 303 units", E.repeat(150) + ".md"],
    ["a Jelly export of a 100-character title of two-unit characters, 205 units", E.repeat(100) + ".html"],
    ["a Form file name of an 80-character title of two-unit characters, 171 units", E.repeat(80) + " · 填写页.html"],
  ];
  await both(t, fits.map(([name, given]) => [name, given, given]));
  await t.test("link: no Content-Disposition, the name is download", async () => assert.equal(await shell().byLink(null), "download"));
});

/** The page's end of its port: `answer` hands it what the shell says back. */
const pagePort = () => {
  const messages: Array<{ type: string; id: number }> = [], heard: Array<(event: { data: unknown }) => void> = [];
  let alive = true;
  const scope = { signal: undefined, get alive() { return alive; }, assertCurrent() { if (!alive) throw new Error("Page closed"); }, own() {}, observe() {},
    listen(_target: unknown, _type: string, listener: (event: { data: unknown }) => void) { heard.push(listener); } };
  const context = vm.createContext({ URL, Blob, document: { body: {} }, MutationObserver: class {} });
  vm.runInContext(FILES, context);
  const files = (vm.runInContext("Files", context) as { pageFiles(port: object, scope: object, request: object, copy: object): { download(blob: Blob, name: string): Promise<boolean>; printDocument(html: string): Promise<boolean> } })
    .pageFiles({ postMessage: (message: { type: string; id: number }) => messages.push(message) }, scope, {}, {});
  return { files, messages, close() { alive = false; }, answer(message: object) { for (const listener of heard) listener({ data: message }); } };
};
const settled = () => new Promise(resolve => setImmediate(resolve));

test("PUB-2 UI-1 the actual host.download port refuses a signed-package Blob that resolves after its page scope closes", async () => {
  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>(), page = pagePort();
  const blob = new Blob(['{"payload":{},"signature":"fixture"}'], { type: "application/json" }), read = blob.arrayBuffer.bind(blob);
  Object.defineProperty(blob, "arrayBuffer", { value: async () => { started.resolve(); await resume.promise; return read(); } });
  const pending = page.files.download(blob, "signed-package.json"); await started.promise;
  page.close(); resume.resolve();
  await assert.rejects(pending, /Page closed/);
  assert.deepEqual(page.messages, [], "no download bytes reach the owner after the real port's await");
});

test("R-03 a download and a print answer what became of them: saved, left by the person, or refused", async () => {
  for (const [name, start] of [["download", "download"], ["print", "print"]] as const) {
    const page = pagePort(), run = () => start === "download" ? page.files.download(new Blob(["x"]), "a.csv") : page.files.printDocument("<p>x</p>");
    const outcomes: unknown[] = [];
    for (const said of [{ done: true }, { done: false }, { done: false, error: "Press again." }]) {
      const pending = run().then(done => done, (error: Error) => error.message);
      await settled(); await settled();
      const sent = page.messages.at(-1)!;
      assert.equal(sent.type, name);
      page.answer({ type: "output-done", id: sent.id, ...said });
      outcomes.push(await pending);
    }
    assert.deepEqual(outcomes, [true, false, "Press again."], name);
  }
});

test("PUB-2 UI-1 the actual owner download releases its Blob URL when the page scope releases owned resources", () => {
  const owned: Array<() => void> = [], revoked: string[] = [], saved: string[] = [];
  const scope: Scope = { signal: undefined, assertCurrent() {}, own: release => { owned.push(release); } };
  const context = vm.createContext({ Blob, URL: { createObjectURL: () => "blob:signed-package", revokeObjectURL: (url: string) => revoked.push(url) },
    document: { createElement: () => ({ download: "", click() { saved.push(this.download); }, remove() {} }), body: { append() {} } } });
  vm.runInContext(LINKS, context); const links = vm.runInContext("Links", context) as Links;
  links.downloadPageBlob(new Blob(['{"payload":{}}'], { type: "application/json" }), "signed-package.json", scope);
  assert.deepEqual(saved, ["signed-package.json"]); assert.deepEqual(revoked, []);
  for (const release of owned) release();
  assert.deepEqual(revoked, ["blob:signed-package"]);
});

test("downloadFrameFile produces structured request failures on 403 JSON and 502 non-JSON responses", async () => {
  const CALL_ID = "3f9a2c1d-8b47-4e0a-9c55-0d1f6a7b2e90";
  let nextResponse: Response = new Response(null, { status: 200 });
  const request = Object.assign(async () => nextResponse, { text: () => "暂时处理不了，请稍后重试" });
  const context = vm.createContext({
    URL, Blob, Response, location: { origin: "http://localhost" }, molisWorkRequest: request,
    document: { createElement: () => ({ download: "", href: "", hidden: false, click() {}, remove() {} }), body: { append() {} } },
  });
  vm.runInContext(LINKS, context);
  const links = vm.runInContext("Links", context) as Links;
  const scope: Scope = { signal: undefined, assertCurrent() {}, own() {} };

  nextResponse = new Response(
    JSON.stringify({ error: "没有权限导出", code: "actions.forbidden", call_id: CALL_ID, recovery: "reconnect" }),
    { status: 403, headers: { "content-type": "application/json" } },
  );
  await assert.rejects(
    links.downloadFrameFile(new URL("http://localhost/api/plugins/x/file"), "page-1", scope),
    (error: unknown) => {
      const e = error as { message?: string; code?: string; status?: number; callId?: string | null; recovery?: string | null };
      assert.equal(e.message, "没有权限导出");
      assert.equal(e.code, "actions.forbidden");
      assert.equal(e.status, 403);
      assert.equal(e.callId, CALL_ID);
      assert.equal(e.recovery, "reconnect");
      return true;
    },
  );

  nextResponse = new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } });
  await assert.rejects(
    links.downloadFrameFile(new URL("http://localhost/api/plugins/x/file"), "page-1", scope),
    (error: unknown) => {
      const e = error as { name?: string; message?: string; code?: string; status?: number; callId?: string | null; recovery?: string | null };
      assert.equal(e.name, "Error");
      assert.equal(e.message, "暂时处理不了，请稍后重试");
      assert.equal(e.code, "ui_host.uncoded");
      assert.equal(e.status, 502);
      assert.equal(e.callId, null);
      assert.equal(e.recovery, null);
      return true;
    },
  );
});

test("pageFiles.loadMedia preserves server refusal copy on 403 JSON, falls back cleanly on 502 HTML, and stays silent on abort", async () => {
  const CALL_ID = "3f9a2c1d-8b47-4e0a-9c55-0d1f6a7b2e90";
  const failureView = createUiFailureView({
    createElement: () => ({} as never),
    copy: async () => {},
    readText: () => "暂时处理不了，请稍后重试",
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  let nextResponse: Pick<Response, "ok" | "status" | "text" | "blob"> = new Response(null, { status: 200 });
  const request = Object.assign(async () => nextResponse, { text: failureView.text });
  const owned: Array<() => void> = [];
  const scope = {
    signal: undefined,
    assertCurrent(signal?: AbortSignal) { if (signal?.aborted) throw new DOMException("Aborted", "AbortError"); },
    own(release: () => void) { owned.push(release); },
    observe() {},
    listen() {},
  };
  const context = vm.createContext({
    URL, Blob, Response, Event, AbortController, DOMException,
    HTMLIFrameElement: class {},
    document: { body: {} },
    MutationObserver: class { observe() {} disconnect() {} },
  });
  vm.runInContext(FILES, context);
  const filesApi = vm.runInContext("Files", context) as {
    pageFiles(port: object, scope: object, request: object, copy: object): { loadMedia(element: object, path: string): void };
  };
  const files = filesApi.pageFiles({ postMessage() {} }, scope, request, async () => {});

  const makeImage = () => {
    const attrs = new Map<string, string>();
    const events: string[] = [];
    let onErrorEvent: (() => void) | null = null;
    return {
      isConnected: true,
      src: "",
      attrs,
      events,
      waitForError: () => new Promise<void>(resolve => { onErrorEvent = resolve; }),
      setAttribute(name: string, value: string) { attrs.set(name, value); },
      getAttribute(name: string) { return attrs.get(name) ?? null; },
      dispatchEvent(event: { type: string }) {
        events.push(event.type);
        if (event.type === "error") onErrorEvent?.();
        return true;
      },
    };
  };

  // 1. 403 JSON refusal preserves server-localized error copy (previously swallowed by request.text(plainObject)).
  nextResponse = new Response(
    JSON.stringify({ error: "没有权限查看图片", code: "actions.forbidden", call_id: CALL_ID }),
    { status: 403, headers: { "content-type": "application/json" } },
  );
  const img403 = makeImage();
  const err403 = img403.waitForError();
  files.loadMedia(img403, "/api/plugins/x/media/1");
  await err403;
  assert.equal(img403.getAttribute("title"), "没有权限查看图片");
  assert.deepEqual(img403.events, ["error"]);

  // 2. 502 non-JSON HTML error falls back cleanly without throwing SyntaxError.
  nextResponse = new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } });
  const img502 = makeImage();
  const err502 = img502.waitForError();
  files.loadMedia(img502, "/api/plugins/x/media/2");
  await err502;
  assert.equal(img502.getAttribute("title"), "暂时处理不了，请稍后重试");
  assert.deepEqual(img502.events, ["error"]);

  // 3. Aborted load while reading refusal body does not set title or dispatch a stale error event.
  const reading = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<string>();
  nextResponse = {
    ok: false,
    status: 403,
    text: async () => { reading.resolve(); return resume.promise; },
    blob: async () => new Blob([]),
  };
  const imgAborted = makeImage();
  files.loadMedia(imgAborted, "/api/plugins/x/media/3");
  await reading.promise;
  for (const release of owned) release();
  resume.resolve(JSON.stringify({ error: "没有权限查看图片", code: "actions.forbidden" }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(imgAborted.getAttribute("title"), null);
  assert.deepEqual(imgAborted.events, []);
});
