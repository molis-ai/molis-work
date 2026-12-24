import "./own-home.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mock, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { createNodeRuntime } from "@molis-ai/molis-work-service-agent-host/testing";

export type ObservedSdk = Awaited<ReturnType<typeof createNodeRuntime>>;
type SdkConfig = { config: { tool: { maxTimeoutMs: number } } };
const preload = `--import=${import.meta.url}`;
const observing = process.execArgv.includes(preload);
let runtime: ObservedSdk;
let maxToolTimeout: number | undefined;

// Observe the public SDK calls in this test's own process, before Agent Host imports the factory.
if (observing) {
  const sdkPath = createRequire(import.meta.resolve("@molis-ai/molis-work-service-agent-host")).resolve("@prologue/sdk");
  const sdk = await import(sdkPath);
  async function createRuntime(options: SdkConfig) {
    const actual = await sdk.createRuntime(maxToolTimeout === undefined ? options : {
      ...options, config: { ...options.config, tool: { ...options.config.tool, maxTimeoutMs: maxToolTimeout } },
    });
    // The SDK freezes its public ports. Give the observed process its own replaceable stage method.
    runtime = Object.create(actual, { resources: { value: { ...actual.resources } } });
    return runtime;
  }
  const replacement = { cache: true, exports: { ...sdk, createRuntime } };
  mock.module(sdkPath, replacement);
}

/** Node enables dependency mocks per process. Run just this case with the SDK factory observed. That process is no test runner's child, so it needs the Home named here. */
export async function withObservedSdk(t: TestContext, file: string, check: (sdk: () => ObservedSdk) => Promise<void>, timeout?: number) {
  if (observing) {
    maxToolTimeout = timeout;
    return check(() => runtime);
  }
  const name = t.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ["--experimental-test-module-mocks", "--import=tsx", preload,
      "--test", "--test-isolation=none", "--test-reporter=tap", `--test-name-pattern=^${name}$`, fileURLToPath(file)], { env: { ...env, NODE_ENV: "test" }, signal: t.signal });
    assert.match(stdout, /^# pass 1$/m, "the selected case must run in the SDK process");
  } catch (error) {
    const failure = error as Error & { stdout?: string; stderr?: string };
    if (failure.stdout || failure.stderr) throw new Error([failure.stdout, failure.stderr].filter(Boolean).join("\n"), { cause: error });
    throw error;
  }
}
