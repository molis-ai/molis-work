import { computerErrors } from "./computer-errors.js";
import fs from "node:fs";
import { capability, subjectKeyOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homePermissionServiceFor } from "../permission-host.js";
import { tierOf } from "./app-tiers.js";

/**
 * The person's settings for the Assistant's use of this Mac (specs/computer-use + Decision 70),
 * stored solely in UnifiedPermissionService (`permission_grants`) per Home (zero legacy migration:
 * leftover `computer/settings.json` files are ignored so revoked grants cannot resurrect across restarts, C-09):
 *
 * - `enabled`: the master switch (`operate:computer`), **off by default** — requires an explicit allow in UPS.
 * - `forbidden`: apps the person added to the C-07 forbidden tier (`desktop_app:<bundleId>` + `operate:surface` deny).
 *   Built-in C-07 forbidden apps are enforced by `app-tiers.ts` and can never be taken away or allowed.
 * - `allowedAppIds`: ordinary apps permanently allowed by the person (`desktop_app:<bundleId>` + `operate:surface` allow).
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
