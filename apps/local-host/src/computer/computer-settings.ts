import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { capability, subjectKeyOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homePermissionServiceFor } from "../permission-host.js";
import { dateTimeLocale } from "../web-locale.js";
import { computerErrors, tierOf, type AppIdentity, type AppTier } from "./computer-policy.js";

/**
 * The person's settings for the Assistant's use of this Mac (specs/computer-use + Decision 70),
 * stored solely in UnifiedPermissionService (`permission_grants`) per Home (zero legacy migration:
 * leftover `computer/settings.json` files are ignored so revoked grants cannot resurrect across restarts, C-09).
 */
interface ComputerForbiddenApp { readonly bundle_id: string; readonly name: string; readonly at: string }

const PERSON_CALLER: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };
const HOME_SCOPE = { kind: "home" } as const;
const ASSISTANT_SUBJECT = subjectKeyOf({ kind: "assistant" });
const DESKTOP_SUBJECT_PREFIX = "desktop_app:";
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/u;

export class ComputerSettings {
  private readonly homeDirectory: string;

  constructor(homeDirectory: string) {
    this.homeDirectory = fs.existsSync(homeDirectory) ? fs.realpathSync(homeDirectory) : homeDirectory;
  }

  private service() {
    return homePermissionServiceFor(this.homeDirectory);
  }

  get enabled(): boolean {
    const rows = this.service().listGrantsSync({
      scopeKey: "home",
      subjectKey: ASSISTANT_SUBJECT,
      capabilityPrefix: capability.operateComputer,
    }).filter(row => row.capability === capability.operateComputer);
    return rows.some(row => row.effect === "allow") && !rows.some(row => row.effect === "deny");
  }

  forbidden(): readonly ComputerForbiddenApp[] {
    return this.service()
      .listGrantsSync({ scopeKey: "home", capabilityPrefix: capability.operateSurface, effect: "deny" })
      .filter(row => row.subjectKey.startsWith(DESKTOP_SUBJECT_PREFIX) && row.capability === capability.operateSurface)
      .map(row => {
        const bundle_id = row.subjectKey.slice(DESKTOP_SUBJECT_PREFIX.length);
        const name = typeof row.coverage?.name === "string"
          ? row.coverage.name
          : row.subjectLabel && "literal" in row.subjectLabel && typeof row.subjectLabel.literal === "string"
            ? row.subjectLabel.literal
            : bundle_id;
        return { bundle_id, name, at: row.createdAt };
      });
  }

  forbiddenIds(): readonly string[] {
    return this.forbidden().map(app => app.bundle_id);
  }

  /** Ordinary desktop apps permanently allowed by the person in UPS (C-07 built-in & user forbidden apps are never returned). */
  allowedAppIds(): readonly string[] {
    const userForbidden = this.forbiddenIds();
    return this.service()
      .listGrantsSync({ scopeKey: "home", capabilityPrefix: capability.operateSurface, effect: "allow" })
      .filter(row => row.subjectKey.startsWith(DESKTOP_SUBJECT_PREFIX) && row.capability === capability.operateSurface)
      .map(row => row.subjectKey.slice(DESKTOP_SUBJECT_PREFIX.length))
      .filter(bundleId => tierOf({ bundle_id: bundleId, name: bundleId }, userForbidden).tier !== "forbidden");
  }

  setEnabled(enabled: boolean): void {
    this.service().patchToggleSync(PERSON_CALLER, {
      scope: HOME_SCOPE,
      subjectKey: ASSISTANT_SUBJECT,
      capability: capability.operateComputer,
      enabled,
    });
  }

  forbid(app: { readonly bundle_id: string; readonly name: string }): readonly ComputerForbiddenApp[] {
    if (!BUNDLE_ID_PATTERN.test(app.bundle_id)) throw computerErrors.invalid("Invalid app bundle id", { key: "common.error.invalid" });
    const name = app.name.slice(0, 120);
    // C-07/C-09: storing explicit deny atomically removes any lasting allow for this desktop app and fires onRevoked.
    this.service().applySync(PERSON_CALLER, [{
      kind: "store",
      input: {
        scope: HOME_SCOPE,
        subjectKey: subjectKeyOf({ kind: "desktop_app", bundleId: app.bundle_id }),
        capability: capability.operateSurface,
        origin: "explicit_grant",
        source: "ui_toggle",
        subjectLabel: { literal: name },
        coverage: { name },
      },
      effect: "deny",
    }]);
    return this.forbidden();
  }

  /** Takes back an app the person added; built-in C-07 forbidden apps are never in UPS, so they stay forbidden. */
  allow(bundleId: string): readonly ComputerForbiddenApp[] {
    const service = this.service();
    const denies = service.listGrantsSync({
      scopeKey: "home",
      subjectKey: subjectKeyOf({ kind: "desktop_app", bundleId }),
      capabilityPrefix: capability.operateSurface,
      effect: "deny",
    }).filter(row => row.capability === capability.operateSurface);
    if (denies.length) service.applySync(PERSON_CALLER, denies.map(row => ({ kind: "revoke" as const, grantId: row.grantId })));
    return this.forbidden();
  }
}

// ── Verifiable local application discovery (PF-A15) ──────────────────────────

const execFileAsync = promisify(execFile);

/** One verifiable local application discovered for the Computer Use forbidden-app picker (PF-A15). */
export interface DiscoveredComputerApp {
  readonly bundle_id: string;
  readonly name: string;
  readonly tier: AppTier;
  readonly reason: string;
  readonly built_in: boolean;
  readonly user_forbidden: boolean;
}

const DEFAULT_APP_DIRS = () => [
  "/Applications",
  "/System/Applications",
  "/System/Applications/Utilities",
  path.join(os.homedir(), "Applications"),
];

const CACHE_TTL_MS = 30_000;
const SCAN_CONCURRENCY = 8;
let cachedApps: { readonly at: number; readonly apps: readonly AppIdentity[] } | null = null;

function xmlPlistString(xml: string, key: string): string | null {
  const pattern = new RegExp(`<key>${key}</key>\\s*<string>([^<]{1,240})</string>`, "u");
  const match = pattern.exec(xml);
  if (!match?.[1]) return null;
  return match[1].replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").trim() || null;
}

async function readAppBundle(appPath: string): Promise<AppIdentity | null> {
  const plistPath = path.join(appPath, "Contents", "Info.plist");
  if (!fs.existsSync(plistPath)) return null;
  const fallbackName = path.basename(appPath, ".app");
  try {
    const head = fs.readFileSync(plistPath);
    if (head.subarray(0, 6).toString("ascii") !== "bplist") {
      const xml = head.toString("utf8");
      const bundleId = xmlPlistString(xml, "CFBundleIdentifier");
      if (bundleId) {
        const name = xmlPlistString(xml, "CFBundleDisplayName") ?? xmlPlistString(xml, "CFBundleName") ?? fallbackName;
        return { bundle_id: bundleId, name };
      }
    }
    if (process.platform !== "darwin") return null;
    const { stdout } = await execFileAsync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistPath], { timeout: 1500, maxBuffer: 512_000, env: hostChildEnvironment(process.env), shell: false });
    const parsed = JSON.parse(stdout) as { CFBundleIdentifier?: unknown; CFBundleDisplayName?: unknown; CFBundleName?: unknown };
    const bundleId = typeof parsed.CFBundleIdentifier === "string" ? parsed.CFBundleIdentifier.trim() : "";
    if (!bundleId) return null;
    const name = (typeof parsed.CFBundleDisplayName === "string" && parsed.CFBundleDisplayName.trim())
      || (typeof parsed.CFBundleName === "string" && parsed.CFBundleName.trim())
      || fallbackName;
    return { bundle_id: bundleId, name };
  } catch {
    return null;
  }
}

async function readAppBatch(paths: readonly string[]): Promise<Array<AppIdentity | null>> {
  const results = new Array<AppIdentity | null>(paths.length).fill(null);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(SCAN_CONCURRENCY, paths.length) }, async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      results[index] = await readAppBundle(paths[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

async function scanDirectories(directories: readonly string[], maxApps: number): Promise<AppIdentity[]> {
  const seen = new Map<string, AppIdentity>();
  for (const dir of directories) {
    if (seen.size >= maxApps) break;
    if (!fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    const candidates = entries
      .filter(entry => entry.name.endsWith(".app") && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(entry => path.join(dir, entry.name));
    const results = await readAppBatch(candidates);
    for (const app of results) {
      if (!app || seen.has(app.bundle_id)) continue;
      seen.set(app.bundle_id, app);
      if (seen.size >= maxApps) return [...seen.values()];
    }
  }
  return [...seen.values()];
}

/**
 * Lists verifiable local apps with their authoritative C-07 classification (PF-A15).
 * Read-only `.app/Contents/Info.plist` inspection; requires zero macOS accessibility/screen permissions.
 */
export async function listVerifiableComputerApps(
  userForbidden: ReadonlyArray<{ readonly bundle_id: string; readonly name: string }>,
  options: { readonly directories?: readonly string[]; readonly maxApps?: number; readonly useCache?: boolean } = {},
): Promise<DiscoveredComputerApp[]> {
  const useCache = options.useCache !== false && !options.directories && options.maxApps === undefined;
  let discovered: readonly AppIdentity[];
  if (useCache && cachedApps && Date.now() - cachedApps.at < CACHE_TTL_MS) {
    discovered = cachedApps.apps;
  } else {
    discovered = await scanDirectories(options.directories ?? DEFAULT_APP_DIRS(), options.maxApps ?? Infinity);
    if (useCache) cachedApps = { at: Date.now(), apps: discovered };
  }
  const byId = new Map<string, AppIdentity>();
  for (const app of discovered) byId.set(app.bundle_id, app);
  for (const entry of userForbidden) {
    if (!byId.has(entry.bundle_id)) byId.set(entry.bundle_id, { bundle_id: entry.bundle_id, name: entry.name });
  }
  const forbiddenIds = userForbidden.map(item => item.bundle_id);
  const userSet = new Set(forbiddenIds);
  return [...byId.values()]
    .map((app): DiscoveredComputerApp => {
      const verdict = tierOf(app, forbiddenIds);
      return {
        bundle_id: app.bundle_id,
        name: app.name,
        tier: verdict.tier,
        reason: verdict.reason,
        built_in: verdict.built_in,
        user_forbidden: userSet.has(app.bundle_id),
      };
    })
    // In the order the person's interface language sorts names (CQ §8 R6).
    .sort((a, b) => a.name.localeCompare(b.name, dateTimeLocale(), { sensitivity: "base" }));
}
