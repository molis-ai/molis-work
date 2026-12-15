import { readFileSync } from "node:fs";
export { exactParameterView } from "./browser/settings/exact-parameters.js";

// The Assistant permission dialog still embeds the factory and supplies its own element builder.
export const AUTHORIZATION_SCOPE_LISTS = readFileSync(new URL("../dist/authorization-scope.js", import.meta.url), "utf8").trim();
