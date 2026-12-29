// The picker only needs to know which files it may read and how many bytes.
// Derive those limits from the very same catalog and checks as the host.
import { writeFileSync } from "node:fs";
import { materialFileRules, materialFormats } from "@molis-ai/molis-work-contracts/services/materials";
import { fileType, ignoredPath } from "../dist/types.js";

const limits = {};
for (const format of materialFormats) {
  for (const ext of format.extensions) {
    const type = fileType("file" + ext);
    if (type) limits[ext] = type.limit;
  }
}
const skip = [...new Set(materialFileRules.directories.flatMap(group => group.names))].filter(name => !name.startsWith(".") && ignoredPath(name));
writeFileSync(new URL("../dist/picker.mjs", import.meta.url),
  `export const COGNIA_PICKER = ${JSON.stringify({ limits, skip })};\n`);
