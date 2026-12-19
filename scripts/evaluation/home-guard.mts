import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resetSecretStoreCache, resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { EvaluationHomeRefused, refuseProductHome } from "@molis-ai/molis-work-service-evaluation/harness";

export class EvaluationCliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvaluationCliUsageError";
  }
}

function refuseRealHome(candidate: string): string {
  try { return refuseProductHome(candidate); }
  catch (error) { throw error instanceof EvaluationHomeRefused ? new EvaluationCliUsageError(error.message) : error; }
}

/** The shared refusal (`refuseProductHome`), as this command's usage error, and an empty directory only. */
export function assertIsolatedScratchHome(candidate: string): string {
  const resolved = refuseRealHome(candidate);
  if (existsSync(resolved) && readdirSync(resolved).length > 0) {
    throw new EvaluationCliUsageError(
      `REFUSED: 指定的 --home 目录非空（${resolved}）；为防覆盖或误删数据，请传入尚未创建或空白的临时目录。`,
    );
  }
  return resolved;
}

export interface WithIsolatedHomeOptions {
  readonly requestedHome?: string;
  readonly keepHome?: boolean;
}

/** Refuse a report file inside the real product Home: `--json` must not write into data the command promised not to touch. */
export function assertOutputPathOutsideRealHome(candidate: string): string {
  refuseRealHome(candidate);
  return resolve(candidate);
}

export function assertEnvEvaluationHomeSafe(requestedHome?: string): void {
  const envHome = process.env.MOLIS_WORK_HOME?.trim();
  if (!requestedHome && envHome) refuseRealHome(envHome);
}

export async function withIsolatedEvaluationHome<T>(
  options: WithIsolatedHomeOptions,
  fn: (home: string) => Promise<T>,
): Promise<{ readonly home: string; readonly kept: boolean; readonly result: T }> {
  assertEnvEvaluationHomeSafe(options.requestedHome);
  const home = options.requestedHome
    ? assertIsolatedScratchHome(options.requestedHome)
    : resolveHomeDirectory(mkdtempSync(join(tmpdir(), "molis-eval-home-")));
  if (options.requestedHome && !existsSync(home)) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
  }

  const previousHome = process.env.MOLIS_WORK_HOME;
  const previousBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_HOME = home;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  resetSecretStoreCache();

  try {
    const result = await fn(home);
    return { home, kept: options.keepHome === true, result };
  } finally {
    resetSecretStoreCache();
    if (previousHome === undefined) delete process.env.MOLIS_WORK_HOME;
    else process.env.MOLIS_WORK_HOME = previousHome;
    if (previousBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = previousBackend;
    if (!options.keepHome) {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

export function redactEvaluationValue<T>(
  value: T,
  redactions: { readonly home: string; readonly secrets?: readonly string[] },
): T {
  const secrets = (redactions.secrets ?? []).filter((item) => item.trim().length >= 4);
  const scrubString = (input: string): string => {
    let next = input.split(redactions.home).join("<isolated-home>");
    for (const secret of secrets) {
      next = next.split(secret).join("[REDACTED_SECRET]");
    }
    return next;
  };
  const visit = (node: unknown): unknown => {
    if (typeof node === "string") return scrubString(node);
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(node)) {
        out[key] = visit(child);
      }
      return out;
    }
    return node;
  };
  return visit(value) as T;
}
