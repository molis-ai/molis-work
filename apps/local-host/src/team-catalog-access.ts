import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_POLICY_DENIED, type TeamCatalogAbilities, type TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { readStorageSpace } from "@molis-ai/molis-work-storage";

interface TeamCatalogAuthority {
  assertCurrent(): void;
  readStatus(): Promise<TeamSpaceStatus>;
}

const authorities = new Map<string, TeamCatalogAuthority>();

/** Only the resident Home's selected account can bind a team replica to live Auth policy. */
export function bindTeamCatalogAuthority(home: string, authority: TeamCatalogAuthority): () => void {
  authorities.set(home, authority);
  return () => { if (authorities.get(home) === authority) authorities.delete(home); };
}

function denied(): ActionError {
  return new ActionError(TEAM_POLICY_DENIED, "Your team permissions don’t allow this action.", {
    text_key: "common.error.team-policy-denied",
  });
}

type TeamCatalogAbility = keyof TeamCatalogAbilities;

export interface CatalogAccess {
  allows(ability: TeamCatalogAbility, options?: { plugins?: boolean }): boolean;
  require(ability: TeamCatalogAbility, options?: { plugins?: boolean }): void;
  requireWritable(): void;
}

/** Read policy through the exact signed-in Home lease. Bind each decision to that lease until commit. */
export async function readCatalogAccess(home: string): Promise<CatalogAccess> {
  const space = readStorageSpace(home);
  if (space?.kind !== "team") return { allows: () => true, require: () => undefined, requireWritable: () => undefined };
  const authority = authorities.get(home);
  const current = () => {
    if (!authority || authorities.get(home) !== authority) throw denied();
    authority.assertCurrent();
    return authority;
  };
  let status: TeamSpaceStatus | undefined;
  try {
    status = await current().readStatus();
    current();
  } catch {
    status = undefined;
  }

  const allows: CatalogAccess["allows"] = (ability, options) =>
    status !== undefined && status.teamId === space.teamId && status.abilities[ability]
      && (ability === "purgeProject" || !status.readOnly)
      && (!options?.plugins || status.abilities.manageProjectPlugins);

  return {
    allows,
    require(ability, options) {
      if (!allows(ability, options)) throw denied();
      try { current(); } catch { throw denied(); }
    },
    requireWritable() {
      if (!status || status.teamId !== space.teamId) throw denied();
      try { current(); } catch { throw denied(); }
      if (status.readOnly) throw new ActionError("host.team_sync_read_only", "This team space is read-only.", {
        kind: "conflict", text_key: "common.error.sync-read-only",
      });
    },
  };
}

/** Keep the initiating lease and check fresh policy on every attempt to acquire the catalog transaction. */
export async function authorizeProjectCreation(home: string, beforeEffect: () => void = () => {}) {
  beforeEffect();
  if (readStorageSpace(home)?.kind !== "team") return {check: beforeEffect};
  const original = await readCatalogAccess(home);
  let current = original;
  const check = () => {
    beforeEffect();
    original.requireWritable();
    original.require("createProject");
    if (current !== original) {
      current.requireWritable();
      current.require("createProject");
    }
  };
  check();
  return {check, async beforeAcquire() {
    check();
    current = await readCatalogAccess(home);
    check();
  }};
}
