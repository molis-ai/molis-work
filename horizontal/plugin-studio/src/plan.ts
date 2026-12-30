import { isDeepStrictEqual } from "node:util";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { PLUGIN_STUDIO_HOME_TABLES } from "./drafts.js";

// What the creation assistant proposes before anything is built (batch 114-2): what the person does by hand now, two or three ways to have it
// done, the pages, the rules worth a word and what it would use. The assistant writes it whole; only the person writes what they chose, in a
// column of its own that no save of the assistant's touches. A draft can do without one: talking alone leads to a working plugin just the same.

/** One step of what the person does now, and whose it is afterwards. */
export interface StudioPlanStep { readonly now: string; readonly then: string; readonly who: "person" | "plugin" }
/** One way to have it done. `sketch` is static HTML, drawn in a frame with no script and no network. */
export interface StudioPlanOption { readonly title: string; readonly why: string; readonly sketch?: string }
export interface StudioPlanPage { readonly title: string; readonly why: string }
/** `text` with the part that can be another way in braces: 「每月 {when} 提醒」 and what `{when}` may be, the first being what the assistant would take. */
export interface StudioPlanRule { readonly text: string; readonly choices: readonly string[] }
/** Something of the platform's or another plugin's it would use: a permission the plugin declares, or an action it calls, with why, in the person's words. */
export type StudioPlanUse = { readonly reason: string; readonly without?: string } & ({ readonly permission: string } | { readonly capability_id: string });

export interface StudioPlanContent {
  readonly steps: readonly StudioPlanStep[];
  readonly options: readonly StudioPlanOption[];
  readonly pages: readonly StudioPlanPage[];
  readonly rules: readonly StudioPlanRule[];
  readonly uses: readonly StudioPlanUse[];
}

type Numbered<T> = T & { readonly id: string };
export interface StudioPlan extends Omit<StudioPlanContent, "options" | "pages" | "rules"> {
  readonly options: readonly Numbered<StudioPlanOption>[];
  readonly pages: readonly Numbered<StudioPlanPage>[];
  readonly rules: readonly Numbered<StudioPlanRule>[];
}

/** What the person picked: a way, the pages to leave for later, and another word for a rule. Ids are the Studio's. */
export interface StudioPlanChoice { readonly option?: string; readonly later?: readonly string[]; readonly rules?: Readonly<Record<string, string>> }

export interface StudioPlanState {
  readonly plan: StudioPlan | null;
  readonly chosen: StudioPlanChoice;
  /** The way they had picked is no longer what it was, so there is nothing picked until they pick again. */
  readonly choose_again: boolean;
}

const NOTHING: StudioPlanState = { plan: null, chosen: {}, choose_again: false };
type Listed = "options" | "pages" | "rules";
const LISTS: readonly { readonly name: Listed; readonly mark: string }[] = [{ name: "options", mark: "o" }, { name: "pages", mark: "p" }, { name: "rules", mark: "r" }];

/** An entry left as it was keeps its id; one that says something else is another entry, with an id nothing had before, so no earlier pick stands for it. */
function numbered(given: StudioPlanContent, before: StudioPlan | null, last: Record<string, number>): StudioPlan {
  const list = <T extends object>(name: Listed, mark: string, entries: readonly T[]): Numbered<T>[] => {
    const kept = [...(before?.[name] ?? [])] as unknown as Numbered<T>[];
    return entries.map(entry => {
      const at = kept.findIndex(({ id: _id, ...old }) => isDeepStrictEqual(old, entry));
      return { id: at < 0 ? `${mark}${(last[mark] = (last[mark] ?? 0) + 1)}` : kept.splice(at, 1)[0]!.id, ...entry };
    });
  };
  const [options, pages, rules] = LISTS;
  return { steps: given.steps, uses: given.uses, options: list("options", options!.mark, given.options), pages: list("pages", pages!.mark, given.pages), rules: list("rules", rules!.mark, given.rules) };
}

/** What still stands of a choice: only what the plan still offers in the same words. */
function standing(plan: StudioPlan, chosen: StudioPlanChoice): StudioPlanChoice {
  const later = (chosen.later ?? []).filter(id => plan.pages.some(page => page.id === id));
  const rules = Object.fromEntries(Object.entries(chosen.rules ?? {}).filter(([id, word]) => plan.rules.some(rule => rule.id === id && rule.choices.includes(word))));
  return { ...(plan.options.some(({ id }) => id === chosen.option) ? { option: chosen.option } : {}), ...(later.length ? { later } : {}), ...(Object.keys(rules).length ? { rules } : {}) };
}

type Row = { plan: string; ids: string; chosen: string };

/** The plan of each of the person's drafts, one row in the Studio's own `home.db` tables, deleted with its draft. */
export class StudioPlans {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  private db<T>(fn: Parameters<typeof withHomeDatabase<T>>[2]): T {
    return withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, fn);
  }

  state(buildUuid: string): StudioPlanState {
    const row = this.db(({ reader }) => reader.prepare("SELECT plan, ids, chosen FROM plugin_studio_plans WHERE build_uuid = ?").get(buildUuid)) as Row | undefined;
    if (!row) return NOTHING;
    const plan = JSON.parse(row.plan) as StudioPlan, picked = JSON.parse(row.chosen) as StudioPlanChoice, chosen = standing(plan, picked);
    return { plan, chosen, choose_again: picked.option !== undefined && chosen.option === undefined };
  }

  /** The assistant's plan, whole. What the person chose is left as they wrote it. */
  save(buildUuid: string, given: StudioPlanContent, assertCurrent: () => void = () => {}): StudioPlanState {
    this.db(({ writer }) => {
      assertCurrent();
      const row = writer.prepare("SELECT plan, ids, chosen FROM plugin_studio_plans WHERE build_uuid = ?").get(buildUuid) as Row | undefined;
      const last = row ? JSON.parse(row.ids) as Record<string, number> : {}, plan = numbered(given, row ? JSON.parse(row.plan) as StudioPlan : null, last);
      writer.prepare(`INSERT INTO plugin_studio_plans (build_uuid, plan, ids, chosen, updated_at) SELECT ?1, ?2, ?3, '{}', ?4
        WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?1)
        ON CONFLICT(build_uuid) DO UPDATE SET plan = excluded.plan, ids = excluded.ids, updated_at = excluded.updated_at`)
        .run(buildUuid, JSON.stringify(plan), JSON.stringify(last), this.now().toISOString());
    });
    return this.state(buildUuid);
  }

  /** What the person picked, whole. An id or a word the plan does not offer picks nothing: `null`, and what they had stays. */
  choose(buildUuid: string, chosen: StudioPlanChoice, assertCurrent: () => void = () => {}): StudioPlanState | null {
    const written = this.db(({ writer }) => {
      assertCurrent();
      const row = writer.prepare("SELECT plan, ids, chosen FROM plugin_studio_plans WHERE build_uuid = ?").get(buildUuid) as Row | undefined;
      if (!row || !isDeepStrictEqual(standing(JSON.parse(row.plan) as StudioPlan, chosen), tidy(chosen))) return false;
      writer.prepare("UPDATE plugin_studio_plans SET chosen = ?, updated_at = ? WHERE build_uuid = ?").run(JSON.stringify(tidy(chosen)), this.now().toISOString(), buildUuid);
      return true;
    });
    return written ? this.state(buildUuid) : null;
  }
}

/** The same choice without its empty parts. */
const tidy = ({ option, later, rules }: StudioPlanChoice): StudioPlanChoice =>
  ({ ...(option === undefined ? {} : { option }), ...(later?.length ? { later: [...later] } : {}), ...(rules && Object.keys(rules).length ? { rules: { ...rules } } : {}) });
