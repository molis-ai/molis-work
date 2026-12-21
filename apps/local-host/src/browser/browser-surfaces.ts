import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { capability, subjectKeyOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homePermissionServiceFor } from "../permission-host.js";
import { browserErrors } from "@molis-ai/molis-work-service-browser";

/**
 * What the Agent Host may attach from the side panel's browser (specs/archive/side-panel P5): one driver per project page,
 * found by the board a round works on, and the person's standing decisions about sites. Registered by the web server
 * that owns the browser; a process without one (MCP, CLI) offers no browser to any round.
 */
interface SurfaceSiteDecision { readonly scope: string; readonly decision: "allow" | "block"; readonly at: string }

interface BrowserSurfaceProvider {
  driverFor(projectId: string): Promise<HostSurfaceDriver | null>;
  siteDecisions(): readonly SurfaceSiteDecision[];
}

const providers = new WeakMap<object, BrowserSurfaceProvider>();

export function registerBrowserSurfaces(owner: object, provider: BrowserSurfaceProvider): () => void {
  providers.set(owner, provider);
  return () => { if (providers.get(owner) === provider) providers.delete(owner); };
}

export function browserSurfacesFor(owner: object): BrowserSurfaceProvider | undefined {
  return providers.get(owner);
}

const PERSON_CALLER: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };
const HOME_SCOPE = { kind: "home" } as const;
const BROWSER_SUBJECT_PREFIX = "browser:";
const ASSISTANT_SUBJECT = subjectKeyOf({ kind: "assistant" });
const ORIGIN_PATTERN = /^https?:\/\/[^/?#\s]+$/u;

/**
 * Sites the person allowed without asking or blocked outright, and the Assistant-browser switch.
 * Stored solely in UnifiedPermissionService (`permission_grants`, Decision 70 / D-26 · zero legacy migration):
 * any leftover `browser/sites.json` on disk is ignored so revoked grants cannot resurrect across restarts (`C-09`).
 */
export class BrowserSiteDecisions {
  private readonly homeDirectory: string;

  constructor(homeDirectory: string) {
    this.homeDirectory = homeDirectory;
  }

  private service() {
    return homePermissionServiceFor(this.homeDirectory);
  }

  get assistantEnabled(): boolean {
    const denies = this.service().listGrantsSync({
      scopeKey: "home",
      subjectKey: ASSISTANT_SUBJECT,
      capabilityPrefix: capability.operateBrowser,
      effect: "deny",
    });
    return !denies.some(row => row.capability === capability.operateBrowser);
  }

  setAssistantEnabled(enabled: boolean): void {
    this.service().patchToggleSync(PERSON_CALLER, {
      scope: HOME_SCOPE,
      subjectKey: ASSISTANT_SUBJECT,
      capability: capability.operateBrowser,
      enabled,
    });
  }

  list(): readonly SurfaceSiteDecision[] {
    return this.service()
      .listGrantsSync({ scopeKey: "home", capabilityPrefix: capability.operateSurface })
      .filter(row => row.subjectKey.startsWith(BROWSER_SUBJECT_PREFIX) && row.capability === capability.operateSurface)
      .map(row => ({
        scope: row.subjectKey.slice(BROWSER_SUBJECT_PREFIX.length),
        decision: row.effect === "allow" ? ("allow" as const) : ("block" as const),
        at: row.createdAt,
      }));
  }

  blocked(scope: string): boolean {
    return this.service().listGrantsSync({
      scopeKey: "home",
      subjectKey: subjectKeyOf({ kind: "browser", origin: scope }),
      capabilityPrefix: capability.operateSurface,
      effect: "deny",
    }).some(row => row.capability === capability.operateSurface);
  }

  set(scope: string, decision: "allow" | "block" | "forget"): readonly SurfaceSiteDecision[] {
    if (!ORIGIN_PATTERN.test(scope)) throw browserErrors.invalid("Expected an HTTP or HTTPS origin", { key: "workbench.browser.error.site-address" });
    const service = this.service();
    const subjectKey = subjectKeyOf({ kind: "browser", origin: scope });
    if (decision === "forget") {
      const existing = service.listGrantsSync({ scopeKey: "home", subjectKey, capabilityPrefix: capability.operateSurface })
        .filter(row => row.capability === capability.operateSurface);
      if (existing.length) service.applySync(PERSON_CALLER, existing.map(row => ({ kind: "revoke" as const, grantId: row.grantId })));
      return this.list();
    }
    service.applySync(PERSON_CALLER, [{
      kind: "store",
      input: {
        scope: HOME_SCOPE,
        subjectKey,
        capability: capability.operateSurface,
        origin: "explicit_grant",
        source: "ui_toggle",
        subjectLabel: { literal: scope },
      },
      effect: decision === "allow" ? "allow" : "deny",
      liftsDeny: true,
    }]);
    return this.list();
  }
}
