import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { invalidInput } from "./ports.js";

/** The synchronous operations the per-person stores need from an already open project connection. */
export interface SurfaceCorrectionsDatabase {
  prepare<Params extends unknown[], Row>(sql: string): {
    get(...params: Params): Row | undefined;
    all(...params: Params): Row[];
    run(...params: Params): unknown;
  };
  transaction<Result>(run: () => Result): { immediate(): Result };
}

export interface WriteControl {
  beforeEffect(): Promise<void>;
  current(): void;
}

export async function runWriteTransaction<Result>(database: SurfaceCorrectionsDatabase, control: WriteControl, body: (assertCurrent: () => void) => Result): Promise<Result> {
  await control.beforeEffect();
  const assertCurrent = () => requireSynchronous(control.current());
  assertCurrent();
  return database.transaction(() => body(assertCurrent)).immediate();
}

export function projectJournal(table: string, project: { id: string; exists: string }) {
  return { table, key: () => `json_array(${project.id},'${table}',${project.id})`, eligible: () => project.exists };
}

export function ownerScope(projectId: string, journal: string, maximumBytes: number) {
  const expected = JSON.stringify([projectId, journal, projectId]);
  return {
    maximumBytes,
    key(key: string) { if (key !== expected) throw syncInvalid(); },
    belongsToProject: (key: string, project: string) => key === expected && project === projectId,
  };
}

export const syncInvalid = () => invalidInput("Invalid synced surface composition");
export const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.length > 0;
export const identifier = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 200;
