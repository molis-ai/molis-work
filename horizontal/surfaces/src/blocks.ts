import { actionReachesAudience, requireSynchronous, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PresentationBlockDeclaration, PresentationBlockInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { SurfaceBlockOffer, SurfaceBlockRequest, SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { isPresentationBlockReader, presentationBlockLooks, presentationBlockProblems } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ownsView } from "./operations.js";
import { checkCurrent, readFailureReason, surfaceErrors, viewRef, type SurfaceBlockPorts, type SurfacePlugin } from "./ports.js";
import { startDeadline } from "./values.js";

// The figures, charts and pictures plugins declare (`presentation.blocks`, decision 132), for whichever page puts them: listed from the
// declarations and read from their owners. Nothing here knows a plugin by name, or how a block is drawn.

interface Found { readonly plugin: SurfacePlugin; readonly block: PresentationBlockDeclaration; readonly view: ActionView }

/** The one reader of this block the caller can use now. Two that match name no owner, so neither is used. */
function readerOf(plugin: SurfacePlugin, block: PresentationBlockDeclaration, views: readonly ActionView[], ports: SurfaceBlockPorts): ActionView | undefined {
  const matches = views.filter(view => viewRef(view) === block.capability_id && view.action.scope === plugin.scope && ownsView(plugin, view)
    && (view.provider.project_id === undefined || view.provider.project_id === ports.caller.project_id)
    && view.availability.available && actionReachesAudience(view.action, ports.caller.audience) && isPresentationBlockReader(view, block.gives, block.of));
  return matches.length === 1 ? matches[0] : undefined;
}

async function directory(ports: SurfaceBlockPorts) {
  checkCurrent(ports);
  await ports.beforeEffect();
  const [plugins, discovered] = await Promise.all([ports.catalog(), ports.discover()]);
  checkCurrent(ports);
  return { plugins, discovered };
}

export async function listBlocks(ports: SurfaceBlockPorts): Promise<SurfaceBlockOffer[]> {
  const { plugins, discovered } = await directory(ports);
  return plugins.filter(plugin => plugin.state === "running").flatMap(plugin => (plugin.presentation?.blocks ?? []).flatMap(block => {
    const title = tryOwnedTextRef(block.title, plugin.text_owner);
    if (!title || !readerOf(plugin, block, discovered.views, ports)) return [];
    return [{ plugin_id: plugin.plugin_id, block_id: block.id, title, gives: block.gives, ...(block.of ? { of: block.of } : {}), ...(block.look ? { look: block.look } : {}) }];
  }));
}

/** The answers in the order asked. They share the composition's deadline and places, so a page full of blocks waits no longer than one. */
export async function readBlocks(requests: readonly SurfaceBlockRequest[], ports: SurfaceBlockPorts): Promise<SurfaceBlockResult[]> {
  const deadline = startDeadline(ports.signal);
  try {
    const found = await deadline.prepare(directory(ports));
    if (!found) throw surfaceErrors.compose_failed("Block directory unavailable", { key: "common.error.internal" });
    const results: SurfaceBlockResult[] = [], jobs: Array<Found & { place: number; input: PresentationBlockInput }> = [];
    requests.forEach((request, place) => {
      const offers = found.plugins.filter(plugin => plugin.plugin_id === request.plugin_id && plugin.state !== "uninstalled")
        .flatMap(plugin => (plugin.presentation?.blocks ?? []).filter(block => block.id === request.block_id).map(block => ({ plugin, block })));
      const offer = offers.find(entry => entry.plugin.state === "running") ?? offers[0];
      if (!offer) { results[place] = { state: "unoffered" }; return; }
      const { plugin, block } = offer, title = tryOwnedTextRef(block.title, plugin.text_owner), named = title ? { title } : {};
      if (plugin.state !== "running") { results[place] = { state: plugin.state === "disabled" ? "disabled" : "unreadable", ...named }; return; }
      results[place] = { state: "unreadable", ...named };
      // A block about an object is asked about one of its own kind, and one about the plugin as a whole about none.
      if (block.of !== request.subject?.kind) return;
      const view = readerOf(plugin, block, found.discovered.views, ports);
      if (view) jobs.push({ plugin, block, view, place, input: { ...(request.subject ? { subject: request.subject } : {}), ...(request.choice ? { choice: request.choice } : {}) } });
    });
    const views = [...new Set(jobs.map(job => job.view))], retained = views.length ? found.discovered.retain(views) : undefined;
    const current = () => { checkCurrent(ports); requireSynchronous(retained?.()); };
    await deadline.read(jobs, current, ({ view, input }, signal) => ports.block(view, input, signal, current), ({ plugin, block, view, place, input }, result) => {
      const title = tryOwnedTextRef(block.title, plugin.text_owner);
      if ("error" in result) {
        const kind = actionErrorKind(result.error);
        if (kind === "forbidden" || kind === "not_found") { results[place] = { state: kind === "forbidden" ? "forbidden" : "deleted", ...(title ? { title } : {}) }; return; }
      }
      const problems = "value" in result ? presentationBlockProblems(block, input, result.value) : [];
      if ("value" in result && title && !problems.length) {
        const looks = presentationBlockLooks(block.gives, result.value as never);
        // The look its owner declared opens it, where this answer can take it.
        results[place] = { state: "ok", title, gives: block.gives, owner_prefix: plugin.text_owner.prefix, answer: result.value, looks: [...looks.filter(look => look === block.look), ...looks.filter(look => look !== block.look)] };
        return;
      }
      ports.diagnostic?.("block_unavailable", { plugin_id: plugin.plugin_id, provider_id: view.provider.provider_id, ref: viewRef(view),
        reason: "error" in result ? readFailureReason(result.error) : `invalid:${problems.slice(0, 3).join(",") || "title"}` });
    });
    current();
    return results;
  } finally { deadline.dispose(); }
}
