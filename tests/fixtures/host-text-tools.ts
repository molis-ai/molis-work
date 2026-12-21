// The Host provides the Workbench's words and languages to `@molis-ai/molis-work-host-base` when its text tools load
// (`apps/local-host/src/ui-text-provider.ts`), which the Host's package entry does. A test that imports Host modules one by one,
// not through the entry, loads them here so error wording and the request's language read the same words. A test that runs the
// Host from its source imports `host-text-tools-source.ts` instead.
import "../../apps/local-host/dist/ui-text-provider.js";
