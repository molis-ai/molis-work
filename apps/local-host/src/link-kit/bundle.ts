import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import adopted from "./adopted.json" with { type: "json" };

const entries = {
  whiteboard: "public/kit/whiteboard/index.html",
  remote: "public/kit/remote/index.html",
  transfer: "public/kit/transfer/index.html",
  meeting: "public/kit/meeting/index.html",
  sdk: "public/sdk/index.js",
  controller: "packages/kit/controller.mjs",
} as const;
// Link's offline image fingerprint fallback. These four modules have no host or networking capability.
const boardHashes = new Set(["sha2", "_md", "_u64", "utils"].map(file => "public/vendor/hashes/" + file + ".js"));
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const decompress = promisify(gunzip);

function check(accepted: unknown): asserts accepted {
  if (!accepted) throw new Error("Link Kit does not match the adopted distribution");
}

export interface LinkKit {
  readonly assets: ReadonlyMap<string, Buffer>;
  readonly boardAssets: ReadonlySet<string>;
  readonly board: string;
  readonly controller: Buffer;
}

/** The same verifier runs when assembling a payload and before loading code from it. The pin belongs to Work. */
export async function readLinkKit(bytes: Buffer, pin = adopted): Promise<LinkKit> {
  check(digest(bytes) === pin.sha256);
  const unpacked = await decompress(bytes, { maxOutputLength: pin.uncompressedBytes });
  check(unpacked.byteLength === pin.uncompressedBytes);
  const { manifest, files } = JSON.parse(unpacked.toString("utf8"));
  check(typeof manifest === "string" && digest(manifest) === pin.manifestSha256);
  const data = JSON.parse(manifest);
  check(manifest === JSON.stringify(data, null, 2) + "\n");
  check(data.name === "molis-link-kit" && data.schemaVersion === 1 && data.protocolVersion === 1
    && data.version === pin.version && data.source.repository === "molis-ai/molis-link"
    && data.source.commit === pin.commit && data.source.modified === pin.modified);
  check(Array.isArray(data.files) && Array.isArray(data.whiteboardAssets) && files && typeof files === "object" && !Array.isArray(files));
  const assets = new Map<string, Buffer>();
  for (const { path, size, sha256 } of data.files) {
    check(typeof path === "string" && !assets.has(path) && Object.hasOwn(files, path) && typeof files[path] === "string");
    check(!path.includes("\\") && path.split("/").every(part => part !== "" && part !== "." && part !== ".."));
    const file = Buffer.from(files[path], "base64");
    check(file.byteLength === size && digest(file) === sha256);
    assets.set(path, file);
  }
  // Match Link's canonical archive, including field order, exact base64 and every byte of the envelope.
  // JSON.parse alone would silently accept duplicate path keys and discard earlier values.
  const canonicalFiles = Object.fromEntries(Array.from(assets, ([path, file]) => [path, file.toString("base64")]));
  check(unpacked.equals(Buffer.from(JSON.stringify({ manifest, files: canonicalFiles }))));
  for (const [key, path] of Object.entries(entries)) check(data.entries[key] === path && assets.has(path));
  const boardAssets = new Set<string>(data.whiteboardAssets);
  check(boardAssets.has(entries.whiteboard) && boardAssets.size === data.whiteboardAssets.length);
  for (const path of boardAssets) {
    check(assets.has(path) && (path.startsWith("public/kit/whiteboard/") || path.startsWith("public/meeting/") || boardHashes.has(path)));
    check(path === entries.whiteboard || path.endsWith(".js") || path.endsWith(".css"));
  }
  return { assets, boardAssets, board: entries.whiteboard, controller: assets.get(entries.controller)! };
}

export async function installedLinkKit() {
  return readLinkKit(await readFile(new URL("./link-kit.json.gz", import.meta.url)));
}
