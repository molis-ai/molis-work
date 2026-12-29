import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";

/** An account of the person's that can stand in for a kind of work (`connector_categories`). */
export interface CategoryAccount {
  readonly service_id: string;
  readonly service_title: string;
  readonly connection_id: string;
  readonly account_label: string | null;
}

/** Every declared category with the accounts that can stand in for it now, in the directory's order. */
export type CategoryAccounts = ReadonlyMap<string, readonly CategoryAccount[]>;

const accountName = (account: CategoryAccount) => account.account_label ? `${account.service_title} · ${account.account_label}` : account.service_title;

// Prologue's question IDs take at most 32 lowercase letters, digits and underscores.
export const isAccountQuestionId = (id: string | undefined): boolean => id !== undefined && /^connection_[a-f0-9]{20}$/u.test(id);

/** Keep the question tied to the exact live candidates the person is shown, including their labels. */
export function accountQuestion(category: string, accounts: readonly CategoryAccount[]) {
  const ordered = [...accounts].sort((left, right) => left.connection_id.localeCompare(right.connection_id));
  const names = ordered.map(accountName);
  // Number the whole list when names repeat. A person's own name can already end in “ · 1”.
  const numbered = new Set(names).size !== names.length;
  const choices = ordered.map((row, index) => ({ connection_id: row.connection_id,
    label: numbered ? `${names[index]} · ${index + 1}` : names[index]! }));
  const revision = sha256Json([category, choices]).slice(0, 20);
  return { id: `connection_${revision}`, choices };
}
