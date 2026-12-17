import { ActionError, requireSynchronous, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { SurfaceCorrectionsDatabase } from "./corrections.js";

/**
 * Custom page block assets (batch 113 home cut 2, `a-ai-home-shape-proposal-1206.md` §2–3):
 * stored per person in the project database, keyed by `(actor_id, asset_id)`, referenced by `{ kind: "custom_page", block_id, asset_id, title }`
 * in `home_layouts`. No version table, no CAS, no per-item approval ceremony, no count or height caps; isolation is enforced by the
 * opaque `srcdoc` iframe sandbox + unified permission service (C-05, C-10, C-11).
 */
export const HOME_CUSTOM_PAGES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS home_custom_pages (
    actor_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    title TEXT NOT NULL,
    html TEXT NOT NULL,
    css TEXT NOT NULL,
    js TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, asset_id)
  );
`;

export interface HomeCustomPageAsset {
  asset_id: string;
  title: string;
  html: string;
  css: string;
  js: string;
  updated_at: string;
}

export interface HomeCustomPageInput {
  asset_id: string;
  title: string;
  html: string;
  css?: string;
  js?: string;
}

interface CustomPageRow {
  asset_id: string;
  title: string;
  html: string;
  css: string;
  js: string;
  updated_at: string;
}

interface CustomPageControl {
  beforeEffect(): Promise<void>;
  current(): void;
}

const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
const named = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** Validates shape only (no aesthetic / regex / size-cap rejection per Decision 70). */
export function homeCustomPageAssetOf(value: unknown): HomeCustomPageAsset {
  if (!isRecord(value) || !named(value.asset_id) || typeof value.title !== "string"
    || typeof value.html !== "string" || typeof value.css !== "string" || typeof value.js !== "string"
    || typeof value.updated_at !== "string" || !Number.isFinite(Date.parse(value.updated_at))) {
    throw invalid("Invalid custom home block content");
  }
  return {
    asset_id: value.asset_id,
    title: value.title,
    html: value.html,
    css: value.css,
    js: value.js,
    updated_at: value.updated_at,
  };
}

function checkedInput(input: HomeCustomPageInput): { asset_id: string; title: string; html: string; css: string; js: string } {
  if (!isRecord(input) || !named(input.asset_id) || typeof input.title !== "string" || typeof input.html !== "string"
    || (input.css !== undefined && typeof input.css !== "string") || (input.js !== undefined && typeof input.js !== "string")) {
    throw invalid("Invalid custom home block content");
  }
  return { asset_id: input.asset_id, title: input.title, html: input.html, css: input.css ?? "", js: input.js ?? "" };
}

/** The host binds actor & project from the action context (C-11); this store never opens a connection. */
export function createHomeCustomPages(database: SurfaceCorrectionsDatabase, { actor_id: actorId }: Pick<ActionCallContext, "actor_id">) {
  const row = (assetId: string) =>
    database.prepare<[string, string], CustomPageRow>(
      "SELECT asset_id, title, html, css, js, updated_at FROM home_custom_pages WHERE actor_id = ? AND asset_id = ?",
    ).get(actorId, assetId);
  return {
    read(assetId: string): HomeCustomPageAsset | null {
      if (!named(assetId)) throw invalid("Invalid custom home block ID");
      const found = row(assetId);
      return found ? { ...found } : null;
    },
    list(): HomeCustomPageAsset[] {
      return database.prepare<[string], CustomPageRow>(
        "SELECT asset_id, title, html, css, js, updated_at FROM home_custom_pages WHERE actor_id = ? ORDER BY updated_at DESC, asset_id ASC",
      ).all(actorId).map(found => ({ ...found }));
    },
    async save(input: HomeCustomPageInput, control: CustomPageControl, now: () => string): Promise<HomeCustomPageAsset> {
      const checked = checkedInput(input);
      await control.beforeEffect();
      requireSynchronous(control.current());
      return database.transaction(() => {
        requireSynchronous(control.current());
        const updatedAt = now();
        database.prepare(`INSERT INTO home_custom_pages (actor_id, asset_id, title, html, css, js, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (actor_id, asset_id) DO UPDATE SET title = excluded.title, html = excluded.html, css = excluded.css, js = excluded.js, updated_at = excluded.updated_at`)
          .run(actorId, checked.asset_id, checked.title, checked.html, checked.css, checked.js, updatedAt);
        return { ...checked, updated_at: updatedAt };
      }).immediate();
    },
    async remove(assetId: string, control: CustomPageControl): Promise<{ deleted: true }> {
      if (!named(assetId)) throw invalid("Invalid custom home block ID");
      await control.beforeEffect();
      requireSynchronous(control.current());
      return database.transaction(() => {
        requireSynchronous(control.current());
        database.prepare("DELETE FROM home_custom_pages WHERE actor_id = ? AND asset_id = ?").run(actorId, assetId);
        return { deleted: true as const };
      }).immediate();
    },
  };
}

export type HomeCustomPages = ReturnType<typeof createHomeCustomPages>;
