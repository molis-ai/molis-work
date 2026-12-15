import { readFileSync } from "node:fs";
export const SIDE_FILE_SOURCES_CLIENT_SCRIPT = readFileSync(new URL("../dist/readSideFileSources.js", import.meta.url), "utf8");
