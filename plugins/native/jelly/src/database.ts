import { OVERVIEW_TABLE_SQL, type PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * The Jelly store's one current schema (repository-anti-corruption §4.1): one row per category, entry, repeating series and note, each with
 * its own revision, so a note and an entry are saved without touching each other. An entry's open state, dates, times, all-day (no times)
 * and time zone are plain columns. Each partition it is enabled in keeps its own copy (`<partition>/libraries/<plugin_uuid>.db`, specs/unified-partition-plugins
 * §4.2, batch 108), with the platform's overview table beside it (`overview.ts`); deleting a project takes the whole file.
 */
export const JELLY_DATABASE: PartitionPluginDatabaseDeclaration = { version: 1, read_permission: "jelly:read", write_permission: "jelly:write", schema: `
  CREATE TABLE jelly_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, sort_index INTEGER NOT NULL, revision INTEGER NOT NULL, other_name TEXT);
  CREATE TABLE jelly_items (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('task', 'event')), category_id TEXT NOT NULL,
    start_date TEXT NOT NULL, end_date TEXT NOT NULL, start_time INTEGER, end_time INTEGER, time_zone TEXT NOT NULL, reminder_minutes INTEGER CHECK (reminder_minutes BETWEEN 0 AND 10080), notes TEXT NOT NULL,
    completed_at TEXT, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX jelly_items_dates ON jelly_items (start_date, end_date);
  -- One-time creation tokens for jelly.item.discard (C-08, Decision 88 / Ruling 28 D1): binds discard to the exact creation call and revision.
  CREATE TABLE jelly_item_creations (token TEXT PRIMARY KEY, item_id TEXT NOT NULL, created_revision INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE jelly_series (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('task', 'event')), category_id TEXT NOT NULL,
    start_date TEXT NOT NULL, end_date TEXT NOT NULL, start_time INTEGER, end_time INTEGER, time_zone TEXT NOT NULL, reminder_minutes INTEGER CHECK (reminder_minutes BETWEEN 0 AND 10080), notes TEXT NOT NULL,
    weekdays TEXT NOT NULL, until TEXT, exceptions TEXT NOT NULL, completions TEXT NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE jelly_notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, day TEXT, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    other_title TEXT, body_marks TEXT NOT NULL);
  CREATE INDEX jelly_notes_day ON jelly_notes (day, updated_at DESC, id);
  CREATE INDEX jelly_notes_updated ON jelly_notes (updated_at DESC, id);
  ${OVERVIEW_TABLE_SQL}
` };
