import { createPrologueError, type ExactRef, type Runtime } from "@prologue/sdk";
import type { AgentRunPicture, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { readResourceBytes, type RoundState } from "./prologue-node-kit.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";
import type { PrologueSurfaces, SurfaceLook } from "./prologue-surfaces.js";

/** A picture a round took, as its attempt keeps it: what the run's view says of it, and where the bytes are. */
export interface KeptPicture extends AgentRunPicture { readonly ref: ExactRef<"resource"> }

/** What a view says: never where the bytes are. */
const shown = ({ ref: _ref, ...picture }: KeptPicture): AgentRunPicture => picture;
export const attemptPictures = (kept: readonly KeptPicture[]): AgentRunPicture[] => kept.map(shown);

interface Deps { readonly runtime: Pick<Runtime, "resources">; readonly state: Pick<RoundState, "pictureListeners">; readonly index: Pick<SessionIndexStore, "read" | "update"> }

/**
 * Before each look: it waits here while the page or the computer is the person's or another round's, for as long as that lasts, and the round's
 * surfaces are told which step looks next. The runtime makes a round's looks one after another, never two at once.
 */
export function registerLooks(runtime: Pick<Runtime, "hooks">, surfaces: () => Pick<PrologueSurfaces, "looking" | "beforeLook" | "beforeAct" | "stepping" | "targetOf"> | undefined): void {
  runtime.hooks.register({ id: "molis-surface-step", event: "tool-before", blocking: true, handler: ({ origin, toolName, input }) => {
    const host = surfaces();
    if (host && origin?.session) host.stepping(origin.session, toolName === "surface-observe" || toolName === "surface-act" ? host.targetOf(input) : undefined);
    return Promise.resolve({ kind: "allow" as const });
  } });
  // Refused here, so that nobody is asked to allow what is never done.
  runtime.hooks.register({ id: "molis-surface-act", event: "tool-before", blocking: true, toolFilter: ["surface-act"], handler: ({ origin, input }) => {
    const host = surfaces(), why = host && origin?.session ? host.beforeAct(origin.session, host.targetOf(input)) : null;
    return Promise.resolve(why ? { kind: "deny" as const, why } : { kind: "allow" as const });
  } });
  runtime.hooks.register({ id: "molis-surface-look", event: "tool-before", blocking: true, toolFilter: ["surface-observe"], timeoutMs: Infinity, handler: async ({ origin, input, signal }) => {
    if (!origin?.session) return { kind: "allow" };
    const target = (input as { target?: unknown } | null)?.target;
    const why = typeof target === "string" ? await surfaces()?.beforeLook(origin.session, target, signal) : null;
    if (why) return { kind: "deny", why };
    if (origin.run && origin.toolCall) surfaces()?.looking(origin.session, { run_id: origin.run, call_id: origin.toolCall });
    return { kind: "allow" };
  } });
}

/**
 * A screenshot of a page belongs to the person: it is kept with the conversation, encrypted like the rest of what it stored, for as long as
 * the conversation is, and only they read it back. The model that looked gets it with that step only when its settings say that it reads
 * pictures (`showsModel`). One that could not be kept is a look that failed: what the model is told of it (`SURFACE_GUIDANCE`) holds only
 * while they can see it.
 */
export async function keepPicture({ runtime, state, index }: Deps, session: string, { bytes, look, site, view }: { readonly bytes: Uint8Array; readonly look: SurfaceLook | undefined; readonly site?: string; readonly view?: AgentRunPicture["view"] }, assertCurrent: () => void): Promise<void> {
  const refused = () => createPrologueError("UI_OBSERVATION_DENIED", "The screenshot could not be kept for the person, so nothing was captured.");
  if (!look) throw refused();
  const stage = runtime.resources.stage({ mediaKind: "binary", byteLength: bytes.byteLength, label: "browser screenshot" });
  let ref: ExactRef<"resource"> | undefined;
  try {
    stage.write(bytes);
    ref = (await stage.publishDurable()).ref;
    const kept: KeptPicture = { picture_id: ref.id, call_id: look.call_id, media_type: "image/png", ...(site ? { site } : {}), ...(view ? { view } : {}), at: new Date().toISOString(), ref };
    assertCurrent();
    await index.update(session, saved => {
      assertCurrent();
      const attempt = saved.attempts.find(item => item.run_id === look.run_id);
      if (!attempt) throw refused();
      (attempt.pictures ??= []).push(kept);
    });
    for (const listen of state.pictureListeners) listen(look.run_id, shown(kept));
  } catch (error) {
    if (ref) await runtime.resources.revoke(ref).catch(() => undefined);
    else stage.discard();
    throw error;
  }
}

/** One of a round's own pictures, whole. Whoever calls has made sure that it is for the person. */
export async function readPicture({ runtime, index }: Pick<Deps, "runtime" | "index">, run: AgentRunRef, picture_id: string): Promise<{ media_type: string; bytes: Uint8Array }> {
  const kept = (await index.read(run.session_id))?.attempts.find(attempt => attempt.run_id === run.run_id)?.pictures?.find(one => one.picture_id === picture_id);
  const held = kept && runtime.resources.inspect(kept.ref);
  if (!kept || !held) throw agentErrors.picture_unknown("The picture is not kept with this round", { key: "common.error.not-found" });
  return { media_type: kept.media_type, bytes: await readResourceBytes(runtime, held) };
}

/** A conversation is deleted, and with it what is kept of its rounds that no round of it mounts: the pages they took for the person, and the whole texts they were only pointed to. Safe to run again. */
export async function forgetKept(runtime: Pick<Runtime, "resources">, conversation: Pick<SessionIndex, "attempts">): Promise<void> {
  for (const { ref } of conversation.attempts.flatMap(({ pictures = [], told = [] }) => [...pictures, ...told.flatMap(({ whole }) => whole ?? [])])) if (runtime.resources.inspect(ref)) await runtime.resources.revoke(ref);
}
