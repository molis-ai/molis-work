import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// The two files of `dist/parsers/` are the only ones of the SDK that name packages of others. Here each takes in what it names, so the
// published SDK stands on `contracts` alone and whoever packs a plugin meets no import they have to install or let through.
const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist"), files = ["markdown", "html"].map(name => join(dist, "parsers", `${name}.js`));

/** The sanitizer reads a `style` attribute with a whole CSS toolchain, once one is let through. `/rich-text` lets none through. */
const withoutStyles = { name: "without-styles", setup(builder) {
  builder.onResolve({ filter: /^postcss$/ }, () => ({ path: "postcss", namespace: "without-styles" }));
  builder.onLoad({ filter: /.*/, namespace: "without-styles" }, () => ({ loader: "js", contents: 'exports.parse = () => { throw new Error("No style attribute is let through"); };' }));
} };

const packages = new Map();
for (const file of files) {
  const { outputFiles, metafile } = await build({
    entryPoints: [file], bundle: true, write: false, metafile: true, format: "esm", target: "es2022", charset: "utf8", legalComments: "inline", logLevel: "silent",
    // Neither a page's file nor a Node program's: no part that needs a document or the file system.
    platform: "neutral", mainFields: ["module", "main"], plugins: [withoutStyles],
  });
  for (const input of Object.keys(metafile.inputs)) {
    const at = input.lastIndexOf("node_modules/");
    if (at < 0) continue;
    const [scope, name] = input.slice(at + "node_modules/".length).split("/"), id = scope.startsWith("@") ? `${scope}/${name}` : scope;
    packages.set(id, input.slice(0, at + "node_modules/".length) + id);
  }
  await writeFile(file, outputFiles[0].text);
  // It mapped the two lines the bundle replaced.
  await rm(`${file}.map`, { force: true });
}

// Keep `dist/browser.js` a self-contained zero-import ESM leaf (W1-02) while allowing modular `src/browser/*.ts` sources.
const browserEntry = join(dist, "browser.js");
const browserBundle = await build({
  entryPoints: [browserEntry], bundle: true, write: false, format: "esm", target: "es2022", charset: "utf8", legalComments: "inline", logLevel: "silent",
  platform: "neutral",
});
await writeFile(browserEntry, browserBundle.outputFiles[0].text);
await rm(`${browserEntry}.map`, { force: true });

// Their licences ask to stay with the copy.
const notices = [];
for (const [id, folder] of [...packages].sort(([a], [b]) => a < b ? -1 : 1)) {
  const { version, license } = JSON.parse(await readFile(join(folder, "package.json"), "utf8"));
  const text = await ["LICENSE", "license", "LICENSE.md", "LICENSE.txt", "LICENCE", "license.md"].reduce(
    async (found, name) => await found ?? await readFile(join(folder, name), "utf8").catch(() => null), Promise.resolve(null));
  notices.push(`${id} ${version} (${license})\n\n${(text ?? "").trim()}\n`);
}
await writeFile(join(dist, "parsers", "THIRD-PARTY-NOTICES.txt"), notices.join("\n---\n\n"));
