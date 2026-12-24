import { provideModelHost } from "@molis-ai/molis-work-service-models";
import { allowsEnvironmentModelCredentials } from "./active-release-profile.js";
import { platformPrompt, promptRequest } from "./agent-definitions/instructions.js";
import { assertCurrentCatalog, assertOwnedCatalog, initializeCatalog } from "./catalog-schema.js";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import { liveObservation } from "./observation-live.js";

/** The one place the models are given what they need of the Host. The Host's entry loads it before anything asks for a model. */
provideModelHost({
  catalog: {
    assertCurrent(storage, path) {
      assertOwnedCatalog(storage, path);
      assertCurrentCatalog(storage, path);
    },
    initialize: storage => initializeCatalog(storage),
  },
  allowsEnvironmentCredentials: allowsEnvironmentModelCredentials,
  cloudEndpoint: () => cloudServiceEndpoint()?.endpoint,
  instruction: (home, prompt, request) => promptRequest(platformPrompt(home, prompt, ""), request),
  observation: home => liveObservation(home)?.sink("agent"),
});
