import { releasePage } from "./fixtures/release-pages.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, get, type IncomingMessage, type RequestOptions } from "node:http";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { constants, gunzipSync, gzipSync } from "node:zlib";
import { transformSync } from "esbuild";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { compactPluginModule } from "../scripts/compact-plugin-module.mjs";
import { renderMolisWorkArrivalStylesheet } from "../apps/workbench/dist/page-assets.js";
import { workbenchLanguageResource } from "@molis-ai/molis-work-app-workbench";
import { renderWorkbenchDocument } from "@molis-ai/molis-work-app-workbench/testing";
import { createLocalWebAssets } from "../apps/local-host/dist/web-assets.js";
import { currentLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";

test("W2-18-ASSET-JS-02: Workbench asset cache preserves locale, body, ETag and HEAD while avoiding repeated rendering", async t => {
  let generated = 0;
  // RING-06: comments are notes and are not sent on the shared workbench script. The locale has to live in the program itself.
  const render = () => { generated++; return "/* " + currentLocale() + " */\nglobalThis.assetLocale = " + JSON.stringify(currentLocale()) + ";"; };
  const assets = createLocalWebAssets({ ptyClientFilePath: () => "unused", renderer: {
    renderMolisWorkWorkbenchStylesheet: render, renderMolisWorkWorkbenchClientScript: render,
    renderMolisWorkArrivalStylesheet: render,
    renderMolisWorkSettingsStylesheet: render,
  } });
  const server = createServer((request, response) => runWithLocale(request.headers["accept-language"] === "en" ? "en" : "zh", () => {
    if (!assets.serveWorkbenchAsset(request, response, new URL(request.url!, "http://localhost").pathname)) {
      response.writeHead(404); response.end();
    }
  }));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/assets/molis-work-workbench.js`;
  const first = await fetch(url, { headers: { "accept-encoding": "gzip" } });
  const etag = first.headers.get("etag")!;
  const body = await first.text(), globals: { assetLocale?: string } = {};
  runInNewContext(body, globals);assert.equal(globals.assetLocale, "zh");
  assert.doesNotMatch(body, /\/\* zh \*\//);
  assert.equal(first.headers.get("cache-control"), "private, max-age=0, must-revalidate");
  assert.equal(first.headers.get("content-encoding"), null);
  assert.equal(first.headers.get("vary"), null);
  const cached = await fetch(url, { headers: { "if-none-match": etag } });
  assert.equal(cached.status, 304); assert.equal(await cached.text(), "");
  assert.equal(cached.headers.get("etag"), etag);
  const head = await fetch(url, { method: "HEAD" });
  assert.equal(head.status, 200); assert.equal(await head.text(), ""); assert.equal(head.headers.get("etag"), etag);
  assert.equal(generated, 1);
  const english = await fetch(url, { headers: { "accept-language": "en", "if-none-match": etag } });
  assert.equal(english.status, 200); const englishBody = await english.text(); runInNewContext(englishBody, globals); assert.equal(globals.assetLocale, "en");
  assert.notEqual(englishBody, body);
  assert.notEqual(english.headers.get("etag"), etag); assert.equal(generated, 2);
  assert.equal((await fetch(url)).headers.get("etag"), etag); assert.equal(generated, 2);
});

test("FSS-20 FSS-34 FSS-35: Workbench language and arrival scripts negotiate gzip and revalidate the selected representation", async t => {
  const unexpected = () => assert.fail("a static script never renders another Workbench asset");
  const assets = createLocalWebAssets({ ptyClientFilePath: unexpected, renderer: {
    renderMolisWorkWorkbenchStylesheet: unexpected, renderMolisWorkWorkbenchClientScript: unexpected,
    renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet: unexpected,
  } });
  const server = createServer((request, response) => {
    if (!assets.serveWorkbenchAsset(request, response, request.url!)) { response.writeHead(404); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const read = async (href: string, options: RequestOptions = {}) => {
    const reply = await new Promise<IncomingMessage>((resolve, reject) => { get(origin + href, options, resolve).once("error", reject); });
    const chunks: Buffer[] = [];
    for await (const chunk of reply) chunks.push(chunk);
    return { status: reply.statusCode, headers: reply.headers, body: Buffer.concat(chunks) };
  };

  // The arrival script is shared across languages, but its URL is stable across builds.
  const arrival = "/assets/molis-work-arrival.js";
  const plain = await read(arrival);
  const compressed = await read(arrival, { headers: { "accept-encoding": "gzip" } });
  assert.deepEqual([plain.status, compressed.status], [200, 200]);
  assert.equal(compressed.headers["content-encoding"], "gzip");
  assert.deepEqual(gunzipSync(compressed.body), plain.body);
  assert.ok(compressed.body.length < plain.body.length);
  assert.ok(plain.headers.etag && compressed.headers.etag);
  assert.notEqual(plain.headers.etag, compressed.headers.etag);
  assert.equal(plain.headers["cache-control"], "private, max-age=0, must-revalidate");
  const cached = await read(arrival, { headers: { "accept-encoding": "gzip", "if-none-match": compressed.headers.etag } });
  assert.deepEqual([cached.status, cached.headers.vary, cached.body.length], [304, "Accept-Encoding", 0]);
  assert.equal((await read(arrival, { headers: { "if-none-match": compressed.headers.etag } })).status, 200);

  const sheet = "/assets/molis-work-arrival.css";
  const identity = await read(sheet, { headers: { "accept-encoding": "gzip;q=0" } });
  const gzip = await read(sheet, { headers: { "accept-encoding": "gzip", "if-none-match": identity.headers.etag } });
  assert.deepEqual([identity.status, identity.headers["content-encoding"], gzip.status, gzip.headers["content-encoding"]], [200, undefined, 200, "gzip"]);
  assert.equal(gzip.headers["content-type"], "text/css; charset=utf-8");
  assert.equal(gzip.headers["cache-control"], "private, max-age=0, must-revalidate");
  assert.deepEqual(gunzipSync(gzip.body), identity.body);
  assert.ok(gzip.body.length < identity.body.length);
  assert.notEqual(gzip.headers.etag, identity.headers.etag);
  const hits = await read(sheet, { headers: { "accept-encoding": "gzip", "if-none-match": gzip.headers.etag } });
  assert.deepEqual([hits.status, hits.headers.vary, hits.body.length], [304, "Accept-Encoding", 0]);
  assert.equal((await read(sheet, { headers: { "if-none-match": gzip.headers.etag } })).status, 200);
  assert.equal((await read(sheet, { headers: { "accept-encoding": "*;q=0" } })).status, 406);

  for (const lang of ["zh", "en"]) {
    const page = renderWorkbenchDocument({ lang, title: "Probe", body_html: "" });
    const href = page.match(/data-ui-language-resource[^>]*src="([^"]+)"/u)?.[1];
    assert.ok(href);
    const asset = workbenchLanguageResource(href); assert.ok(asset);
    const identity = await read(href);
    const gzip = await read(href, { headers: { "accept-encoding": "br, GZip" } });
    assert.equal(gzip.headers["content-encoding"], "gzip", lang);
    assert.equal(identity.headers["content-encoding"], undefined, lang);
    assert.equal(identity.headers.etag, asset.etag, lang);
    assert.deepEqual(identity.body, Buffer.from(asset.body), lang);
    assert.deepEqual(gunzipSync(gzip.body), identity.body, lang);
    assert.deepEqual(gzip.body, gzipSync(identity.body, { level: constants.Z_BEST_SPEED }), lang);
    assert.equal(gzip.headers.etag, `"${createHash("sha256").update(gzip.body).digest("base64url")}"`, lang);
    assert.notEqual(gzip.headers.etag, identity.headers.etag, lang);

    for (const [encoding, variant, other] of [["identity", identity, gzip], ["gzip", gzip, identity]] as const) {
      const headers = { "accept-encoding": encoding };
      assert.equal(variant.status, 200, encoding);
      assert.equal(variant.headers.vary, "Accept-Encoding", encoding);
      assert.equal(variant.headers["cache-control"], "private, max-age=31536000, immutable", encoding);
      assert.equal(variant.headers["content-length"], String(variant.body.length), encoding);
      const head = await read(href, { method: "HEAD", headers });
      assert.equal(head.status, 200, encoding); assert.equal(head.body.length, 0, encoding);
      for (const name of ["etag", "vary", "content-type", "content-encoding", "content-length", "cache-control"]) {
        assert.equal(head.headers[name], variant.headers[name], `${encoding} HEAD ${name}`);
      }
      for (const method of ["GET", "HEAD"]) {
        const hit = await read(href, { method, headers: { ...headers, "if-none-match": variant.headers.etag } });
        assert.deepEqual([hit.status, hit.headers.etag, hit.headers.vary, hit.headers["cache-control"], hit.body.length],
          [304, variant.headers.etag, "Accept-Encoding", variant.headers["cache-control"], 0], `${encoding} ${method}`);
      }
      const miss = await read(href, { headers: { ...headers, "if-none-match": other.headers.etag } });
      assert.equal(miss.status, 200, encoding);
      assert.equal(miss.headers.etag, variant.headers.etag, encoding);
      assert.deepEqual(miss.body, variant.body, encoding);
    }

    for (const [accept, encoding] of [
      ["", "identity"], ["br", "identity"], ["gzip;q=0.6", "gzip"], ["*;q=0.5", "gzip"],
      ["gzip;q=0.3, identity;q=0.7", "identity"], ["gzip;q=0.7, identity;q=0.3", "gzip"],
      ["gzip;q=0, *;q=1", "identity"], ["gzip;q=0, gzip", "identity"], ["*;q=0, GZIP; Q=0.700", "gzip"],
      ["*;q=0, identity;q=0.5", "identity"], ["gzip;q=1.1", "identity"], ["gzip;q=0.1234", "identity"],
      ["gzip;q=0, identity;q=0", null], ["*;q=0", null], ["gzip;q=broken, identity;q=0", null],
    ] as const) {
      const selected = await read(href, { method: encoding === null ? "GET" : "HEAD", headers: { "accept-encoding": accept } });
      assert.deepEqual([selected.status, selected.headers["content-encoding"], selected.headers.vary, selected.body.length],
        [encoding === null ? 406 : 200, encoding === "gzip" ? "gzip" : undefined, "Accept-Encoding", 0], accept);
    }
  }
});

test("W2-18-ASSET-JS-01 / RAC-19: served JavaScript compacts trivia while preserving literals and automatic semicolon boundaries", async t => {
  const source = [
    '    const text = "    // literal";',
    '    const template = String.raw`line\n    // template`;',
    '    const interpolated = `head ${1}\n  literal`;',
    '    const nested = `outer ${`inner ${2}\n   kept`}\n  tail`;',
    '    function blockReturned() { return /*\n*/ 1; }',
    '    const regex = /\\/\\/literal/u;',
    '    // an actual source comment',
    '    function returned() { return\n        { wrong: true }; }',
    '    let first = 1, second = 2;',
    '    first\n        ++second;',
    '    const result = { text, template, interpolated, nested, block: blockReturned(), regex: regex.test("//literal"), returned: returned(), first, second };',
  ].join("\n");
  const render = () => source;
  const assets = createLocalWebAssets({ ptyClientFilePath: () => "unused", renderer: {
    renderMolisWorkWorkbenchStylesheet: render, renderMolisWorkWorkbenchClientScript: render,
    renderMolisWorkArrivalStylesheet: render,
    renderMolisWorkSettingsStylesheet: render,
  } });
  const server = createServer((request, response) => {
    void assets.serveWorkbenchAsset(request, response, "/assets/molis-work-workbench.js");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const served = await (await fetch(`http://127.0.0.1:${address.port}/assets/molis-work-workbench.js`)).text();
  assert.doesNotMatch(served, /an actual source comment/);
  assert.ok(Buffer.byteLength(served) < Buffer.byteLength(source));
  assert.deepEqual(new Function(served + "\nreturn result;")(), {
    text: "    // literal", template: "line\n    // template", interpolated: "head 1\n  literal", nested: "outer inner 2\n   kept\n  tail", block: undefined, regex: true, returned: undefined, first: 1, second: 3,
  });
});

test("pre-minified client modules are compacted per bundle and never served from a public shell asset", async t => {
  const urlPack = PAGE_REGISTRATIONS.find(pack => pack.workbench.clientFactory instanceof URL);
  assert.ok(urlPack && urlPack.workbench.clientFactory instanceof URL, "at least one builtin plugin declares clientFactory as a pre-minified URL");
  const source = readFileSync(urlPack.workbench.clientFactory, "utf8");
  const expected = compactPluginModule(source);
  const unused = () => assert.fail("unexpected renderer call");
  const assets = createLocalWebAssets({ ptyClientFilePath: unused, renderer: {
    renderMolisWorkWorkbenchStylesheet: unused, renderMolisWorkWorkbenchClientScript: unused,
    renderMolisWorkArrivalStylesheet: unused, renderMolisWorkSettingsStylesheet: unused,
  } });
  const pathname = `/assets/molis-work-plugins/${urlPack.manifest.plugin_uuid}.js`;
  const server = createServer((request, response) => {
    const handled = assets.serveWorkbenchAsset(request, response, pathname);
    if (!handled) { response.writeHead(404); response.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const port = (server.address() as { port: number }).port;
  const reply = await fetch(`http://127.0.0.1:${port}${pathname}`);
  assert.equal(reply.status, 404);
  const packed = releasePage(urlPack.manifest.plugin_uuid).client!;
  assert.equal(packed, expected);
  assert.ok(Buffer.byteLength(packed, "utf8") <= Buffer.byteLength(source, "utf8"));
});

const normalizedJs = (source: string) => transformSync(source, { loader: "js", minify: true }).code;

function serveWorkbenchTextAsset(
  pathname: string,
  { script = "", sheet = "" }: { script?: string; sheet?: string },
): Promise<{ text: string; bytes: number; type: string | null }> {
  const assets = createLocalWebAssets({
    ptyClientFilePath: () => "/missing-pty-client.js",
    renderer: {
      renderMolisWorkWorkbenchClientScript: () => script,
      renderMolisWorkWorkbenchStylesheet: () => sheet,
      renderMolisWorkArrivalStylesheet: () => "",
      renderMolisWorkSettingsStylesheet: () => "",
    },
  });
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      if (!assets.serveWorkbenchAsset(request, response, pathname)) response.end();
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; }
      fetch(`http://127.0.0.1:${address.port}${pathname}`).then(async response => {
        const body = new Uint8Array(await response.arrayBuffer());
        const type = response.headers.get("content-type");
        server.close(() => resolve({ text: new TextDecoder().decode(body), bytes: body.byteLength, type }));
      }).catch(error => server.close(() => reject(error)));
    });
  });
}

test("the served workbench script keeps Chinese text as UTF-8, not \\u escapes, and is the same program", async () => {
  const script = `
function label() {
  // 这句注释不发。
  return "暂时处理不了，请稍后重试" + " · " + \`第 \${1} 步\`;
}
label();
`;
  const sent = await serveWorkbenchTextAsset("/assets/molis-work-workbench.js", { script });
  assert.match(sent.type ?? "", /charset=utf-8/u);
  assert.match(sent.text, /暂时处理不了，请稍后重试/u);
  assert.equal(Function(`${sent.text}; return label();`)(), "暂时处理不了，请稍后重试 · 第 1 步");
  assert.doesNotMatch(sent.text, /\\u[0-9a-fA-F]{4}/u, "no character is escaped");
  assert.doesNotMatch(sent.text, /这句注释不发/u, "comments are still not sent");
  assert.equal(normalizedJs(sent.text), normalizedJs(script));
  assert.equal(sent.bytes, Buffer.byteLength(sent.text));
});

test("RING-06 served compaction keeps template text, return newlines and side-effect order", async () => {
  const source = `(() => {
    function stopped() { return /* a newline is significant
      */ host.effects.push("unreachable"); }
    function step(value) { host.effects.push(value); return value; }
    host.text = \`first \${step("one")}
      second \${\`nested \${step("two")}\`}
    \`;
    host.matches = /a b\\/c/.test("a b/c");
    host.stopped = stopped();
    if (host.enabled) { step("enabled"); } else { step("disabled"); }
  })();`;
  const sent = await serveWorkbenchTextAsset("/assets/molis-work-workbench.js", { script: source });
  for (const enabled of [true, false]) {
    const host = { enabled, effects: [] };
    Function("host", sent.text)(host);
    assert.deepEqual(host, {
      enabled, effects: ["one", "two", enabled ? "enabled" : "disabled"],
      text: "first one\n      second nested two\n    ", matches: true, stopped: undefined,
    });
  }
  assert.equal(normalizedJs(sent.text), normalizedJs(source), "private binding compaction preserves the same normalized program");
  assert.ok(sent.bytes < Buffer.byteLength(source));
});

test("RING-06 an unparseable served script keeps its exact content", async () => {
  const source = "  /* preserve this */\nconst broken = ;\n  ";
  const sent = await serveWorkbenchTextAsset("/assets/molis-work-workbench.js", { script: source });
  assert.equal(sent.text, source);
});

test("the host compacts scripts and styles without changing the program or child combinator", async () => {
  const script = `
function keepName(value) {
  // The note stays in the source and is not a second program.
  return value + 1;
}
keepName(1);
`;
  const sheet = `
/* A child combinator keeps both sides and the gap. */
.a > .b { color: red; }
`;
  const sentScript = (await serveWorkbenchTextAsset("/assets/molis-work-workbench.js", { script, sheet })).text;
  const sentSheet = (await serveWorkbenchTextAsset("/assets/molis-work-workbench.css", { script, sheet })).text;
  assert.equal(normalizedJs(sentScript), normalizedJs(script));
  assert.match(sentScript, /function keepName\(/);
  assert.equal(transformSync(sentSheet, { loader: "css", minify: true }).code, transformSync(sheet, { loader: "css", minify: true }).code);
  assert.match(sentSheet, /\.a\s*>\s*\.b/);
});
