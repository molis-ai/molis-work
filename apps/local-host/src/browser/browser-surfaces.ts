import fs from "node:fs";
import path from "node:path";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { capability, subjectKeyOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homePermissionServiceFor } from "../permission-host.js";
import { hostLog } from "../host-log.js";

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

/** Tolerant legacy reader for pre-UPS `browser/sites.json` (Decision 70 / D-26: never fail-closed on unknown version or corrupt JSON). */
function readLegacyBrowserSites(file: string): { sites: SurfaceSiteDecision[]; assistant: boolean } | null {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { sites?: unknown; assistant?: unknown } | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const sites = Array.isArray(parsed.sites)
      ? parsed.sites.filter((row): row is SurfaceSiteDecision => !!row && typeof row === "object"
        && typeof (row as SurfaceSiteDecision).scope === "string"
        && ORIGIN_PATTERN.test((row as SurfaceSiteDecision).scope)
        && ((row as SurfaceSiteDecision).decision === "allow" || (row as SurfaceSiteDecision).decision === "block"))
      : [];
    return { sites, assistant: parsed.assistant !== false };
  } catch (error) {
    hostLog.warn("host", "browser_sites_legacy_unreadable", error);
    return null;
  }
}

/**
 * Sites the person allowed without asking or blocked outright, and the Assistant-browser switch.
 * Stored solely in UnifiedPermissionService (`permission_grants`, Decision 70 / D-26): never fails closed on legacy format versions.
 */
export class BrowserSiteDecisions {
  private readonly homeDirectory: string;
  private imported = false;

  constructor(homeDirectory: string) {
    this.homeDirectory = homeDirectory;
    this.importLegacyOnce();
  }

  private service() {
    return homePermissionServiceFor(this.homeDirectory);
  }

  private importLegacyOnce(): void {
    if (this.imported) return;
    this.imported = true;
    const legacyFile = path.join(this.homeDirectory, "browser", "sites.json");
    if (!fs.existsSync(legacyFile)) return;
    const service = this.service();
    const existingSites = service.listGrantsSync({ scopeKey: "home", capabilityPrefix: capability.operateSurface })
      .some(row => row.subjectKey.startsWith(BROWSER_SUBJECT_PREFIX) && row.capability === capability.operateSurface);
    const existingSwitch = service.listGrantsSync({ scopeKey: "home", subjectKey: ASSISTANT_SUBJECT, capabilityPrefix: capability.operateBrowser })
      .some(row => row.capability === capability.operateBrowser);
    if (existingSites || existingSwitch) return;
    const legacy = readLegacyBrowserSites(legacyFile);
    if (!legacy) return;
    const ops: Array<Parameters<typeof service.applySync>[1][number]> = [];
    if (!legacy.assistant) {
      ops.push({ kind: "toggle", input: { scope: HOME_SCOPE, subjectKey: ASSISTANT_SUBJECT, capability: capability.operateBrowser, enabled: false } });
    }
    for (const row of legacy.sites) {
      ops.push({
        kind: "store",
        input: {
          scope: HOME_SCOPE,
          subjectKey: subjectKeyOf({ kind: "browser", origin: row.scope }),
          capability: capability.operateSurface,
          origin: "explicit_grant",
          source: "ui_toggle",
          subjectLabel: { literal: row.scope },
        },
        effect: row.decision === "allow" ? "allow" : "deny",
        liftsDeny: true,
      });
    }
    if (ops.length) service.applySync(PERSON_CALLER, ops);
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
    if (!ORIGIN_PATTERN.test(scope)) throw new Error("网站必须写成 https://example.com 这样的来源，不带路径");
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
