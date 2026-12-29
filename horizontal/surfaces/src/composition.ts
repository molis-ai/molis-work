import { createHash } from "node:crypto";
import { ActionError, requireSynchronous, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { type HomeLayout, type SurfaceCorrectionInput, type SurfaceDescription, type SurfaceGroup, type SurfaceRequest } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { assertSurfaceDescription } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { composeHome } from "./home.js";
import { composeObjects, groupState, readAttention, retainDisplayedOperations, type ObjectSource } from "./objects.js";
import { deliveredSubjects, positionFor, type Position } from "./operations.js";
import { checkCurrent, invalidInput, subjectKey, surfaceErrors, type SurfaceComposePorts, type SurfaceCorrectPorts, type SurfacePlugin } from "./ports.js";
import { homeLayoutRowOverridesAsCorrections } from "./home-layouts.js";
import type { SurfaceCorrectionsSnapshot } from "./stores.js";
import { startDeadline } from "./values.js";

export interface ComposeRead {
  request: SurfaceRequest;
  ports: SurfaceComposePorts;
  position: Position;
  plugins: readonly SurfacePlugin[];
  views: readonly ActionView[];
  delivered: ReadonlySet<string>;
  corrections: SurfaceCorrectionsSnapshot;
  deadline: ReturnType<typeof startDeadline>;
  current(): void;
  retain(views: readonly ActionView[]): void;
}

function homeFor(request: SurfaceRequest, ports: SurfaceComposePorts) {
  if (request.slot.kind !== "home") return undefined;
  const { caller } = ports;
  if (!caller.principal || !isDirectPerson({ ...caller, principal: caller.principal })) {
    throw new ActionError("actions.forbidden", "Home requires the direct user", { text_key: "workbench.surfaces.error.home-person-only" });
  }
  if (!caller.project_id) throw new ActionError("actions.scope_mismatch", "Home requires a project", { text_key: "common.error.forbidden" });
  if (!ports.home) throw surfaceErrors.compose_failed("Home provider unavailable", { key: "common.error.internal" });
  return ports.home;
}

const revisionFor = (data: unknown) => createHash("sha256").update(canonicalJsonText(data, "null")).digest("hex");
const CACHE_LIMIT = 64;
const reasonKeys = {
  home: "workbench.surfaces.reason.home",
  attention: "workbench.surfaces.reason.attention",
  conversation: "workbench.surfaces.reason.conversation",
  discussion: "workbench.surfaces.reason.discussion",
  "plugin-slot": "workbench.surfaces.reason.plugin-slot",
} as const;

function homeOverridesSnapshot(layout: HomeLayout | null | undefined): SurfaceCorrectionsSnapshot {
  const items = homeLayoutRowOverridesAsCorrections(layout);
  return { revision: items.length ? revisionFor(items) : "0", corrections: items };
}

function compositionReason(read: ComposeRead, simpler: boolean, adjusted: boolean): SurfaceDescription["reason"] {
  const position = reasonKeys[read.request.slot.kind as keyof typeof reasonKeys];
  if (!position || !read.position.forms.length) return undefined;
  return { owner: "workbench", key: simpler
    ? adjusted ? "workbench.surfaces.reason.adjusted-simpler" : "workbench.surfaces.reason.simpler"
    : adjusted ? "workbench.surfaces.reason.adjusted" : position };
}

export class SurfaceCompositionService {
  readonly #cache = new Map<string, SurfaceDescription>();

  async compose(submitted: SurfaceRequest, ports: SurfaceComposePorts): Promise<SurfaceDescription> {
    // The caller can change its selection while we wait for the catalog or the providers.
    const request = structuredClone(submitted);
    const home = homeFor(request, ports);
    const retainedDeadline = ports.deadline ?? home?.deadline;
    const deadline = retainedDeadline ?? startDeadline(ports.signal);
    try {
      checkCurrent(ports);
      const checked = await deadline.prepare(ports.beforeEffect().then(() => true));
      checkCurrent(ports);
      if (!checked) throw surfaceErrors.compose_failed("Surface position lookup failed", { key: "common.error.internal" });
      const catalog = await deadline.prepare(Promise.resolve(ports.catalog()));
      checkCurrent(ports);
      if (!catalog) throw surfaceErrors.compose_failed("Plugin catalog unavailable", { key: "common.error.internal" });
      const plugins = home ? catalog.filter(plugin => plugin.home && plugin.state !== "uninstalled") : catalog;
      const catalogCurrent = home?.retainCatalog(plugins) ?? ports.retainCatalog?.(plugins);
      const guards = new Set<() => void>();
      const retained = new Set<ActionView>();
      const current = () => {
        checkCurrent(ports);
        for (const guard of guards) requireSynchronous(guard());
        requireSynchronous(catalogCurrent?.());
      };
      const position = positionFor(request.slot, plugins);
      ports.keepPosition?.(position.forms, request.slot.kind !== "attention");
      const delivered = deliveredSubjects(request);
      current();
      if (!deadline.active) throw surfaceErrors.compose_failed("Action discovery deadline expired", { key: "common.error.internal" });
      const discovered = await deadline.prepare(Promise.resolve(ports.discover()));
      current();
      if (!discovered) throw surfaceErrors.compose_failed("Action directory unavailable", { key: "common.error.internal" });
      const views = home ? discovered.views.filter(view => view.provider.project_id === undefined || view.provider.project_id === ports.caller.project_id) : discovered.views;
      const retain = (selected: readonly ActionView[]) => {
        const available = [...new Set(selected)].filter(view => view.availability.available && !retained.has(view));
        if (available.length) {
          guards.add(discovered.retain(available));
          for (const view of available) retained.add(view);
        }
        current();
      };
      const corrections = home && ports.homeLayout
        ? homeOverridesSnapshot(ports.homeLayout())
        : ports.corrections.read(request.slot);
      const read = { request, ports, position, plugins, views, delivered, corrections, deadline, current, retain };
      const result = home ? await composeHome(read, home) : await composeGroup(read);
      current();
      const reason = compositionReason(read, result.simpler, result.adjusted);
      const { actor_id, project_id, audience, plugin_install_id, calling_plugin_uuid } = ports.caller;
      const subjects = !home && request.slot.kind !== "attention" ? request.subjects : undefined;
      const revision = revisionFor([[actor_id, project_id, audience, plugin_install_id, calling_plugin_uuid], request.slot, request.expanded,
        subjects, [...delivered].sort(), corrections.revision, result, reason]);
      const cached = this.#cache.get(revision);
      if (cached) return structuredClone(cached);
      const candidate: SurfaceDescription = { composed_by: "rules", revision, corrections_revision: corrections.revision, groups: result.groups, ...(reason ? { reason } : {}) };
      return this.checked(candidate);
    } finally { if (!retainedDeadline) deadline.dispose(); }
  }

  async correct(submitted: SurfaceCorrectionInput, ports: SurfaceCorrectPorts) {
    const input = structuredClone(submitted);
    requireSynchronous(ports.current());
    const plugins = input.slot.kind === "plugin-slot" ? await ports.catalog() : [];
    requireSynchronous(ports.current());
    const position = positionFor(input.slot, plugins);
    if (!position.forms.length) throw surfaceErrors.mount_not_declared("Mount declares no accepted forms", { key: "common.error.not-found" });
    if ((input.form && !position.forms.includes(input.form)) || (input.subject && position.refuse.has(input.subject.kind))) {
      throw invalidInput("Form or subject not allowed at this position");
    }
    if (input.slot.kind === "home") {
      if (!ports.homeLayouts) throw new ActionError("actions.forbidden", "Home layout requires the direct user", { text_key: "workbench.surfaces.error.home-person-only" });
      const { layout } = await ports.homeLayouts.correct(input, ports, () => ports.now());
      return { corrections_revision: homeOverridesSnapshot(layout).revision };
    }
    return ports.corrections.correct(input, ports, () => ports.now());
  }

  private checked(candidate: SurfaceDescription): SurfaceDescription {
    let result: ReturnType<typeof assertSurfaceDescription>;
    try { result = assertSurfaceDescription(candidate, candidate); }
    catch { throw surfaceErrors.compose_failed("Surface candidate failed validation", { key: "common.error.internal" }); }
    if (result.dropped.length) throw surfaceErrors.compose_failed("Surface candidate failed validation", { key: "common.error.internal" });
    this.#cache.set(candidate.revision, structuredClone(result.description));
    if (this.#cache.size > CACHE_LIMIT) this.#cache.delete(this.#cache.keys().next().value!);
    return result.description;
  }
}

async function composeGroup(read: ComposeRead) {
  const { request, position, deadline } = read;
  const isAttention = request.slot.kind === "attention";
  const { sources, unreadable } = isAttention ? readAttention(read) : {
    sources: (request.subjects ?? []).map(subject => ({ subject, kind: "request" } satisfies ObjectSource)), unreadable: false,
  };
  const objects = await composeObjects(read, sources);
  const { visible, excluded, facts } = objects;
  const canFold = request.slot.kind === "conversation" || request.slot.kind === "discussion";
  const hidden = visible.slice(position.max);
  const overflow = canFold && !request.expanded ? hidden.filter(row => row.revision !== undefined).length : 0;
  const shown = request.expanded && canFold ? visible.filter((row, index) => index < position.max || row.revision !== undefined) : visible.slice(0, position.max);
  const group: SurfaceGroup = { kind: isAttention ? "attention" : "slot",
    ...groupState(shown, unreadable || objects.unreadable || objects.unproved || !deadline.active), items: shown.map(row => row.item),
    ...(overflow ? { overflow: { count: overflow } } : {}), ...(excluded ? { excluded } : {}) };
  if (request.slot.kind === "discussion" && read.ports.discussion) {
    const { views, keep } = read.ports.discussion;
    const reasons: Array<SurfaceDescription["reason"]> = [];
    // Read, or answered with a no: either way its owner has spoken.
    const answered = new Set([...objects.readable, ...objects.visible.filter(row => row.item.state !== "stale")].map(row => subjectKey(row.item.subject)));
    // Time running out says nothing about a message that brings nothing along, nor about one whose objects were all answered for by then.
    const unread = (subjects: readonly ActionSubject[]) => !deadline.active && subjects.some(subject => !answered.has(subjectKey(subject)));
    const groups = views.map(({ subjects, expanded }): SurfaceGroup => {
      const rows = objects.forDiscussion(subjects);
      const selected = expanded ? rows : rows.slice(0, position.max);
      const remaining = rows.length - selected.length;
      retainDisplayedOperations(read, selected);
      reasons.push(compositionReason(read, selected.some(row => row.simpler), selected.some(row => row.adjusted)));
      return { kind: "slot", ...groupState(selected, unread(subjects)), items: selected.map(row => row.item),
        ...(remaining ? { overflow: { count: remaining } } : {}) };
    });
    keep(groups, reasons);
  }
  return { groups: [group], simpler: shown.some(row => row.simpler), adjusted: shown.some(row => row.adjusted),
    facts: { ...facts, operations: retainDisplayedOperations(read, shown) } };
}
