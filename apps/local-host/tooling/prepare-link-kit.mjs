import { readFile, writeFile } from "node:fs/promises";
import { readLinkKit } from "../dist/link-kit/bundle.js";

// No downloads, access to a neighbouring checkout or generated changes to the adopted pin.
const bytes = await readFile(new URL("../../../vendor/link-kit/link-kit.json.gz", import.meta.url));
await readLinkKit(bytes);
await writeFile(new URL("../dist/link-kit/link-kit.json.gz", import.meta.url), bytes);
