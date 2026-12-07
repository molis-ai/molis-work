// Minimal non-overlap re-export kept only while `connector-authorization-commit.ts` (lane-p) and `installed-plugin-host.ts` (lane-x-t2)
// are in flight; all logic moved to `integration-registry.ts` (Wave B2).
export { homeIntegrationRegistry } from "./integration-registry.js";
