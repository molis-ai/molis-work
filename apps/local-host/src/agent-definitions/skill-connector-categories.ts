import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { SkillAvailability, SkillConnectionBinding } from "@molis-ai/molis-work-contracts/services/skills";
import { homeConnectorDirectory } from "../connectors/directory.js";
import { listConnectorConnectionViews } from "../connectors/access.js";

/**
 * A skill's connector categories against the person's connections (specs/assistant-service-connections §13.7, ASC-38～40). A service
 * says which kinds of work it stands in for (`categories` on its declaration, the same words a skill's `connector_categories` takes);
 * a skill is usable when every category it declares has a connected, enabled account. Its body names a category as a placeholder,
 * `~~project tracker` for `project-tracker`. Bind only declared placeholders and pass accounts as separate data.
 * Authored instructions stay unchanged, even if a person's account label looks like a placeholder or instruction.
 */
export interface CategoryAccount {
  readonly service_id: string;
  readonly service_title: string;
  readonly connection_id: string;
  readonly account_label: string | null;
}

/** Every declared category with the accounts that can stand in for it now, in the directory's order. */
export type CategoryAccounts = ReadonlyMap<string, readonly CategoryAccount[]>;

interface WorkConnections {
  chosen(category: string): string | null;
  used(category: string): void;
}
const workConnections = new AsyncLocalStorage<WorkConnections>();
export const withWorkSkillConnections = <T>(work: WorkConnections, read: () => T): T => workConnections.run(work, read);

export async function homeCategoryAccounts(home: string): Promise<CategoryAccounts> {
  const directory = (await runWithLocale("en", () => homeConnectorDirectory(home))).filter(entry => entry.categories?.length);
  if (!directory.length) return new Map();
  const connections = listConnectorConnectionViews(home).filter(row => row.enabled && row.state === "connected");
  const accounts = new Map<string, CategoryAccount[]>();
  for (const entry of directory) {
    const live = connections.filter(row => row.service_id === entry.connector_id);
    for (const category of entry.categories ?? []) {
      const list = accounts.get(category) ?? [];
      list.push(...live.map(row => ({ service_id: entry.connector_id, service_title: entry.title, connection_id: row.connection_id,
        account_label: row.display_name !== entry.title && row.display_name !== row.service_id ? row.display_name : row.account_label ?? null })));
      accounts.set(category, list);
    }
  }
  return accounts;
}

/** Unavailable with the categories that have no account (ASC-38), or null when every declared category has one. */
export function categoryAvailability(declared: readonly string[], accounts: CategoryAccounts): Extract<SkillAvailability, { available: false }> | null {
  const missing = declared.filter(category => !accounts.get(category)?.length);
  return missing.length ? { available: false, reason: "connection_missing", detail: missing.join(", ") } : null;
}

const name = (account: CategoryAccount) => account.account_label ? `${account.service_title} · ${account.account_label}` : account.service_title;

// Prologue's question IDs take at most 32 lowercase letters, digits and underscores.
export const isAccountQuestionId = (id: string | undefined): boolean => id !== undefined && /^connection_[a-f0-9]{20}$/u.test(id);
/** Keep the question tied to the exact live candidates the person is shown, including their labels. */
export function accountQuestion(category: string, accounts: readonly CategoryAccount[]) {
  const ordered = [...accounts].sort((left, right) => left.connection_id.localeCompare(right.connection_id));
  const names = ordered.map(name);
  const choices = ordered.map((row, index) => ({ connection_id: row.connection_id,
    label: names.indexOf(names[index]!) === names.lastIndexOf(names[index]!) ? names[index]! : `${names[index]} · ${index + 1}` }));
  const revision = createHash("sha256").update(JSON.stringify([category, choices])).digest("hex").slice(0, 20);
  return { id: `connection_${revision}`, choices };
}

/** Parse only the declared `~~category` substitution syntax. It says nothing about the author's intent. */
export function skillConnections(body: string, declared: readonly string[], accounts: CategoryAccounts): SkillConnectionBinding[] {
  if (!declared.length) return [];
  const work = workConnections.getStore();
  const byName = new Map(declared.map(category => [category.toLowerCase(), category]));
  const names = [...byName.keys()].sort((a, b) => b.length - a.length)
    .map(category => category.split("-").map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("[ _-]"));
  const syntax = new RegExp(`~~(${names.join("|")})(?![A-Za-z0-9])`, "giu");
  const placeholders = new Map<string, Set<string>>();
  for (const [marker, matched] of body.matchAll(syntax)) {
    const category = byName.get(matched!.toLowerCase().replace(/[ _]/gu, "-"));
    if (category) {
      const occurrences = placeholders.get(category) ?? new Set<string>();
      occurrences.add(marker);
      placeholders.set(category, occurrences);
    }
  }
  return declared.flatMap(category => {
    const found = accounts.get(category);
    if (!found?.length) return [];
    const chosen = work?.chosen(category);
    const selected = chosen ? found.find(account => account.connection_id === chosen) : found.length === 1 ? found[0] : undefined;
    const question = accountQuestion(category, selected ? [selected] : found);
    return [{ category, placeholders: [...placeholders.get(category) ?? []], selected: Boolean(selected), choices: question.choices,
      ...(!selected && work ? { question_id: question.id } : {}) }];
  });
}

/** Only a successful read can introduce categories to the current work's account checks. */
export function useSkillConnections(bindings: readonly SkillConnectionBinding[]): void {
  const work = workConnections.getStore();
  if (work) for (const binding of bindings) work.used(binding.category);
}
