/**
 * How well Todo organizes materials with a real model, over the 60 hand-labelled samples of this folder.
 *
 *   MOLIS_EVAL_API_KEY=… pnpm exec tsx scripts/evaluation/todo-organize/run.mts --model <id> --base-url <url> [--api-format anthropic-messages]
 *     [--method basic|organizer] [--kind minutes|mail|retro] [--purpose tuning|validation|holdout_ood] [--id mail-03,retro-11] [--at-once 6] [--max-output 32000] [--json <file>]
 *
 * Every sample goes through `todo.organize.extract` in a project of its own, in a scratch Home that is deleted afterwards. The key is read from
 * the environment only. Exit code 1 means that a sample could not be organized at all, never that the answers were poor: this measures.
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { LOCAL_PERSON_ACTOR_ID, bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ModelApiFormat } from "@molis-ai/molis-work-contracts/services/models";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, projectActionAvailability, type LocalWebCatalogRunner } from "@molis-ai/molis-work-app-local-host/testing";
import { TODO_PLUGIN_ID, todoActions, todoOrganizeActions } from "@molis-ai/molis-work-plugin-todo";
import { assertOutputPathOutsideRealHome, withIsolatedEvaluationHome } from "../home-guard.mjs";
import { configureIsolatedModelProvider } from "../stand-in-server.mjs";
import { mail } from "./mail.mts";
import { minutes } from "./minutes.mts";
import { retro } from "./retro.mts";
import type { OrganizeSample } from "./sample.mts";
import { scoreSample, tally, type SampleScore } from "./score.mts";

/** The samples were written in mid-December 2026. Everyone who measures does so on the same evening, or "by Friday" would mean another thing each week. */
const MEASURED_ON = "2026-12-22T22:30:00+08:00";
const RealDate = Date, shift = RealDate.parse(MEASURED_ON) - RealDate.now();
globalThis.Date = class extends RealDate {
  constructor(...parts: []) { if (parts.length) super(...parts); else super(RealDate.now() + shift); }
  static override now(): number { return RealDate.now() + shift; }
} as DateConstructor;

const { values } = parseArgs({ options: { model: { type: "string" }, "base-url": { type: "string" }, "api-format": { type: "string", default: "anthropic-messages" },
  method: { type: "string", default: "basic" }, kind: { type: "string" }, purpose: { type: "string" }, id: { type: "string" }, "at-once": { type: "string", default: "6" }, "max-output": { type: "string", default: "32000" }, json: { type: "string" } } });
const apiKey = process.env.MOLIS_EVAL_API_KEY;
if (!values.model || !values["base-url"] || !apiKey) throw new Error("Give --model and --base-url, and the key in MOLIS_EVAL_API_KEY");
if (values.json) assertOutputPathOutsideRealHome(values.json);
const samples = [...minutes, ...mail, ...retro].filter(sample => (!values.kind || sample.kind === values.kind) && (!values.purpose || sample.purpose === values.purpose)
  && (!values.id || values.id.split(",").some(id => sample.id.endsWith(id))));

const { result } = await withIsolatedEvaluationHome({}, async home => {
  installHostUiText();
  let withCatalog!: LocalWebCatalogRunner;
  const host = new MolisWorkLocalHost({ homeDirectory: home, workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    actionAvailability: projectActionAvailability((settings, operation) => withCatalog(settings, operation), home) });
  try {
    withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
    await configureIsolatedModelProvider({ home, withCatalog, providerId: "eval-live", displayName: "Evaluation model", baseUrl: values["base-url"]!, apiFormat: values["api-format"] as ModelApiFormat, modelId: values.model!, apiKey, maxOutputTokens: Number(values["max-output"]) });
    const organize = async (sample: OrganizeSample): Promise<SampleScore & { error?: string; raw_replies?: string[]; ms: number }> => {
      const started = Date.now();
      const project = await withCatalog({ homeDirectory: home }, async catalog => {
        const made = await catalog.createProject({ display_name: sample.id, actor_id: LOCAL_PERSON_ACTOR_ID });
        catalog.addProjectPlugin({ project_id: made.project_id, plugin_id: TODO_PLUGIN_ID, actor_id: LOCAL_PERSON_ACTOR_ID });
        return molisWorkHostProjectReference({ projectId: made.project_id, databasePath: made.database_path });
      });
      const person = await host.localPersonContext(project), client = bindActionClient(host.actionClient(project), () => person);
      const existing = new Map<string, string>();
      for (const [key, item] of Object.entries(sample.existing)) existing.set(key, (await client.invoke(todoActions.create, { ...item })).item.id);
      try {
        const { batch } = await client.invoke(todoOrganizeActions.extract, { method: values.method as "basic" | "organizer", me: [...sample.me], materials: [{ title: sample.title, text: sample.text, received_at: sample.received_at }] });
        const failed = batch.materials.find(material => material.failure)?.failure;
        return { ...scoreSample(sample, batch.candidates, existing), ...(batch.raw_replies?.length ? { error: "unreadable", raw_replies: batch.raw_replies.map(reply => reply.text) } : failed ? { error: failed } : {}), ms: Date.now() - started };
      } catch (error) {
        return { ...scoreSample(sample, [], existing), error: [(error as { code?: string }).code, (error as { details?: { reason?: string } }).details?.reason, (error as Error).message].filter(Boolean).join(": ").slice(0, 200), ms: Date.now() - started };
      }
    };
    const queue = [...samples], scores: Awaited<ReturnType<typeof organize>>[] = [];
    await Promise.all(Array.from({ length: Math.max(1, Number(values["at-once"])) }, async () => {
      for (let sample = queue.shift(); sample; sample = queue.shift()) {
        const score = await organize(sample);
        scores.push(score);
        console.log(`${score.sample_id}  ${score.found}/${score.expected}  +${score.false_alarms}  ${(score.ms / 1000).toFixed(1)}s${score.error ? `  ${score.error}` : ""}`);
      }
    }));
    return scores;
  } finally {
    // What was measured is kept even when the Home takes too long to close.
    await host.close().catch(error => console.error(`The scratch Home did not close cleanly: ${(error as Error).message}`));
  }
});

const scores = [...result].sort((a, b) => a.sample_id.localeCompare(b.sample_id)), kindOf = new Map(samples.map(sample => [sample.id, sample.kind]));
const report = { model: values.model, method: values.method, at: new RealDate().toISOString(), all: tally(scores),
  by_kind: Object.fromEntries(["minutes", "mail", "retro"].map(kind => [kind, tally(scores.filter(score => kindOf.get(score.sample_id) === kind))])),
  not_organized: scores.filter(score => score.error).map(score => ({ sample_id: score.sample_id, error: score.error })), scores };
const line = (name: string, value: ReturnType<typeof tally>) => `${name.padEnd(8)} ${value.found}/${value.expected} found (${(value.recall * 100).toFixed(1)}%), ${value.false_alarms} false alarms (precision ${(value.precision * 100).toFixed(1)}%)  ${JSON.stringify(value.wrong)}`;
console.log([line("all", report.all), ...Object.entries(report.by_kind).map(([kind, value]) => line(kind, value))].join("\n"));
if (values.json) writeFileSync(values.json, `${JSON.stringify(report, null, 2)}\n`);
process.exitCode = report.not_organized.length ? 1 : 0;
