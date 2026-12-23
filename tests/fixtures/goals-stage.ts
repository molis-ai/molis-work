import assert from "node:assert/strict";
import { createContext, runInContext, Script } from "node:vm";
import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import type { MolisWorkWebView } from "@molis-ai/molis-work-app-workbench";
import { GOALS_PLUGIN_ID, type GoalDocumentCollection } from "@molis-ai/molis-work-plugin-goals";
import { composeGoalsPage, type GoalsStageData } from "@molis-ai/molis-work-plugin-goals/page";
import { pageClientScript } from "./page-client-script.js";
import { pageTextScript } from "./page-text.js";
import { withGoalLocale } from "../goals-page-mount.js";

export type GoalStagePage = UiPageData<GoalsStageData>;
export const goalStagePath = "/api/stage/" + GOALS_PLUGIN_ID;

/** Read the actual declared page through the local Host. No DOM or executable client arrives over the read channel. */
export async function readGoalsStage(base: string, input: Record<string, string> = {}, locale = "zh"): Promise<GoalStagePage> {
  const response = await fetch(base + goalStagePath + "?" + new URLSearchParams(input), { headers: { cookie: `molis_work_locale=${locale}` } });
  assert.equal(response.status, 200, response.status === 200 ? undefined : await response.text());
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const { page } = await response.json() as { page: GoalStagePage };
  assert.deepEqual(page.request, input);
  assert.ok(page.data && page.context);
  assert.equal("html" in page.data, false);
  return page;
}

const project = (id: string, title: string) => ({
  projectId: () => id, projectTitle: () => title,
  route: (path: string) => (id ? "/projects/" + encodeURIComponent(id) : "") + path,
});

/** Assemble the same body as a browser refresh or a document read. */
export function goalParts(page: GoalStagePage, id: string, title: string, locale = "zh") {
  return withGoalLocale(locale, () => {
    const { view, documents, stage, selection } = composeGoalsPage(project(id, title), page);
    const goal = page.request?.goal_id;
    return {
      refresh: () => withGoalLocale(locale, () => stage.renderMolisWorkRefreshFragment(view, goal, selection === "archive", selection === "trash", page.request?.projection === "collection")),
      document: () => withGoalLocale(locale, () => documents.renderGoalDocumentFragment(view, goal ?? "", selection)),
      momentum: () => withGoalLocale(locale, () => documents.renderMolisWorkMomentumFragment(view, goal ?? "", selection)),
    };
  });
}

let client: Script | undefined;
/** Stop after the registered ESM's first write. Interactions, subscriptions and history are exercised in a real frame. */
export function goalsFirstPaint(page: GoalStagePage, id: string, title: string, locale = "zh") {
  const painted = Symbol("painted");
  let html = "";
  const root = {
    dataset: {} as Record<string, string>, className: "",
    set innerHTML(value: string) { html = value; throw painted; },
  };
  // The SDK's Markdown reader allocates its entity decoder when the browser module loads.
  // No reference is expanded during the first write. Actual decoding is exercised in Chrome.
  const document = { documentElement: { lang: locale }, createElement: () => Object.freeze({}) };
  const context = createContext({ document, window: {}, Date, crypto, URL, URLSearchParams, TextEncoder, TextDecoder });
  runInContext(pageTextScript(locale, "goals"), context);
  client ??= new Script(pageClientScript("goals"));
  const mount = client.runInContext(context);
  try {
    mount({ root, ...project(id, title), view: { initial: structuredClone(page) } });
  } catch (error) { if (error !== painted) throw error; }
  assert.ok(html);
  assert.equal(root.dataset.workSurface, GOALS_PLUGIN_ID);
  assert.equal(root.dataset.boardView, page.data!.selection);
  assert.equal(root.dataset.directGoal, String(Boolean(page.request?.goal_id)));
  return { html, dataset: root.dataset, className: root.className };
}

/** Frozen pre-migration collection used by the bilingual drawing fixtures. Real versions are covered by stage action tests. */
export function frozenGoalsStage(view: MolisWorkWebView, selection: GoalDocumentCollection, goal_id?: string): GoalStagePage {
  const collection = view as unknown as GoalsStageData["collection"];
  return {
    request: { collection: selection, ...(goal_id ? { goal_id } : {}) },
    context: { demo: false, creatable_kinds: [] },
    data: { selection, collection, selected: null, presentation_states: [], artifact_subject_id: null,
      proposal_versions: collection.snapshot.goal_tree_proposals.map(proposal => ({ proposal_id: proposal.proposal_id, review_version: String(proposal.version) })) },
  };
}

export async function readGoalDocument(base: string, id: string, goal_id: string, locale = "zh"): Promise<string> {
  const page = await readGoalsStage(base, { route_kind: "document", goal_id, view: "current" }, locale);
  const html = goalParts(page, id, id, locale).document();
  assert.ok(html);
  return html;
}

export async function readGoalPage(base: string, id: string, goal_id: string): Promise<string> {
  const response = await fetch(`${base}/goals/${encodeURIComponent(goal_id)}`);
  assert.equal(response.status, 200);
  const shell = await response.text();
  assert.ok(shell.includes(`data-plugin-client="${GOALS_PLUGIN_ID}"`));
  assert.doesNotMatch(shell, /<section[^>]+data-goal-canvas-shell\b/u);
  const page = await readGoalsStage(base, { collection: "current", goal_id });
  return goalsFirstPaint(page, id, id).html;
}
