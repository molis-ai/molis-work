// What the Host provides to `@molis-ai/molis-work-host-base` when its modules load, which the Host's package entry does: the
// Workbench's words and languages (`apps/local-host/src/ui-text-provider.ts`, `providePlatformText`) and the facts about the
// running process (`apps/local-host/src/product-home.ts`, `provideHostProcess`); and what it provides to the service connections (`horizontal/connectors`,
// `apps/local-host/src/connector-host.ts`, `provideConnectorHost`) and to the models (`horizontal/models`, `apps/local-host/src/model-host.ts`,
// `provideModelHost`). A test that imports Host modules one by one,
// or a package split out of the Host (`horizontal/browser`, `horizontal/computer` and the others of 62-4B-2), not through the
// Host's entry, loads them here so error wording, the request's language and the process facts are the Host's. A test that
// runs the Host from its source imports `host-provisions-source.ts` instead.
import "../../apps/local-host/dist/ui-text-provider.js";
import "../../apps/local-host/dist/product-home.js";
import "../../apps/local-host/dist/connector-host.js";
import "../../apps/local-host/dist/model-host.js";
