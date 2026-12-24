import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ObservationSink } from "@molis-ai/molis-work-contracts/services/observation";
import type { LocalSqliteStorage } from "@molis-ai/molis-work-storage";
import type { HostTextRequestOptions } from "./host-complete-text.js";

/** What the models need of the Host that runs them. */
export interface ModelHost {
  /** The provider tables live in the project catalog's file (`projects/catalog.db`), whose owner, version and other tables are the Host's. */
  readonly catalog: {
    /** Refuses a file that is not this product's catalog at its current version. */
    assertCurrent(storage: LocalSqliteStorage, path: string): void;
    /** Makes a new catalog, every owner's tables included. */
    initialize(storage: LocalSqliteStorage): void;
  };
  /** Whether this release may take a model and its key from the environment: development and tests only. */
  allowsEnvironmentCredentials(env: NodeJS.ProcessEnv): boolean;
  /** Where the platform's own models are served, when this installation has a cloud service. */
  cloudEndpoint(): string | undefined;
  /** One platform instruction as the person left it, ready to go with `request`; its use is recorded when the request is sent. */
  instruction(home: string, prompt: OwnedPrompt, request: HostTextRequestOptions): Required<Pick<HostTextRequestOptions, "system" | "beforeDispatch">>;
  /** Where the Home's running observation layer takes the records of model calls, if one is running. */
  observation(home: string): ObservationSink | undefined;
}

let provided: ModelHost | undefined;

/** The Host hands itself over once, when it loads (`apps/local-host/src/model-host.ts`). */
export function provideModelHost(host: ModelHost): void {
  provided = host;
}

export function modelHost(): ModelHost {
  if (!provided) throw new Error("The models have no Host: the Host provides itself when it loads (model-host)");
  return provided;
}
