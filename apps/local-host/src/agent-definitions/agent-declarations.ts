import type { AgentDefinitionRegistration } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { applySqliteBaseline, openHomeBlockDatabase, type HomeStoreDeclaration, type HomeTables, type SqliteBaseline } from "@molis-ai/molis-work-storage";

const AGENT_DECLARATIONS_STORE = "home";
type DatabaseSync = ReturnType<typeof openHomeBlockDatabase>;

const AGENT_DECLARATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS install_declarations (
  install_id TEXT NOT NULL, owner_id TEXT NOT NULL, registration TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (install_id, owner_id)
);`;

/**
 * Each installation's last registered Agent declaration (PG-051 Q1 b) in `home/home.db` (`SLIM-05`).
 */
export const AGENT_DECLARATIONS_BASELINE: SqliteBaseline = { version: 1, schema: AGENT_DECLARATIONS_SCHEMA };

export const AGENT_DECLARATIONS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: AGENT_DECLARATIONS_SCHEMA,
};

export const AGENT_DECLARATIONS_HOME_STORE: HomeStoreDeclaration = { path: AGENT_DECLARATIONS_STORE, library: { baseline: AGENT_DECLARATIONS_BASELINE } };

function normalizeBodyByLocale(bodyByLocale?: Readonly<Record<string, string>>): Record<string, string> | undefined {
  if (!bodyByLocale) {
    return undefined;
  }
  const localized: Record<string, string> = {};
  for (const [locale, body] of Object.entries(bodyByLocale)) {
    const tag = locale.trim();
    if (tag && typeof body === "string" && body.trim()) {
      localized[tag] = body;
    }
  }
  return Object.keys(localized).length > 0 ? localized : undefined;
}

function shippedDefault<T extends { body_by_locale?: Readonly<Record<string, string>> }>(declaration: T): Omit<T, "body_by_locale"> & { body_by_locale?: Record<string, string> } {
  const { body_by_locale, ...rest } = declaration;
  const localized = normalizeBodyByLocale(body_by_locale);
  return localized ? { ...rest, body_by_locale: localized } : rest;
}

export class AgentDeclarations {
  constructor(private readonly db: DatabaseSync, private readonly now = () => new Date()) {
    applySqliteBaseline(db, AGENT_DECLARATIONS_STORE, AGENT_DECLARATIONS_BASELINE);
  }

  static open(homeDirectory: string): AgentDeclarations {
    return new AgentDeclarations(openHomeBlockDatabase(homeDirectory, AGENT_DECLARATIONS_HOME_TABLES));
  }

  /** The installation's declaration for an owner, whole: a new version replaces the earlier one, nothing of it is kept. */
  remember(installId: string, registration: AgentDefinitionRegistration): void {
    const { prompts, methods, ...owner } = registration;
    this.db.prepare(`INSERT INTO install_declarations (install_id, owner_id, registration, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (install_id, owner_id) DO UPDATE SET registration = excluded.registration, updated_at = excluded.updated_at`)
      .run(installId, registration.owner_id, JSON.stringify({ ...owner, prompts: prompts.map(shippedDefault), ...(methods ? { methods: methods.map(shippedDefault) } : {}) }), this.now().toISOString());
  }

  /** Whether the installation has a declaration remembered for an owner. */
  has(installId: string, ownerId: string): boolean {
    return this.db.prepare("SELECT 1 FROM install_declarations WHERE install_id = ? AND owner_id = ?").get(installId, ownerId) !== undefined;
  }

  /** Forget the installation's declaration for one owner: its newer version declares nothing. */
  forgetOwner(installId: string, ownerId: string): void {
    this.db.prepare("DELETE FROM install_declarations WHERE install_id = ? AND owner_id = ?").run(installId, ownerId);
  }

  /** Forget an uninstalled installation; returns the owners it had declared for. */
  forget(installId: string): string[] {
    const owners = this.db.prepare("SELECT owner_id FROM install_declarations WHERE install_id = ?").all(installId).map(row => String(row.owner_id));
    this.db.prepare("DELETE FROM install_declarations WHERE install_id = ?").run(installId);
    return owners;
  }

  all(): Array<{ install_id: string; registration: AgentDefinitionRegistration }> {
    return this.db.prepare("SELECT install_id, registration FROM install_declarations ORDER BY updated_at, install_id").all()
      .map(row => ({ install_id: String(row.install_id), registration: JSON.parse(String(row.registration)) as AgentDefinitionRegistration }));
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}

/** A remembered declaration as the register shows it while its installation does not run: visible and editable, never called. */
export function notRunning(registration: AgentDefinitionRegistration): AgentDefinitionRegistration {
  return registration.source.kind === "plugin" ? { ...registration, source: { ...registration.source, state: "disabled" } } : registration;
}
