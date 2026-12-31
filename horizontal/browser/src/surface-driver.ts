import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSurfaceContext, HostSurfaceDriver, HostSurfaceExpectedTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import type { BrowserPage } from "./browser-page.js";
import { browserErrors } from "./errors.js";
import { framesOtherSites } from "./surface-cover.js";
import { BrowserSurfaceRound, OBSERVATION_ID_PREFIX, PERSON_OBSERVATION_PREFIX, type SurfaceReading } from "./surface-round.js";
import { observeBrowserSurface, withSurfaceField } from "./surface-observation.js";
import { performBrowserSurface } from "./surface-input.js";

/** How long the person has to have left the page alone before a round comes to it. */
const PERSON_PAUSE_MS = 10_000;

/**
 * A side-panel page admits one exact round: the first that looks, once nothing stands in its way, until that round ends or, no
 * longer allowed here, another asks. An old cleanup never looks up a replacement by session id.
 */
export function createBrowserSurfaceDriver(page: BrowserPage, blocked: (origin: string) => boolean = () => false, enabled: () => boolean = () => true, reading: SurfaceReading = {}): HostSurfaceDriver {
  let active: BrowserSurfaceRound | undefined, closed = false;
  const holds = new WeakMap<BrowserSurfaceRound, () => void>();
  const released = new WeakSet<HostSurfaceContext>();
  const releasing = new Set<Promise<void>>();
  const retiring = new Set<BrowserSurfaceRound>();
  const forExpected = (context: HostSurfaceContext, expected: HostSurfaceExpectedTarget) => {
    requireSynchronous(expected.assertCurrent());
    return roundFor(context, expected);
  };
  const roundFor = async (context: HostSurfaceContext, expected?: HostSurfaceExpectedTarget) => {
    requireSynchronous(expected?.assertCurrent()); requireSynchronous(context.assertCurrent());
    await Promise.all([...retiring].map(round => round.drainInputs()));
    requireSynchronous(expected?.assertCurrent()); requireSynchronous(context.assertCurrent());
    const assertFree = () => {
      if (closed || released.has(context)) throw browserErrors.load_failed("Browser round released", { key: "workbench.prologue.error.surface-released" });
      if (active && active.context !== context && !active.context.withdrawn?.()) throw Object.assign(browserErrors.busy("Another round holds the browser", { key: "workbench.prologue.error.surface-busy" }), { refusal: "person-present" as const });
    };
    assertFree();
    const asking = active?.context === context ? active : new BrowserSurfaceRound(page, context, enabled, blocked, reading);
    await asking.ready(); requireSynchronous(expected?.assertCurrent()); asking.assertCurrent(); assertFree();
    if (active?.context === context) return active;
    const last = active;
    active = asking; holds.set(asking, page.hold());
    if (last) {
      // Not marked released: allowed again, the last holder looks anew and takes its turn. What it had under way ends first.
      void letGo(last).catch(() => undefined); await last.drainInputs();
      requireSynchronous(expected?.assertCurrent()); asking.assertCurrent();
    }
    await page.reopen(url => { requireSynchronous(expected?.assertCurrent()); asking.assertDestination(url); });
    return asking;
  };
  const release = (context: HostSurfaceContext): Promise<void> => {
    released.add(context);
    const round = active;
    if (!round || round.context !== context) return Promise.resolve();
    active = undefined;
    return letGo(round);
  };
  const letGo = (round: BrowserSurfaceRound): Promise<void> => {
    retiring.add(round);
    // release invalidates its state synchronously before the first cleanup wait.
    const cleanup = round.release(); releasing.add(cleanup);
    return cleanup.finally(() => { releasing.delete(cleanup); retiring.delete(round); holds.get(round)?.(); });
  };
  return {
    kind: "browser", project_id: page.projectId,
    async identity(context) {
      const round = await roundFor(context), session = await round.session(); session.assertCurrent();
      return round.identity(session.targetId);
    },
    async scope(context) {
      const round = await roundFor(context); round.assertCurrent();
      if (!page.sourceKnown) throw browserErrors.load_failed("Page origin not confirmed", { key: "workbench.browser.error.site-unconfirmed" });
      return page.snapshot().origin || "about:blank";
    },
    async observe(kind, context, expected) {
      const round = await forExpected(context, expected); round.looking(); const bytes = await observeBrowserSurface(round, kind, expected); requireSynchronous(expected.assertCurrent()); round.assertCurrent(); return bytes;
    },
    holdsObservationText: id => id.startsWith(OBSERVATION_ID_PREFIX) && !id.startsWith(PERSON_OBSERVATION_PREFIX),
    async readObservationText(id, offset, length, context) {
      const round = active;
      if (round?.context !== context) throw browserErrors.load_failed("Browser observation belongs to another round", { key: "workbench.computer.error.observation-expired" });
      await round.ready();
      return round.readObservationText(id, offset, length);
    },
    async perform(action, context, expected) { const round = await forExpected(context, expected); await round.input(() => performBrowserSurface(round, action, expected)); },
    async describeNode(node, context, expected) {
      const round = await forExpected(context, expected), session = await round.session(expected), target = await round.nodes.resolve(node, session.assertCurrent);
      try { target.assertCurrent(); return target.label; }
      finally { await target.release(); session.assertCurrent(); }
    },
    async focusedField(context, expected) {
      const round = await forExpected(context, expected), session = await round.session(expected);
      const field = await withSurfaceField(session, field => field); session.assertCurrent(); return field;
    },
    waitsFor(context) {
      // Turned off, the look says so itself: there is nothing to wait for.
      if (!enabled()) return null;
      if (page.controlMode === "taken-over") return "person";
      if (active && active.context !== context && !active.context.withdrawn?.()) return "turn";
      // Under way, it is the round's until the person acts on it, which takes it over.
      return page.controlMode === "person" && Date.now() - page.personAt < PERSON_PAUSE_MS ? "pause" : null;
    },
    turned(context, elsewhere) { if (active?.context === context) active.turned(elsewhere); },
    step(context, now) { if (active?.context === context && now === "thinking") active.rested(); },
    onWaitChanged(listener, context) {
      const over = page.waitedFor(context.plugin_id), off = page.watch({ state: listener, frame: () => undefined });
      return () => { off(); over(); };
    },
    release,
    async close() { closed = true; if (active) await release(active.context); await Promise.all(releasing); },
    masked: bytes => active?.masked(bytes) ?? false,
    shotOf: bytes => active?.shotOf(bytes),
    async framesOtherSites(context) { const round = await roundFor(context); return framesOtherSites(await round.session()); },
  };
}
