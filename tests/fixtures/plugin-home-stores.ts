import type { DatabaseSync } from "node:sqlite";
import { atomically, openPartition, sqlOf, transactionalStore } from "./partition-library.js";
export { openPartitionLibraryDatabase, partitionLibraryFile } from "./partition-library.js";
import { COGNIA_PLUGIN_ID, CogniaStore } from "@molis-ai/molis-work-plugin-cognia";
import { DATASET_PLUGIN_ID, DatasetStore } from "@molis-ai/molis-work-plugin-dataset";
import { FORM_PLUGIN_ID, FormStore } from "@molis-ai/molis-work-plugin-form";
import { IMAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-images";
import { JELLY_PLUGIN_ID, JellyStore } from "@molis-ai/molis-work-plugin-jelly";
import { LINGGUANG_PLUGIN_ID, LingguangStore } from "@molis-ai/molis-work-plugin-lingguang";
import { PAGES_PLUGIN_ID, PagesStore } from "@molis-ai/molis-work-plugin-pages";
import { PPT_PLUGIN_ID, PptStore } from "@molis-ai/molis-work-plugin-ppt";
import { RISK_PLUGIN_ID } from "@molis-ai/molis-work-plugin-risk";
import { TODO_PLUGIN_ID, TodoStore } from "@molis-ai/molis-work-plugin-todo";
import { WORKFLOWS_PLUGIN_ID, WorkflowsStore } from "@molis-ai/molis-work-plugin-workflows";

/** Todo's library in one partition (batch 108): the personal space unless a test names a project. */
export function openTodoStore(home: string, now?: () => Date, partition = "personal"): TodoStore {
  const { db } = openPartition(home, partition, TODO_PLUGIN_ID);
  return new TodoStore(sqlOf(db, partition, TODO_PLUGIN_ID), atomically(db), () => db.close(), now);
}
export function openFormStore(home: string, partition: string): FormStore {
  const { db } = openPartition(home, partition, FORM_PLUGIN_ID);
  return new FormStore(sqlOf(db, partition, FORM_PLUGIN_ID), partition, atomically(db), () => db.close());
}
export function openLingguangStore(home: string, partition: string): LingguangStore {
  const { db } = openPartition(home, partition, LINGGUANG_PLUGIN_ID);
  return new LingguangStore(sqlOf(db, partition, LINGGUANG_PLUGIN_ID), partition, atomically(db), () => db.close());
}
export function openDatasetStore(home: string, partition: string): DatasetStore {
  const { db } = openPartition(home, partition, DATASET_PLUGIN_ID);
  return new DatasetStore(sqlOf(db, partition, DATASET_PLUGIN_ID), partition, atomically(db), () => db.close());
}
export function openPptStore(home: string, partition: string): PptStore {
  const { db } = openPartition(home, partition, PPT_PLUGIN_ID);
  return new PptStore(sqlOf(db, partition, PPT_PLUGIN_ID), partition, atomically(db), () => db.close());
}
/** Images' library in one partition (batch 108), opened by the Host's own path; the test writes its rows directly. */
export function openImagesDatabase(home: string, partition: string): DatabaseSync {
  return openPartition(home, partition, IMAGES_PLUGIN_ID).db;
}
/** Risk's library in one project's partition (batch 113), opened by the Host's path with its baseline; rows go in as plain SQL. */
export function openRiskDatabase(home: string, partition: string): DatabaseSync {
  return openPartition(home, partition, RISK_PLUGIN_ID).db;
}
export const openJellyStore = transactionalStore(JELLY_PLUGIN_ID, db => new JellyStore(db));
/** Cognia's library in one partition (batch 108); the personal space's unless a test names another. */
export function openCogniaStore(home: string, partition = "personal"): CogniaStore {
  const { db } = openPartition(home, partition, COGNIA_PLUGIN_ID);
  return new CogniaStore(sqlOf(db, partition, COGNIA_PLUGIN_ID), atomically(db), () => db.close());
}
export function openWorkflowsStore(home: string, partition: string): WorkflowsStore {
  const { db } = openPartition(home, partition, WORKFLOWS_PLUGIN_ID);
  return new WorkflowsStore(sqlOf(db, partition, WORKFLOWS_PLUGIN_ID), () => db.close());
}

/**
 * Generation attempts a test process started, per library file: true while in progress, false once the call ended without being allowed
 * to write. In a running plugin that memory is one per instance (plugin.ts); the stores a test opens on one file share this one.
 */
const pagesAttempts = new Map<string, Map<string, boolean>>();
export function openPagesStore(home: string, partition: string): PagesStore {
  const { db, file } = openPartition(home, partition, PAGES_PLUGIN_ID);
  let attempts = pagesAttempts.get(file);
  if (!attempts) pagesAttempts.set(file, attempts = new Map());
  const sql = sqlOf(db, partition, PAGES_PLUGIN_ID);
  const immediate = <T>(run: () => T): T => { db.exec("BEGIN IMMEDIATE"); try { const result = run(); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; } };
  return new PagesStore(sql, partition, attempts, immediate, () => db.close());
}
