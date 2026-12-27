import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { homeIntegrationRegistry, DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import type { IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { accountSourceRecord } from "./feed-account-source.js";
import { createLocalFeedApplication, createLocalFeedConnectorSync, seedLocalFeedSourceAccount } from "./feed-library.js";

/** An isolated Home; reopening keeps real Listener, Signals and Feed progress. */
export async function withIntegrationHome(run: (home: {
  directory: string;
  store: () => LocalProjectDatabase;
  reopen: () => void;
  /** Pulls through `port`, or without one through the product's own plugins and the Host's account requests. */
  chain: (port?: IntegrationProviderPort) => ReturnType<typeof integrationChain>;
}) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "integration-progress-"));
  const previous = [process.env.MOLIS_WORK_HOME, process.env.MOLIS_WORK_SECRET_BACKEND, process.env.NODE_ENV];
  const path = join(directory, "project.sqlite");
  let host: MolisWorkLocalHost | undefined;
  let store: LocalProjectDatabase | undefined;
  try {
    process.env.MOLIS_WORK_HOME = directory;
    process.env.MOLIS_WORK_SECRET_BACKEND = "file";
    process.env.NODE_ENV = "test";
    resetSecretStoreCache();
    host = new MolisWorkLocalHost({ homeDirectory: directory, completeText: null });
    host.configurePersonalPlanning(directory, withMolisWorkProjectCatalog);
    await homeIntegrationRegistry(directory);
    seedDemoBoard(path);
    store = new LocalProjectDatabase(path);
    await run({ directory, store: () => store!, reopen() { store!.close(); store = new LocalProjectDatabase(path); },
      chain: port => integrationChain(store!, port, directory) });
  } finally {
    await host?.close();
    store?.close(); resetSecretStoreCache();
    ["MOLIS_WORK_HOME", "MOLIS_WORK_SECRET_BACKEND", "NODE_ENV"].forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index];
    });
    rmSync(directory, { recursive: true, force: true });
  }
}

function integrationChain(store: LocalProjectDatabase, port: IntegrationProviderPort | undefined, directory: string) {
  const feed = createLocalFeedApplication(store.db);
  const sync = createLocalFeedConnectorSync(store.db, DEMO_PROJECT_ID, directory, port && (() => port), feed);
  return { feed, sync, source(kind: "gmail" | "github") {
    const source = feed.sources.upsert(accountSourceRecord(kind, { status: "active" }));
    seedLocalFeedSourceAccount(directory, source);
    return source;
  } };
}
