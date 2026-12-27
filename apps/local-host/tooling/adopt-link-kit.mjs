// Run only after the source owner has supplied the digest of the reviewed bundle independently.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { readLinkKit } from "../src/link-kit/bundle.ts";

const [source, sha256] = process.argv.slice(2);
const digest = data => createHash("sha256").update(data).digest("hex");
if (!source || !sha256) throw new Error("Usage: adopt-link-kit.mjs <path to link-kit.json.gz> <reviewed archive sha256>");
const bytes = await readFile(source);
if (digest(bytes) !== sha256) throw new Error("Unrecognized Link Kit archive");
const plain = gunzipSync(bytes, { maxOutputLength: 32 * 1024 * 1024 });
const { manifest } = JSON.parse(plain.toString("utf8"));
const { version, source: { commit, modified } } = JSON.parse(manifest);
if (!/^0\.1\.0-dev\.[0-9a-f]{12}$/.test(version) || !/^[0-9a-f]{40}$/.test(commit) || typeof modified !== "boolean") throw new Error("Unrecognized Link development build");
const pin = { version, commit, modified, sha256, manifestSha256: digest(manifest), uncompressedBytes: plain.length };
await readLinkKit(bytes, pin);
await writeFile(new URL("../../../vendor/link-kit/link-kit.json.gz", import.meta.url), bytes);
await writeFile(new URL("../src/link-kit/adopted.json", import.meta.url), JSON.stringify(pin, null, 2) + "\n");
process.stdout.write("Adopted Link Kit " + version + (modified ? " from a modified source tree" : "") + "\n");
