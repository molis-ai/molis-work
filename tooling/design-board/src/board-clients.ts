import { readFileSync } from "node:fs";

/** The component board's demo behaviour (`src/browser/catalog.ts`): overlay specimens, motion and craft demos, composition menus. Built next to this file. */
export const CATALOG_CLIENT_SCRIPT = readFileSync(new URL("./catalog-client.js", import.meta.url), "utf8").trim();
export const PLUGIN_ROWS_CLIENT_SCRIPT = readFileSync(new URL("./plugin-rows.js", import.meta.url), "utf8").trim();
