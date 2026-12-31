import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSurfaceContext, HostSurfaceDriver, HostSurfaceExpectedTarget } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import type { BrowserPage } from "./browser-page.js";
import { browserErrors } from "./errors.js";
import { observeBrowserSurface } from "./surface-observation.js";
import { BrowserSurfaceRound, PERSON_OBSERVATION_PREFIX } from "./surface-round.js";

const PERSON_PAGE_NOTE = "This is the page the person has open themselves. You can only look at it. To act there, open its address in your own page.\n\n";

/**
 * The person's own page, for rounds to look at and nothing more (Decision 138). It is not held, not marked as in use and not waited for, so
 * several rounds may look while the person goes on with it, and nothing about it is another than if nobody had. The person's switch for AI
 * and the sites they blocked count here as on a conversation's page.
 */
export function createPersonPageLook(page: BrowserPage, blocked: (origin: string) => boolean = () => false, enabled: () => boolean = () => true): HostSurfaceDriver {
  const rounds = new Map<HostSurfaceContext, BrowserSurfaceRound>(), released = new WeakSet<HostSurfaceContext>();
  const roundFor = async (context: HostSurfaceContext, expected?: HostSurfaceExpectedTarget) => {
    requireSynchronous(expected?.assertCurrent()); requireSynchronous(context.assertCurrent());
    if (released.has(context)) throw browserErrors.load_failed("Browser round released", { key: "workbench.prologue.error.surface-released" });
    let round = rounds.get(context);
    if (!round) rounds.set(context, round = new BrowserSurfaceRound(page, context, enabled, blocked, { looksOnly: true }));
    await round.ready(); requireSynchronous(expected?.assertCurrent());
    await page.reopen(url => { requireSynchronous(expected?.assertCurrent()); round.assertDestination(url); });
    return round;
  };
  const release = async (context: HostSurfaceContext) => {
    const round = rounds.get(context);
    released.add(context); rounds.delete(context);
    await round?.release();
  };
  return {
    kind: "browser", project_id: page.projectId, looks_only: true,
    async identity(context) { const round = await roundFor(context), session = await round.session(); session.assertCurrent(); return round.identity(session.targetId); },
    async scope(context) {
      const round = await roundFor(context); round.assertCurrent();
      if (!page.sourceKnown) throw browserErrors.load_failed("Page origin not confirmed", { key: "workbench.browser.error.site-unconfirmed" });
      return page.snapshot().origin || "about:blank";
    },
    async observe(kind, context, expected) {
      const round = await roundFor(context, expected); round.looking();
      const bytes = await observeBrowserSurface(round, kind, expected); requireSynchronous(expected.assertCurrent()); round.assertCurrent();
      return kind === "screenshot" ? bytes : Buffer.concat([Buffer.from(PERSON_PAGE_NOTE), bytes]);
    },
    holdsObservationText: id => id.startsWith(PERSON_OBSERVATION_PREFIX),
    async readObservationText(id, offset, length, context) { const round = await roundFor(context); return round.readObservationText(id, offset, length); },
    perform: () => Promise.reject(Object.assign(browserErrors.busy("The person's own page is only looked at", { key: "workbench.browser.error.person-page" }), { refusal: "outside-target" as const })),
    release,
    async close() { await Promise.all([...rounds.keys()].map(release)); },
    masked: bytes => [...rounds.values()].some(round => round.masked(bytes)),
  };
}
