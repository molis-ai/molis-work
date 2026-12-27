import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPages } from "@molis-ai/molis-work-plugin-sdk/browser";
import { GOALS_PLUGIN_API } from "../plugin-api.js";
import type { Route } from "./dom.js";

export function readGoalArtifacts<T>(route: Route, goal: string, kind: "deliverables" | "candidates" | "artifact-inputs", left: () => boolean, fallback: string) {
  return collectPages<T>(cursor => {
    const query = new URLSearchParams();
    if (kind === "candidates") query.set("kind", kind);
    if (cursor !== null) query.set("cursor", cursor);
    const path = GOALS_PLUGIN_API + "/goals/" + encodeURIComponent(goal) + (kind === "artifact-inputs" ? "/artifact-inputs" : "/deliverables");
    return molisWorkRequest<Page<T>>(route(query.size ? path + "?" + query : path), { fallback });
  }, { onPage: () => !left() });
}

type Proposal = { reference: { version_uuid: string }; proposed: boolean; reason: string | null };

/** The platform describes availability. Only the Goal owner's permission-checked list includes the proposer's own reason. */
export function proposalReader(route: Route, goalId: () => string) {
  let latest = 0;
  return async (article: HTMLElement, panel: string) => {
    const turn = ++latest, goal = goalId();
    if (panel !== "description" && panel !== "requirements") return;
    const section = article.querySelector(panel === "description" ? "[data-goal-inputs]" : "[data-goal-deliverables]");
    const rows = [...section?.querySelectorAll<HTMLElement>("[data-version-uuid]:has([data-placement-input-accept])") ?? []];
    if (!rows.length) return;
    const left = () => latest !== turn || !article.isConnected || goal !== goalId();
    const failed = globalThis.t.text("goals.inputs.proposal-unavailable");
    const reasons = new Map<string, string>();
    let fallback = "";
    try {
      const links = await readGoalArtifacts<Proposal>(route, goal, panel === "description" ? "artifact-inputs" : "deliverables", left, failed);
      for (const link of links) if (link.proposed && link.reason) reasons.set(link.reference.version_uuid, link.reason);
    } catch { fallback = failed; }
    if (left()) return;
    for (const row of rows) {
      const target = row.querySelector<HTMLElement>("[data-goal-proposal]");
      if (!target || !row.isConnected || !row.querySelector("[data-placement-input-accept]")) continue;
      const reason = reasons.get(row.dataset.versionUuid!);
      target.textContent = reason ? globalThis.t.text("goals.inputs.proposal-reason", { reason }) : fallback;
      target.hidden = !target.textContent;
    }
  };
}
