import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

const endpoint = "/api/ui/appearance";
const pageProof = "x-molis-work-page-session";

test("FSS-08 FSS-19 FSS-20 FSS-27 FSS-28 B-09 the real Host binds appearance reads and effects to the original page and says a change only as a contentless word on the shell stream", { timeout: 30_000 }, async t => {
  const fixture = await serveHomeRuntime(t);
  const newPage = async () => {
    const response = await fetch(fixture.origin + "/settings/appearance");
    const html = await response.text();
    assert.equal(response.status, 200);
    const cookie = response.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
    const proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(html)?.[1];
    assert.ok(cookie && proof);
    return { cookie, [pageProof]: proof };
  };
  const first = await newPage(), second = await newPage();
  // The read is bound to the document that asks: a cookie or a proof alone, another page's proof, another origin or site, and the
  // Host's control token are all refused.
  const invalidHeaders: Record<string, string>[] = [
    { cookie: first.cookie },
    { [pageProof]: first[pageProof] },
    { ...second, [pageProof]: first[pageProof] },
    { ...first, origin: "http://127.0.0.1:1" },
    { ...first, "sec-fetch-site": "cross-site" },
    { "x-molis-work-control-token": fixture.token },
  ];
  for (const headers of invalidHeaders) {
    const response = await fetch(fixture.origin + endpoint, { headers, signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, 403);
    await response.text();
  }

  // A change reaches the page over the shell's one stream (B-09), which the page session holds open.
  const streamPath = fixture.origin + "/api/events";
  const connection = new AbortController();
  t.after(() => connection.abort());
  const events = await fetch(streamPath, { headers: { ...first, origin: fixture.origin }, signal: connection.signal });
  assert.equal(events.status, 200);
  assert.match(events.headers.get("content-type") ?? "", /^text\/event-stream/u);
  const reader = events.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  /** The next word the stream says of the platform; the shell's other words pass by. */
  const next = async () => {
    for (;;) {
      while (!buffer.includes("\n\n")) {
        const part = await reader.read();
        assert.equal(part.done, false);
        buffer += decoder.decode(part.value, { stream: true });
      }
      const end = buffer.indexOf("\n\n"), block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^(?:id: [^\n]*\n)?event: (\w+)\ndata: (.*)$/u.exec(block);
      if (event?.[1] !== "platform") continue;
      const { seq: _seq, ...word } = JSON.parse(event[2]!);
      return { event: event[1], data: word };
    }
  };

  const command = (path: string, body?: unknown, headers = second) => fetch(fixture.origin + path, {
    method: path === "/api/web-session" ? "DELETE" : "POST",
    headers: { ...headers, origin: fixture.origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const selection = { skin: { id: "folio", revision: 1 }, font: { policy: "follow-skin" }, mono: null };
  // A plugin page of the personal space (Issues runs there since batch 108), as the workbench grants it.
  const space = await fixture.personal([builtinPluginUuid("issues")]);
  const grant = await command(`/projects/${space.project_id}/api/host/plugin-pages`, { plugin_id: "1af96624-4c5a-46a1-a53e-e5e5c6fdb973" });
  assert.equal(grant.status, 200, (await grant.clone().text()).slice(0, 300));
  const { page_id } = await grant.json();
  assert.equal(typeof page_id, "string");
  for (const source of ["x-molis-plugin-page", "x-molis-context-page"]) {
    const framed = { ...second, [source]: page_id };
    const readerPaths = [endpoint, "/api/events"];
    for (const path of readerPaths) {
      const denied = await fetch(fixture.origin + path, { headers: framed, signal: AbortSignal.timeout(2000) });
      assert.equal(denied.status, 403);
      await denied.text();
    }
    const forgedApply = await command(endpoint, { choice: { kind: "selection", selection } }, framed);
    assert.equal(forgedApply.status, 403);
    await forgedApply.text();
  }
  const untouched = await fetch(fixture.origin + endpoint, { headers: second });
  assert.equal((await untouched.json()).current.selection.skin.id, "garden-pottery", "a refused frame wrote nothing");
  // The server-side undo is gone; no route may pick its old path up, even from the original page: it gets the same refusal as a path
  // that never existed (the Host answers an unrouted Home path by asking for a project) and the choice stays as it was.
  const unrouted = async (path: string) => {
    const response = await command(path, { application_id: randomUUID() }, first);
    return [response.status, await response.text()] as const;
  };
  const undo = await unrouted(endpoint + "/undo");
  assert.ok(undo[0] >= 400 && undo[0] < 500, `the old undo path answers ${undo[0]}`);
  assert.deepEqual(undo, await unrouted(endpoint + "/never-a-route"));
  assert.equal((await (await fetch(fixture.origin + endpoint, { headers: first })).json()).current.selection.skin.id, "garden-pottery");
  const apply = await command(endpoint, { choice: { kind: "selection", selection } });
  assert.equal(apply.status, 200, (await apply.clone().text()).slice(0, 500));
  const { current } = await apply.json();
  assert.deepEqual(current.selection, selection);
  // The host supplies the current appearance to a newly opened plugin document without
  // granting that document access to the appearance endpoint.
  const document = await fetch(fixture.origin + `/projects/${space.project_id}/plugins/${builtinPluginUuid("issues")}?frame=workbench`);
  assert.equal(document.status, 200);
  const head = (await document.text()).split("</head>")[0]!;
  assert.ok(head.includes('id="ui-environment"') && head.includes(JSON.stringify(current.snapshot)));
  assert.ok(current.stylesheet && head.includes('href="' + current.stylesheet + '"'));
  // The stream says only which state changed; the page rereads through its own authorized request.
  assert.deepEqual(await next(), { event: "platform", data: { kind: "platform", partition_id: null, topic: "appearance" } });
  const db = new DatabaseSync(join(fixture.home, "home", "home.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT selection_json FROM appearance_selection WHERE id = 1").get() as { selection_json: string };
    assert.deepEqual(JSON.parse(row.selection_json), selection);
  } finally { db.close(); }

  const revoked = await command("/api/web-session", undefined, first);
  assert.equal(revoked.status, 200);
  await revoked.text();
  const closed = await reader.read().then(part => part.done, () => true);
  assert.equal(closed, true);
  const old = await fetch(fixture.origin + endpoint, { headers: { ...second, [pageProof]: first[pageProof] }, signal: AbortSignal.timeout(2000) });
  assert.equal(old.status, 403);
  await old.text();
  // The page that still holds a current proof puts the earlier look back by setting it again.
  const back = await command(endpoint, { choice: { kind: "restore" } });
  assert.equal(back.status, 200);
  assert.equal((await back.json()).current.selection.skin.id, "garden-pottery");
});
