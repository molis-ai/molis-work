import { randomUUID } from "node:crypto";
import type { SQLInputValue, SQLOutputValue } from "node:sqlite";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Blueprint, BlueprintPart, BlueprintSource } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { pageSize, type Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { EffectiveSetting, SettingEntryDeclaration, SettingsWriteInput } from "@molis-ai/molis-work-contracts/platform/settings";
import { blueprintsErrors, type BlueprintSetup, type BlueprintSetupSaveInput, type BlueprintSetupSaveResult, type BlueprintAdoptionPreviewResult, type BlueprintApplyStep, type BlueprintDraftResult,
  type BlueprintDraftSaveInput, type BlueprintDraftSnapshot, type BlueprintDraftUndo, type BlueprintLibraryInput, type BlueprintLibraryPageInput, type BlueprintLibraryResult, type BlueprintOwnerReceipt, type UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import { canonicalJsonText, inspectBlueprint, readFields } from "@molis-ai/molis-work-plugin-sdk";
import { textRefProblems } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openHomeBlockDatabase, readKeysetPage, homeTransaction, type HomeTables, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { personalConfigJournal, personalConfigReplica, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import type { StepPlan } from "./owners.js";

/** What a preview is made from: a draft at one revision, what the person saved, or a package's scene in the reader's language. */
export interface SceneSnapshot { source: BlueprintSource; blueprint: Blueprint; locale: string }
/** The same starting words go to the setup page and to the Assistant's list of scenes. */
export const firstTaskOf = ({ example_task }: Blueprint) => example_task && example_task.prefill !== false ? { first_task: example_task.input } : {};
/** The plugins a scene opens, by `plugin_uuid`. */
export const pluginsOpened = (blueprint: Blueprint) => blueprint.parts.flatMap(({ proposal }) => proposal.kind === "plugin" && !proposal.put_away ? [proposal.plugin_uuid] : []);

const namespace = "personal_blueprints";
const blueprintConfigJournal = personalConfigJournal(namespace, "blueprint_drafts", row => `${row}.draft_id`, row => `${row}.project_id IS NULL`);
/** Saved setups travel with the drafts, as one thing the person turns on or off; the prefix tells whose table a key is of. */
const SETUP_KEY = "setup:";
const setupConfigJournal = personalConfigJournal(namespace, "blueprint_setups", row => `'${SETUP_KEY}' || ${row}.setup_id`, undefined, "personal_blueprint_setups");
const setupIdOf = (key: string) => key.startsWith(SETUP_KEY) ? key.slice(SETUP_KEY.length) : null;
const invalidSynced = () => new ActionError("actions.input_invalid", "Invalid synced personal blueprint", { text_key: "common.error.invalid" });
const refuseSynced = (): never => { throw invalidSynced(); };
const validId = (id: string) => /^[a-zA-Z0-9_.-]{1,200}$/u.test(id);

function portable(value: unknown) {
  const draft = readFields(value, ["locale", "blueprint"], refuseSynced);
  if (typeof draft.locale !== "string" || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u.test(draft.locale)
    || !draft.blueprint || typeof draft.blueprint !== "object" || inspectBlueprint(draft.blueprint as Blueprint, { source: "draft" }).length) throw invalidSynced();
  return { locale: draft.locale, blueprint: draft.blueprint };
}

export function blueprintConfigReplica(db: ReplicaDatabase, actor: string, spaceId: string, authorize: () => void) {
  return personalConfigReplica(db, namespace, { spaceId, authorize }, {
    key(key) { if (!validId(setupIdOf(key) ?? key)) throw invalidSynced(); },
    read(id) {
      const setup = setupIdOf(id);
      if (setup !== null) {
        const row = db.prepare("SELECT locale,blueprint_json FROM blueprint_setups WHERE setup_id=? AND actor_id=?").get(setup, actor);
        return row ? portable({ locale: row.locale, blueprint: JSON.parse(String(row.blueprint_json)) }) : null;
      }
      const row = db.prepare("SELECT locale,blueprint_json FROM blueprint_drafts WHERE draft_id=? AND actor_id=? AND project_id IS NULL").get(id, actor);
      return row ? portable({ locale: row.locale, blueprint: JSON.parse(String(row.blueprint_json)) }) : null;
    },
    readReceived: (_id, data) => portable(data),
    apply(id, data) {
      const setup = setupIdOf(id);
      if (setup !== null) {
        if (data === null) { db.prepare("DELETE FROM blueprint_setups WHERE setup_id=? AND actor_id=?").run(setup, actor); return; }
        const { locale, blueprint } = portable(data);
        if (!putSetup(db, actor, setup, locale, JSON.stringify(blueprint))) throw new ActionError("actions.forbidden", "Setup belongs to a different person", { text_key: "common.error.forbidden" });
        return;
      }
      const existing = db.prepare("SELECT actor_id,project_id,revision FROM blueprint_drafts WHERE draft_id=?").get(id);
      if (existing && (existing.actor_id !== actor || existing.project_id !== null)) throw new ActionError("actions.forbidden", "Blueprint belongs to a different scope", { text_key: "common.error.forbidden" });
      if (data === null) {
        db.prepare("DELETE FROM blueprint_drafts WHERE draft_id=? AND actor_id=? AND project_id IS NULL").run(id, actor);
        return;
      }
      const draft = portable(data);
      const revision = Number(existing?.revision ?? 0) + 1;
      if (!Number.isSafeInteger(revision)) throw invalidSynced();
      db.prepare(`INSERT INTO blueprint_drafts(draft_id,actor_id,project_id,revision,locale,blueprint_json) VALUES(?,?,NULL,?,?,?)
        ON CONFLICT(draft_id) DO UPDATE SET revision=excluded.revision,locale=excluded.locale,blueprint_json=excluded.blueprint_json`)
        .run(id, actor, revision, draft.locale, JSON.stringify(draft.blueprint));
    },
  });
}

/** False when the id is another person's, whose setup then stays as it was. */
function putSetup(db: Pick<ReplicaDatabase, "prepare">, actor: string, id: string, locale: string, body: string): boolean {
  db.prepare(`INSERT INTO blueprint_setups(setup_id,actor_id,locale,blueprint_json) VALUES(?,?,?,?)
    ON CONFLICT(setup_id) DO UPDATE SET locale=excluded.locale,blueprint_json=excluded.blueprint_json WHERE actor_id=excluded.actor_id`).run(id, actor, locale, body);
  return Boolean(db.prepare("SELECT 1 FROM blueprint_setups WHERE setup_id=? AND actor_id=?").get(id, actor));
}

const BLUEPRINTS_SCHEMA = `
    CREATE TABLE IF NOT EXISTS blueprint_drafts (
      draft_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, project_id TEXT, revision INTEGER NOT NULL,
      locale TEXT NOT NULL, blueprint_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS blueprint_setups (
      setup_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, locale TEXT NOT NULL, blueprint_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS adoptions (
      preview_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, origin_project TEXT, origin_detached INTEGER NOT NULL DEFAULT 0, project_id TEXT,
      preview_json TEXT NOT NULL, title_json TEXT NOT NULL, adoption_id TEXT UNIQUE, apply_request TEXT, selection_json TEXT,
      undo_request TEXT, undo_operation TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS adoptions_personal_request ON adoptions (actor_id, apply_request) WHERE origin_project IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS adoptions_project_request ON adoptions (actor_id, origin_project, apply_request) WHERE origin_project IS NOT NULL AND origin_detached=0;
    CREATE TABLE IF NOT EXISTS adoption_steps (
      preview_id TEXT NOT NULL REFERENCES adoptions(preview_id) ON DELETE CASCADE,
      part_id TEXT NOT NULL, position INTEGER NOT NULL, plan_json TEXT NOT NULL,
      apply_json TEXT NOT NULL, undo_json TEXT, revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (preview_id, part_id)
    );
  ` + blueprintConfigJournal.schema + "\n" + setupConfigJournal.schema;

function forgetBlueprintsProject(db: Pick<ReturnType<typeof openHomeBlockDatabase>, "prepare">, projectId: string): void {
  db.prepare("DELETE FROM adoptions WHERE project_id=? OR (adoption_id IS NULL AND origin_project=?)").run(projectId, projectId);
  db.prepare("UPDATE adoptions SET origin_detached=1 WHERE origin_project=?").run(projectId);
  db.prepare("DELETE FROM blueprint_drafts WHERE project_id=?").run(projectId);
}

export const BLUEPRINTS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "horizontal/blueprints",
  schema: BLUEPRINTS_SCHEMA,
  forgetProject: {
    id: "blueprints",
    label: null,
    forget: forgetBlueprintsProject,
  },
};

export interface SettingBinding {
  readonly provider_id: string;
  readonly project_scoped: boolean;
  readonly install_id?: string;
  readonly generation?: string;
  readonly read: BlueprintOwnerReceipt["action"];
  readonly write: BlueprintOwnerReceipt["action"];
}
export interface SettingPlan {
  kind: "setting";
  binding: SettingBinding;
  key: string;
  layer: BlueprintPart["layer"];
  personal_only?: true;
  expected_revision: string;
  original_layer_revision?: string;
  applied_layer_revision?: string;
  apply_expected_revision?: string;
  undo_expected_revision?: string;
  previous: SettingsWriteInput["change"];
  change: SettingsWriteInput["change"];
}
export interface DiscoveredSetting {
  text_owner: string;
  entry: SettingEntryDeclaration;
  binding: SettingBinding;
  unavailable?: string;
  unavailable_reason?: "owner_disabled";
}
export interface StepRecord {
  part_id: string;
  plan: StepPlan | null;
  apply: BlueprintApplyStep;
  undo: UndoStep | null;
  revision: number;
}
function draftTitle(json: SQLOutputValue): Blueprint["title"] {
  const title = json == null ? null : JSON.parse(String(json));
  if (typeof title === "string") return { literal: title };
  return textRefProblems(title).length ? { literal: "" } : title;
}

/** Later ones sort after earlier ones, on every computer, also when a deleted one is put back. */
const newSetupId = () => `${Date.now().toString(36).padStart(9, "0")}-${randomUUID()}`;
const setupOf = (row: Record<string, SQLOutputValue>): BlueprintSetup =>
  ({ source: { kind: "saved", setup_id: String(row.setup_id) }, locale: String(row.locale), blueprint: JSON.parse(String(row.blueprint_json)) as Blueprint });

type Scope = Pick<ActionCallContext, "actor_id" | "project_id">;
type SavedPreview = BlueprintAdoptionPreviewResult;
type StoredAdoption = {
  preview_id: string; project_id: string | null; origin_project: string | null; preview_json: string;
  adoption_id: string | null; apply_request: string | null; selection_json: string | null;
  undo_request: string | null; undo_operation: "revert" | "remove" | null;
};
type StoredStep = { part_id: string; plan_json: string; apply_json: string; undo_json: string | null; revision: number };
// A personal adoption follows its actor. A newly created project may resume the specific adoption that created it.
const visible = "actor_id=? AND ((origin_project IS ? AND origin_detached=0) OR (adoption_id IS NOT NULL AND project_id=?) OR json_extract(preview_json,'$.target.kind')='personal')";
const scopeArgs = (scope: Scope) => [scope.actor_id, scope.project_id, scope.project_id] as const;
const missing = () => new ActionError("actions.missing", "Blueprint record not found in this scope", { text_key: "workbench.blueprints.error.record-missing" });
/** An adopted step whose undo has not let go of what it adopted. */
const STILL_HELD = `json_extract(s.apply_json,'$.state')='applied'
        AND (s.undo_json IS NULL OR json_extract(s.undo_json,'$.state') IN ('pending_verification','failed')
          OR json_extract(s.undo_json,'$.reason')='owner_unavailable')`;
/** The library's default page; a reader asks for another size with `page_size`. */
const LIBRARY_PAGE_SIZE = 50;
type LibraryRow = Record<string, SQLOutputValue>;
/** One newest-first page of a library list, continued from the rowid its cursor names; the cursor is bound to the reader and the scope. */
function newestFirst(db: ReturnType<typeof openHomeBlockDatabase>, scope: Scope, list: "drafts" | "adoptions", cursor: string | null | undefined,
  size: number, selectWhere: string, parameters: readonly SQLInputValue[]): Page<LibraryRow> {
  return readKeysetPage<LibraryRow>(db, {
    request: { cursor, page_size: size },
    defaultSize: LIBRARY_PAGE_SIZE,
    selectWhere,
    parameters,
    columns: [{ name: "rowid", type: "integer" }],
    direction: "desc",
    reader: scope.actor_id,
    resource: ["blueprints.library", list, scope.project_id],
  });
}
function draftRow(db: ReturnType<typeof openHomeBlockDatabase>, scope: Scope, draftId: string) {
  const row = db.prepare("SELECT revision, locale, blueprint_json FROM blueprint_drafts WHERE draft_id=? AND actor_id=? AND project_id IS ?")
    .get(draftId, scope.actor_id, scope.project_id) as { revision: number; locale: string; blueprint_json: string } | undefined;
  if (!row) throw missing();
  return row;
}

export class AdoptionStore {
  constructor(private readonly home: string) {}
  // Each operation is synchronous. Release the Home connection before calling another owner.
  private access<T>(fn: (db: ReturnType<typeof openHomeBlockDatabase>) => T): T {
    const db = openHomeBlockDatabase(this.home, BLUEPRINTS_HOME_TABLES);
    try { return fn(db); } finally { db.close(); }
  }
  private transaction<T>(fn: (db: ReturnType<typeof openHomeBlockDatabase>) => T): T {
    return this.access(db => homeTransaction(db, () => fn(db) as HomeDatabaseResult<T>, BLUEPRINTS_HOME_TABLES.owner));
  }

  saveDraft(scope: Scope, input: BlueprintDraftSaveInput, locale: string): BlueprintDraftResult {
    // data-03: incomplete drafts save with non-blocking warnings; adoption preview enforces full validity.
    const warnings = inspectBlueprint(input.blueprint, { source: "draft" });
    const body = JSON.stringify(input.blueprint);
    return this.transaction(db => {
      let draftId: string;
      let revision: number;
      let previous: BlueprintDraftSnapshot | undefined;
      if (input.draft_id !== undefined) {
        draftId = input.draft_id;
        const existing = draftRow(db, scope, draftId);
        // D6: local draft saves use last-write-wins (ignoring stale expected_revision) and return previous for undo.
        revision = existing.revision + 1;
        previous = {
          source: { kind: "draft", draft_id: draftId, revision: existing.revision },
          locale: existing.locale,
          blueprint: JSON.parse(existing.blueprint_json) as Blueprint,
        };
        db.prepare("UPDATE blueprint_drafts SET revision=?, locale=?, blueprint_json=? WHERE draft_id=? AND actor_id=? AND project_id IS ?")
          .run(revision, locale, body, draftId, scope.actor_id, scope.project_id);
      } else {
        draftId = randomUUID();
        revision = 1;
        db.prepare("INSERT INTO blueprint_drafts (draft_id, actor_id, project_id, revision, locale, blueprint_json) VALUES (?, ?, ?, ?, ?, ?)")
          .run(draftId, scope.actor_id, scope.project_id, revision, locale, body);
      }
      return {
        draft: { source: { kind: "draft", draft_id: draftId, revision }, blueprint: input.blueprint, locale },
        undo: { draft_id: draftId, revision, ...(previous ? { previous } : {}) },
        ...(warnings.length ? { warnings } : {}),
      };
    });
  }

  /** Takes one save back: what it replaced stands again, as a new revision, or the draft it made goes. */
  restoreDraft(scope: Scope, { draft_id, revision, previous }: BlueprintDraftUndo): void {
    this.transaction(db => {
      const row = draftRow(db, scope, draft_id), at = [draft_id, scope.actor_id, scope.project_id] as const;
      if (row.revision !== revision) throw blueprintsErrors.draft_changed("The draft was saved again since", { key: "common.error.conflict" });
      if (previous) db.prepare("UPDATE blueprint_drafts SET revision=?, locale=?, blueprint_json=? WHERE draft_id=? AND actor_id=? AND project_id IS ?").run(revision + 1, previous.locale, JSON.stringify(previous.blueprint), ...at);
      else db.prepare("DELETE FROM blueprint_drafts WHERE draft_id=? AND actor_id=? AND project_id IS ?").run(...at);
    });
  }

  /** The same person's draft kept outside every project; null when that is not where it is. */
  draftOutside({ actor_id }: Scope, draftId: string): BlueprintDraftResult["draft"] | null {
    const kept = this.access(db => db.prepare("SELECT 1 FROM blueprint_drafts WHERE draft_id=? AND actor_id=? AND project_id IS NULL").get(draftId, actor_id));
    return kept ? this.draft({ actor_id, project_id: null }, draftId) : null;
  }
  draft(scope: Scope, draftId: string): BlueprintDraftResult["draft"] {
    return this.access(db => {
      const row = draftRow(db, scope, draftId);
      return { source: { kind: "draft", draft_id: draftId, revision: row.revision }, locale: row.locale, blueprint: JSON.parse(row.blueprint_json) as Blueprint };
    });
  }

  /** The person's own setups, latest saved first. They belong to the person, not to the space they were read from. */
  setups({ actor_id }: Pick<Scope, "actor_id">): BlueprintSetup[] {
    return this.access(db => db.prepare("SELECT setup_id, locale, blueprint_json FROM blueprint_setups WHERE actor_id=? ORDER BY setup_id DESC").all(actor_id).map(setupOf));
  }
  setup({ actor_id }: Pick<Scope, "actor_id">, id: string): BlueprintSetup {
    const row = this.access(db => db.prepare("SELECT setup_id, locale, blueprint_json FROM blueprint_setups WHERE setup_id=? AND actor_id=?").get(id, actor_id));
    if (!row) throw missing();
    return setupOf(row);
  }
  /** The last save wins and hands back what stood before. One that was deleted meanwhile is there again. */
  saveSetup({ actor_id }: Pick<Scope, "actor_id">, { setup_id = newSetupId(), blueprint }: BlueprintSetupSaveInput, locale: string): BlueprintSetupSaveResult {
    // One no other computer would take must not be kept here either.
    if (!validId(setup_id)) throw invalidSynced();
    return this.transaction(db => {
      const before = db.prepare("SELECT setup_id, locale, blueprint_json FROM blueprint_setups WHERE setup_id=? AND actor_id=?").get(setup_id, actor_id);
      if (!putSetup(db, actor_id, setup_id, locale, JSON.stringify(blueprint))) throw missing();
      return { setup: { source: { kind: "saved", setup_id }, blueprint, locale }, previous: before ? setupOf(before) : null };
    });
  }
  deleteSetup(scope: Pick<Scope, "actor_id">, id: string): BlueprintSetup {
    const setup = this.setup(scope, id);
    this.access(db => db.prepare("DELETE FROM blueprint_setups WHERE setup_id=? AND actor_id=?").run(id, scope.actor_id));
    return setup;
  }

  /** Drafts and adoptions newest first, a page of each (P1-10); a handle reads the one record it names. */
  library(scope: Scope, filter: BlueprintLibraryInput): Omit<BlueprintLibraryResult, "packs"> {
    const handle = "adoption_id" in filter && filter.adoption_id !== undefined ? { by: "adoption_id", id: filter.adoption_id }
      : "preview_id" in filter && filter.preview_id !== undefined ? { by: "preview_id", id: filter.preview_id } : undefined;
    const paging = handle ? undefined : filter as BlueprintLibraryPageInput;
    const size = pageSize(paging?.page_size, LIBRARY_PAGE_SIZE);
    return this.access(db => {
      const drafts = handle ? { items: [], next_cursor: null } : newestFirst(db, scope, "drafts", paging?.drafts_cursor, size,
        `SELECT rowid, draft_id, revision, blueprint_json -> '$.title' AS title FROM blueprint_drafts WHERE actor_id=? AND project_id IS ?`,
        [scope.actor_id, scope.project_id]);
      const records = handle
        ? { items: db.prepare(`SELECT adoption_id, title_json, project_id, preview_id, apply_request, selection_json, preview_json
            FROM adoptions WHERE ${visible} AND ${handle.by}=?`).all(...scopeArgs(scope), handle.id), next_cursor: null }
        : newestFirst(db, scope, "adoptions", paging?.adoptions_cursor, size,
          `SELECT rowid, adoption_id, title_json, project_id, preview_id, apply_request, selection_json, NULL AS preview_json
            FROM adoptions WHERE ${visible} AND adoption_id IS NOT NULL`, scopeArgs(scope));
      if (handle && !records.items.length) throw missing();
      return {
        drafts: drafts.items.map(row => ({ source: { kind: "draft", draft_id: String(row.draft_id), revision: Number(row.revision) },
          title: draftTitle(row.title!) })),
        adoptions: records.items.filter(row => row.adoption_id).map(row => ({ adoption_id: String(row.adoption_id), title: JSON.parse(String(row.title_json)),
          target: row.project_id ? { kind: "project", project_id: String(row.project_id) } : { kind: "personal" },
          request: { preview_id: String(row.preview_id), part_ids: JSON.parse(String(row.selection_json)), request_id: String(row.apply_request) } })),
        drafts_next_cursor: drafts.next_cursor, adoptions_next_cursor: records.next_cursor,
        ...(handle && { preview: JSON.parse(String(records.items[0]!.preview_json)) }),
      };
    });
  }

  savePreview(scope: Scope, preview: SavedPreview, title: Blueprint["title"], plans: ReadonlyMap<string, StepPlan>): void {
    this.transaction(db => {
      db.prepare("INSERT INTO adoptions (preview_id, actor_id, origin_project, project_id, preview_json, title_json) VALUES (?, ?, ?, ?, ?, ?)")
        .run(preview.preview_id, scope.actor_id, preview.target.kind === "personal" ? null : scope.project_id, preview.target.kind === "current_project" ? scope.project_id : null, JSON.stringify(preview), JSON.stringify(title));
      const add = db.prepare("INSERT INTO adoption_steps (preview_id, part_id, position, plan_json, apply_json) VALUES (?, ?, ?, ?, ?)");
      for (const [position, part] of preview.parts.entries()) {
        const initial: BlueprintApplyStep = { part_id: part.part_id, state: "not_started" };
        add.run(preview.preview_id, part.part_id, position, JSON.stringify(plans.get(part.part_id) ?? null), JSON.stringify(initial));
      }
    });
  }

  load(scope: Scope, by: "preview_id" | "adoption_id", id: string) {
    return this.access(db => {
      const row = db.prepare(`SELECT * FROM adoptions WHERE ${by}=? AND ${visible}`).get(id, ...scopeArgs(scope)) as StoredAdoption | undefined;
      if (!row) throw missing();
      const steps = db.prepare("SELECT part_id, plan_json, apply_json, undo_json, revision FROM adoption_steps WHERE preview_id=? ORDER BY position").all(row.preview_id) as StoredStep[];
      return { row, preview: JSON.parse(row.preview_json) as SavedPreview, steps: steps.map((step): StepRecord => ({
        part_id: step.part_id, plan: JSON.parse(step.plan_json), apply: JSON.parse(step.apply_json),
        undo: step.undo_json === null ? null : JSON.parse(step.undo_json), revision: step.revision,
      })) };
    });
  }

  start(scope: Scope, preview: SavedPreview, selected: string[], request: string): string {
    const choice = JSON.stringify([...selected].sort());
    return this.transaction(db => {
      const current = db.prepare(`SELECT origin_project, adoption_id, apply_request, selection_json FROM adoptions WHERE preview_id=? AND ${visible}`)
        .get(preview.preview_id, ...scopeArgs(scope)) as Pick<StoredAdoption, "origin_project" | "adoption_id" | "apply_request" | "selection_json"> | undefined;
      if (!current) throw missing();
      if (current.adoption_id) {
        if (current.apply_request !== request || current.selection_json !== choice) throw blueprintsErrors.step_conflict("Preview already applied with other choices", { key: "workbench.blueprints.error.already-applied" });
        return current.adoption_id;
      }
      if (db.prepare("SELECT 1 FROM adoptions WHERE actor_id=? AND origin_project IS ? AND origin_detached=0 AND apply_request=?").get(scope.actor_id, current.origin_project, request))
        throw blueprintsErrors.step_conflict("Request ID reused for another preview", { key: "common.error.conflict" });
      const adoptionId = randomUUID();
      const project = preview.target.kind === "new_project" ? "project-onboarding-" + randomUUID()
        : preview.target.kind === "current_project" ? scope.project_id : null;
      db.prepare("UPDATE adoptions SET adoption_id=?, project_id=?, apply_request=?, selection_json=? WHERE preview_id=?")
        .run(adoptionId, project, request, choice, preview.preview_id);
      return adoptionId;
    });
  }

  writeStep(previewId: string, step: StepRecord, outcome: BlueprintApplyStep | UndoStep, operation: "apply" | "undo"): boolean {
    return this.access(db => Boolean(db.prepare(`UPDATE adoption_steps SET ${operation === "apply" ? "apply_json" : "undo_json"}=?, plan_json=?, revision=revision+1
      WHERE preview_id=? AND part_id=? AND revision=?`).run(JSON.stringify(outcome), JSON.stringify(step.plan), previewId, step.part_id, step.revision).changes));
  }

  /** Whether another adoption in the same space still holds the same thing; what the person keeps across projects is compared across all of them. */
  sharedPart(actor: string, project: string | null, previewId: string, plan: StepPlan, same: (left: StepPlan, right: StepPlan) => boolean): boolean {
    const everywhere = "layer" in plan && plan.layer === "personal";
    return this.access(db => db.prepare(`SELECT s.plan_json FROM adoption_steps s JOIN adoptions a USING (preview_id)
      WHERE a.actor_id=? AND a.preview_id<>? AND a.adoption_id IS NOT NULL AND (?=1 OR a.project_id IS ?)
      AND json_extract(s.plan_json,'$.kind')=? AND ${STILL_HELD}`).all(actor, previewId, Number(everywhere), project, plan.kind)
      .some(row => same(JSON.parse(String(row.plan_json)) as StepPlan, plan)));
  }

  /**
   * Whether a scene adopted here still uses this Skill as `skill.revision` left it. A scene that used an earlier setting does not: the
   * person changed the Skill after it.
   */
  holdsSkill({ actor_id, project_id }: Scope, skill: { readonly install_id: string; readonly skill_id: string; readonly revision: number }): boolean {
    return this.access(db => db.prepare(`SELECT 1 FROM adoption_steps s JOIN adoptions a USING (preview_id)
      WHERE a.actor_id=? AND a.project_id IS ? AND a.adoption_id IS NOT NULL AND json_extract(s.plan_json,'$.kind')='skill' AND json_extract(s.plan_json,'$.layer')='project'
      AND json_extract(s.plan_json,'$.install_id')=? AND json_extract(s.plan_json,'$.skill_id')=?
      AND CAST(COALESCE(json_extract(s.apply_json,'$.receipt.revision'),json_extract(s.plan_json,'$.found_revision')) AS TEXT)=? AND ${STILL_HELD} LIMIT 1`)
      .get(actor_id, project_id, skill.install_id, skill.skill_id, String(skill.revision)) !== undefined);
  }

  /** The packages and saved setups this space still holds something of, by id. Outside every project there is no space to hold anything. */
  scenesInUse({ actor_id, project_id }: Scope): ReadonlySet<string> {
    if (project_id === null) return new Set();
    return this.access(db => new Set(db.prepare(`SELECT DISTINCT COALESCE(json_extract(a.preview_json,'$.source.plugin_id'),json_extract(a.preview_json,'$.source.setup_id')) AS scene_id FROM adoption_steps s JOIN adoptions a USING (preview_id)
      WHERE a.actor_id=? AND a.project_id=? AND a.adoption_id IS NOT NULL AND json_extract(a.preview_json,'$.source.kind') IN ('package','saved') AND ${STILL_HELD}`)
      .all(actor_id, project_id).map(row => String(row.scene_id))));
  }

  /** A second scene may have adopted the same explicit layer without writing a new owner revision. */
  sharedSetting(actor: string, project: string | null, previewId: string, plan: SettingPlan, current: Extract<EffectiveSetting, { state: "ok" }>): boolean {
    const scoped = plan.layer === "project" || plan.binding.project_scoped;
    const layerRevision = current.layer_revisions?.[plan.layer];
    const purePersonal = !scoped && plan.personal_only === true
      && current.layers?.project === undefined && current.layer_revisions?.project === undefined;
    return this.access(db => {
      const rows = db.prepare(`SELECT s.plan_json, a.project_id,
        COALESCE(json_extract(s.apply_json,'$.receipt.revision'),json_extract(s.plan_json,'$.expected_revision')) AS observed_revision FROM adoption_steps s JOIN adoptions a USING (preview_id)
        WHERE a.actor_id=? AND a.preview_id<>? AND a.adoption_id IS NOT NULL AND (?=0 OR a.project_id IS ?)
        AND json_extract(s.plan_json,'$.key')=? AND json_extract(s.plan_json,'$.layer')=?
        AND ${STILL_HELD}`).all(actor, previewId, Number(scoped), project, plan.key, plan.layer);
      return rows.some(row => {
        const other = JSON.parse(String(row.plan_json)) as SettingPlan;
        if (layerRevision !== undefined && other.applied_layer_revision !== undefined) {
          if (layerRevision !== other.applied_layer_revision) return false;
        } else if ((project === row.project_id || (purePersonal && other.personal_only === true)) && current.revision !== row.observed_revision) {
          return false;
        }
        return canonicalJsonText(other.binding) === canonicalJsonText(plan.binding) && canonicalJsonText(other.change) === canonicalJsonText(plan.change);
      });
    });
  }

  startUndo(scope: Scope, adoptionId: string, op: "revert" | "remove", request: string): void {
    this.transaction(db => {
      const row = db.prepare(`SELECT undo_operation, undo_request FROM adoptions WHERE adoption_id=? AND ${visible}`)
        .get(adoptionId, ...scopeArgs(scope)) as Pick<StoredAdoption, "undo_operation" | "undo_request"> | undefined;
      if (!row) throw missing();
      if (row.undo_request === request && row.undo_operation !== op) throw blueprintsErrors.step_conflict("Request ID reused for another operation", { key: "common.error.conflict" });
      db.prepare("UPDATE adoptions SET undo_operation=?, undo_request=? WHERE adoption_id=?").run(op, request, adoptionId);
    });
  }
}
