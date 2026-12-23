import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ShelfSnapshot } from "@molis-ai/molis-work-module-shelf/contract";
import { createExtractablePdf, openShelfService } from "@molis-ai/molis-work-module-shelf";
import { createShelfRouteHandlers, ShelfRouteJobRegistry, shelfStorePorts } from "@molis-ai/molis-work-module-shelf/surface";
import { wordDocument } from "./fixtures/office-files.js";
import { directShelfActions, openTestShelfFiles, platformReads } from "./shelf-direct-actions.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

const API = "/api/platform/shelf";
interface Receipt { item?: { item_id: string }; original_registered?: boolean; code?: string; snapshot?: ShelfSnapshot }

/** The native transport adds no Fetch Metadata: it offers the selected file only in the protected header. */
function admit(env: { origin: string; token: string }, bytes: Buffer, original?: string) {
  const body = JSON.stringify({ filename: "chosen.pdf", mime: "application/pdf", bytes_base64: bytes.toString("base64"), original: true });
  return new Promise<{ status: number; body: Receipt }>((resolve, reject) => {
    const url = new URL(API + "/items", env.origin);
    const request = httpRequest(url, { method: "POST", headers: {
      origin: env.origin, "content-type": "application/json", "content-length": Buffer.byteLength(body),
      "x-molis-work-control-token": env.token, "x-molis-work-idempotency-key": randomUUID(),
      ...(original ? { "sec-molis-work-original-path": encodeURIComponent(original) } : {}),
    } }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        try { resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); }
        catch (error) { reject(error); }
      });
    });
    request.once("error", reject);
    request.end(body);
  });
}

test("PG-026-S1-S3-3 actual Shelf original registration refuses extraction after the original changes, without creating a job or result", async t => {
  const env = await serveHomeRuntime(t);
  const bytes = Buffer.from(createExtractablePdf("the admitted copy"));
  const original = join(realpathSync(env.home), "selected.pdf");
  writeFileSync(original, bytes);
  const response = await admit(env, bytes, original);
  assert.equal(response.status, 200);
  assert.equal(response.body.original_registered, true);
  assert.ok(response.body.item && response.body.snapshot);
  const id = response.body.item.item_id;
  const catalogPath = join(env.home, "plugin-files", "system.shelf", "catalog.json");
  const before = readFileSync(catalogPath, "utf8");
  writeFileSync(original, createExtractablePdf("the changed original"));
  const run = await env.request(API + "/jobs", { method: "POST", body: { recipe: "extract_text", item_id: id } });
  assert.equal(run.status, 400);
  const refused: Receipt = await run.json();
  assert.equal(refused.code, "shelf.origin_changed");
  assert.deepEqual(refused.snapshot?.results, response.body.snapshot.results);
  assert.deepEqual(refused.snapshot?.running_jobs, []);
  assert.equal(readFileSync(catalogPath, "utf8"), before, "no job, failed row or result was persisted");
  const copy = await env.request(API + `/items/${encodeURIComponent(id)}/file`);
  assert.equal(copy.status, 200);
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()), bytes, "the saved copy did not follow the changed original");
});

test("PG-026-S1-S3-4 missing original header keeps the copy and returns partial success with one actual failed original action", async t => {
  const env = await serveHomeRuntime(t);
  const bytes = Buffer.from(createExtractablePdf("copy survives failed registration"));
  const response = await admit(env, bytes);
  assert.equal(response.status, 200);
  assert.equal(response.body.original_registered, false);
  assert.ok(response.body.item);
  const id = response.body.item.item_id;
  const copy = await env.request(API + `/items/${encodeURIComponent(id)}/file`);
  assert.equal(copy.status, 200);
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()), bytes);
  assert.ok(env.host.callLog);
  const failures = env.host.callLog.list(null).filter(row => row.capability_id === "shelf.items.original");
  assert.equal(failures.length, 1, "the original action records its own failure exactly once");
  assert.equal(failures[0]!.ok, false);
  assert.equal(failures[0]!.code, "plugin.materials_original_not_offered");
  assert.equal(failures[0]!.count ?? 1, 1, "no duplicate failure is folded into the row");
  const admissions = env.host.callLog.list(null).filter(row => row.capability_id === "shelf.items.admit");
  assert.equal(admissions.length, 1);
  assert.equal(admissions[0]!.ok, true, "saved bytes remain a successful action");
});

test("the page reads what a document says through the document reader, from its start, and says whether there is more", async t => {
  const env = await serveHomeRuntime(t);
  const add = async (filename: string, bytes: Uint8Array) => {
    const response = await env.request(API + "/items", { method: "POST", body: { filename, bytes_base64: Buffer.from(bytes).toString("base64") } });
    return (await response.json() as Receipt).item!.item_id;
  };
  const text = async (id: string) => await (await env.request(API + `/items/${encodeURIComponent(id)}/text`)).json() as { text: string; truncated: boolean };
  assert.deepEqual(await text(await add("short.docx", wordDocument("Doors open at 18:30"))), { text: "Doors open at 18:30", truncated: false });
  const long = await text(await add("long.docx", wordDocument("word ".repeat(6_000))));
  assert.deepEqual([[...long.text].length, long.truncated], [20_000, true]);
  // A web page file whose type nobody told reads whole: its markup is not a part left out.
  assert.deepEqual(await text(await add("page.html", Buffer.from("<h1>Rules</h1><p>No open fire</p>"))), { text: "Rules\nNo open fire", truncated: false });
  assert.match((await text(await add("film.mp4", Buffer.from("film")))).text, /不支持这种文件格式/u);
  const { materials } = (await (await env.request(API + "/")).json()) as ShelfSnapshot;
  assert.equal(materials.find(item => item.name === "short.docx")!.preview_text, null, "an item is read with shelf:read alone, so a document's text is never on it");
});

test("P1-11 / data-13 Shelf async POST /jobs returns own job_id immediately, cancels strictly that job while sibling keeps running, and notifies SSE invalidation", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-job-id-cancel-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const gate1 = Promise.withResolvers<string>();
  const gate2 = Promise.withResolvers<string>();
  let starts = 0;
  let invalidations = 0;

  const shelf = openShelfService(
    join(home, "plugin-files", "system.shelf"),
    openTestShelfFiles(home),
    {
      reads: platformReads,
      extract: async (_source, options) => {
        const idx = ++starts;
        const gate = idx === 1 ? gate1 : gate2;
        return await new Promise((resolve, reject) => {
          const onAbort = () => reject(options?.signal?.reason ?? new Error("aborted"));
          if (options?.signal?.aborted) { onAbort(); return; }
          options?.signal?.addEventListener("abort", onAbort, { once: true });
          void gate.promise.then(text => {
            options?.signal?.removeEventListener("abort", onAbort);
            resolve({
              text,
              extractor: "fixture",
              pages: [],
              coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] },
            });
          }, reject);
        });
      },
    },
  );
  const itemA = await shelf.admit({ filename: "first.pdf", bytes: Buffer.from(createExtractablePdf("one")), mime: "application/pdf" });
  const itemB = await shelf.admit({ filename: "second.pdf", bytes: Buffer.from(createExtractablePdf("two")), mime: "application/pdf" });

  const jobs = new ShelfRouteJobRegistry(() => { invalidations += 1; });
  t.after(() => jobs.close());
  const actions = directShelfActions(shelfStorePorts(() => shelf, () => ({ available: false, code: "actions.model_required", reason: "No usable test model", text_key: "common.error.model-required" })));
  const retainedDisposes: number[] = [];
  const execution = {
    beforeEffect: async () => {},
    assert_authority_current: () => {},
    retainBackgroundAuthority: () => {
      const slot = retainedDisposes.length;
      retainedDisposes.push(0);
      return Object.assign(async () => {}, {
        assertCurrent: () => {},
        dispose: () => { retainedDisposes[slot] = (retainedDisposes[slot] ?? 0) + 1; },
      });
    },
  };
  const handlers = createShelfRouteHandlers({
    actions,
    jobs,
    execution,
    invokeBackground: (definition, input, control) => actions.invoke(definition, input, control),
  });

  // Start J1 asynchronously — returns 202 + unique job_id immediately without blocking.
  const start1 = await handlers["shelf.job"]!({
    params: {},
    request: { method: "POST", pathname: "/jobs", query: new URLSearchParams(), body: { recipe: "extract_text", item_ids: [itemA.item_id], async: true } },
  });
  assert.equal(start1.status, 202);
  const job1Id = (start1.body as { job_id: string; status: string }).job_id;
  assert.ok(job1Id && (start1.body as { status: string }).status === "running");

  // Concurrently start sibling J2 (simulating Agent/MCP or second surface starting after J1).
  const start2 = await handlers["shelf.job"]!({
    params: {},
    request: { method: "POST", pathname: "/jobs", query: new URLSearchParams(), body: { recipe: "extract_text", item_ids: [itemB.item_id], async: true } },
  });
  assert.equal(start2.status, 202);
  const job2Id = (start2.body as { job_id: string }).job_id;
  assert.notEqual(job2Id, job1Id);

  for (let i = 0; i < 100 && starts < 2; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(starts, 2, "both J1 and sibling J2 are running concurrently");

  // Cancel J1 strictly by its own job_id: J1 cancels, J2 keeps running untouched!
  const beforeCancelInvalidations = invalidations;
  const cancel1 = await handlers["shelf.job.cancel"]!({
    params: { job_id: job1Id },
    request: { method: "POST", pathname: `/jobs/${job1Id}/cancel`, query: new URLSearchParams(), body: {} },
  });
  assert.equal(cancel1.status, 200);
  assert.ok(invalidations > beforeCancelInvalidations, "cancelling J1 emits SSE invalidation");
  assert.equal(retainedDisposes[0], 1, "cancelling J1 disposes its retained background authority once");
  assert.equal(retainedDisposes[1], 0, "cancelling J1 must not dispose sibling J2's background authority");

  const read1 = await handlers["shelf.job.read"]!({
    params: { job_id: job1Id },
    request: { method: "GET", pathname: `/jobs/${job1Id}`, query: new URLSearchParams(), body: {} },
  });
  const cancelled = read1.body as { status: string; error_status: number; error_body: { code: string; text_key: string } };
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual([cancelled.error_status, cancelled.error_body.code, cancelled.error_body.text_key],
    [409, "shelf.cancelled", "workbench.shelf.error.job-cancelled"]);

  const read2Mid = await handlers["shelf.job.read"]!({
    params: { job_id: job2Id },
    request: { method: "GET", pathname: `/jobs/${job2Id}`, query: new URLSearchParams(), body: {} },
  });
  assert.equal((read2Mid.body as { status: string }).status, "running", "cancelling J1 must never cancel sibling J2");

  // Now let J2 finish cleanly: J2 succeeds and emits SSE invalidation.
  const beforeFinishInvalidations = invalidations;
  gate2.resolve("sibling-result-ok");
  for (let i = 0; i < 100; i++) {
    const check = await handlers["shelf.job.read"]!({
      params: { job_id: job2Id },
      request: { method: "GET", pathname: `/jobs/${job2Id}`, query: new URLSearchParams(), body: {} },
    });
    if ((check.body as { status: string }).status !== "running") {
      assert.equal((check.body as { status: string }).status, "succeeded");
      assert.ok((check.body as { result?: { item_id: string } }).result?.item_id);
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.ok(invalidations > beforeFinishInvalidations, "completing J2 emits SSE invalidation");
  assert.equal(retainedDisposes[0], 1, "cancelled J1's retained authority dispose remains idempotent");
  assert.equal(retainedDisposes[1], 1, "completed J2 disposes its retained background authority once");
  const finalSnap = shelf.snapshot();
  assert.equal(finalSnap.results.length, 1, "only sibling J2 filed a result; cancelled J1 wrote nothing");
  assert.equal(finalSnap.results[0]!.source_item_id, itemB.item_id);

  // P1-05 ③: async: true rejects invalid recipe, missing shortcut_id, empty selection, or too few materials synchronously
  // (never returning 202 Accepted or spawning a background job / retaining background authority).
  const retainedBefore = retainedDisposes.length;
  const startsBefore = starts;
  for (const [label, body, expectedCode] of [
    ["missing recipe", { item_ids: [itemA.item_id], async: true }, "shelf.recipe_unavailable"],
    ["unknown recipe", { recipe: "not_a_recipe", item_ids: [itemA.item_id], async: true }, "shelf.recipe_unavailable"],
    ["shortcut without shortcut_id", { recipe: "shortcut", item_ids: [itemA.item_id], async: true }, "shelf.recipe_unavailable"],
    ["empty selection", { recipe: "summarize", item_ids: [], async: true }, "shelf.empty_selection"],
    ["combine with single item", { recipe: "combine", item_ids: [itemA.item_id], async: true }, "shelf.recipe_unavailable"],
  ] as const) {
    const response = await handlers["shelf.job"]!({
      params: {},
      request: { method: "POST", pathname: "/jobs", query: new URLSearchParams(), body: body as Record<string, unknown> },
    });
    assert.notEqual(response.status, 202, `async: true must synchronously reject ${label} instead of returning 202`);
    assert.equal((response.body as { code?: string }).code, expectedCode, `async: true must return ${expectedCode} for ${label}`);
  }
  assert.equal(retainedDisposes.length, retainedBefore, "synchronously rejected async jobs retain zero background authority");
  assert.equal(starts, startsBefore, "synchronously rejected async jobs start zero background runs");
});
