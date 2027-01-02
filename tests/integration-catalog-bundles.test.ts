import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { registration } from "@molis-ai/molis-work-integration-catalog/registration";
import * as factories from "../plugins/official-integrations/catalog/dist/plugin.js";

/**
 * The service plugins live in one package, and the app build bundles each from its own factory (`factory_export`,
 * scripts/build-builtin-plugins.mjs), so a plugin's bundle is its own service's code and words plus the small shared runtime (129-6):
 * no module of another service's folder (`services/<service>/`: its catalog entry, actions, provider, document reading). Bundled the way
 * the build does (its Manifest beside it only where the factory takes one), whitespace and syntax minified with names kept, each stays under 250 KB and all of them under 6 MB. A factory that
 * reached every service again (a table of all services' entries, actions or words, the SDK's Manifest checks) costs about 1.1 MB a plugin.
 */
const packageDir = fileURLToPath(new URL("../plugins/official-integrations/catalog/", import.meta.url));
const PLUGIN_LIMIT = 250 * 1024;
const PACKAGE_LIMIT = 6 * 1024 * 1024;

async function bundle({ manifest, factory_export }: (typeof registration)[number]) {
  const { outputFiles, metafile } = await build({
    stdin: { contents: `import { ${factory_export} as create } from "./dist/plugin.js";\nexport default create(${(factories as Readonly<Record<string, (...given: unknown[]) => unknown>>)[factory_export]!.length ? JSON.stringify(manifest) : ""});\n`, resolveDir: packageDir, loader: "js" },
    absWorkingDir: packageDir, bundle: true, write: false, metafile: true, logLevel: "silent",
    format: "esm", platform: "node", packages: "bundle", target: "node24", charset: "utf8", minifyWhitespace: true, minifySyntax: true,
  });
  const [inputs] = Object.values(metafile.outputs).map(output => Object.entries(output.inputs).map(([path, { bytesInOutput }]) => ({ path, bytes: bytesInOutput })));
  return { bytes: outputFiles[0]!.contents.byteLength, inputs: inputs! };
}

test("each service plugin bundles only its own service's modules, within the size its package is allowed", async () => {
  let total = 0;
  for (const entry of registration) {
    const service = entry.manifest.ui.locales!.text_prefix!;
    const { bytes, inputs } = await bundle(entry);
    // The package's own modules are `dist/…`; a service's are under `dist/services/<service>/`.
    const foreign = inputs.filter(({ path }) => {
      const [dist, services, folder, file] = path.split("/");
      return dist === "dist" && services === "services" && file !== undefined && folder !== service;
    });
    assert.deepEqual(foreign.map(({ path }) => path), [], `${service} bundles another service's modules`);
    const heaviest = inputs.toSorted((a, b) => b.bytes - a.bytes).slice(0, 5).map(({ path, bytes: size }) => `${path} ${size}`).join(", ");
    assert.ok(bytes < PLUGIN_LIMIT, `${service}: ${bytes} bytes (heaviest: ${heaviest})`);
    total += bytes;
  }
  assert.ok(total < PACKAGE_LIMIT, `the service plugins together: ${total} bytes`);
});
