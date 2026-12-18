import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { DEFAULT_HOME_DIRNAME, releaseHeldHomeSqlite, resolveHomeDirectory } from "@molis-ai/molis-work-storage";

/** An evaluation was about to run on, inside or around the person's own Home. Nothing was touched. */
export class EvaluationHomeRefused extends Error {
  override readonly name = "EvaluationHomeRefused";
  constructor(readonly path: string, why: string) { super(`REFUSED: ${path} ${why}`); }
}

const inside = (outer: string, path: string): boolean => {
  const step = relative(outer, path);
  return step === "" || (!step.startsWith("..") && !isAbsolute(step));
};

/** Refuses a path that is, holds or lies in the product's own Home, links resolved. Returns the path it stands for. */
export function refuseProductHome(path: string): string {
  const resolved = resolveHomeDirectory(path), product = resolveHomeDirectory(join(homedir(), DEFAULT_HOME_DIRNAME));
  if (inside(product, resolved)) throw new EvaluationHomeRefused(path, "is the product's own Home or lies in it; an evaluation runs in a directory of its own.");
  if (inside(resolved, product)) throw new EvaluationHomeRefused(path, "holds the product's own Home; give an evaluation an empty directory of its own.");
  return resolved;
}

export interface IsolatedEvalHome {
  readonly home: string;
  /** What a process that works on this Home is started with, so nothing in it falls back to the person's own Home or keychain. */
  readonly env: { readonly MOLIS_WORK_HOME: string; readonly MOLIS_WORK_SECRET_BACKEND: "file" };
  remove(): void;
}

/**
 * An empty Home for one evaluation: a new directory, or `at` when that is empty or not there yet. The caller removes it when the work on it has
 * ended; whatever it held, fixture content and a stand-in's token only, goes with it.
 */
export function isolatedEvalHome(at?: string): IsolatedEvalHome {
  let home: string;
  if (at === undefined) home = resolveHomeDirectory(mkdtempSync(join(tmpdir(), "molis-eval-home-")));
  else {
    home = refuseProductHome(at);
    if (existsSync(home) && readdirSync(home).length) throw new EvaluationHomeRefused(at, "is not empty; an evaluation never writes over what is there.");
    mkdirSync(home, { recursive: true, mode: 0o700 });
  }
  return {
    home, env: { MOLIS_WORK_HOME: home, MOLIS_WORK_SECRET_BACKEND: "file" },
    remove: () => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); },
  };
}
