import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { seedConfiguredModels } from "./configured-models.js";
import type { TestHome } from "./test-home.js";

export interface FitMaterials {
  readonly project_evidence: ReadonlyArray<{ ref: number; folder: string; path: string; dependencies?: readonly string[] }>;
  readonly candidates: ReadonlyArray<{ ref: number; kind: string; name: string; description: string; when_to_use?: string }>;
}
type Verdict = { fits: boolean; confidence?: "high" | "medium"; reason: string; evidence?: number[] };
type Judge = (candidate: FitMaterials["candidates"][number], materials: FitMaterials) => Verdict;

/**
 * The verdict a test model gives: a candidate fits when its own words name one of `ids` (the fixture packages' skills say
 * 「用户要做<id>时使用」), resting on every piece of evidence; any other candidate, such as a built-in skill, does not fit.
 */
export const fitsSkills = (ids: readonly string[]): Judge => (candidate, materials) => {
  const fits = ids.some(id => candidate.name === id || candidate.description.includes(id));
  return { fits, reason: "fixture verdict for " + candidate.name, evidence: fits ? materials.project_evidence.map(entry => entry.ref) : [] };
};

const texts = (value: unknown): string[] => typeof value === "string" ? [value]
  : Array.isArray(value) ? value.flatMap(texts) : value && typeof value === "object" ? Object.values(value).flatMap(texts) : [];

/**
 * The Home's text model, as a local server that answers the project automation fit question (`automation.fit`) with `judge`'s verdicts and
 * every other request with an empty object. `asked` is each fit question it received, as the materials the Host sent.
 */
export async function automationFitModel(t: TestContext, fixture: TestHome, judge: Judge = fitsSkills(["review-tests", "coverage-tests", "home-review-tests"])) {
  const asked: FitMaterials[] = [];
  const model = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages?: unknown };
    const fenced = texts(body.messages).map(text => /BEGIN_(MATERIALS_\w+)\n([\s\S]*?)\nEND_\1/u.exec(text)).find(Boolean);
    const materials = fenced ? JSON.parse(fenced[2]!) as Partial<FitMaterials> : undefined;
    let answer = "{}";
    if (materials?.candidates && materials.project_evidence) {
      const question = materials as FitMaterials;
      asked.push(question);
      answer = JSON.stringify({ verdicts: question.candidates.map(candidate => ({ candidate: candidate.ref, ...judge(candidate, question) })) });
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (type: string, value: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model: "fixture-model", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: answer } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
    emit("message_stop", {}); response.end();
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address !== "string");
  const catalog = fixture.host.ensureWebCatalog(fixture.home, openMolisWorkProjectCatalog);
  await seedConfiguredModels(fixture.home, [{ provider_id: "fit-fixture", model_id: "fixture-model" }], `http://127.0.0.1:${address.port}`,
    (options, use) => catalog.withCatalog(options, use));
  return { asked };
}
