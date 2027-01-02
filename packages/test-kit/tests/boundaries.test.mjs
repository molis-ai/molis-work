import assert from "node:assert/strict";
import test from "node:test";

import {
  APP_IMPORT_ALLOWLIST,
  PLUGIN_MODULE_IMPORT_ALLOWLIST,
  PRIVATE_UI_EXEMPT_PLUGINS,
  evaluateImportBoundary,
  extractImportSpecifiers,
  findDependencyCycles,
  unusedLayerExceptions,
} from "@molis-ai/molis-work-test-kit";

function boundaryPackage(name, packagePath, kind, dependencies = [], exportedSubpaths = ["."]) {
  return {
    name,
    path: packagePath,
    kind,
    declaredDependencies: dependencies,
    exportedSubpaths,
  };
}

function violationCodes(observation) {
  return new Set(evaluateImportBoundary(observation).map((item) => item.code));
}

test("rejects an unpublished deep import", () => {
  const target = boundaryPackage("@molis-ai/molis-work-kernel", "packages/kernel", "foundation");
  const importer = boundaryPackage(
    "@molis-ai/molis-work-app-local-host",
    "apps/local-host",
    "app",
    [target.name],
  );

  assert.ok(
    violationCodes({
      importer,
      target,
      specifier: `${target.name}/src/registry.js`,
      sourceFile: "apps/local-host/src/index.ts",
    }).has("deep-import"),
  );
});

test("rejects a Module implementation or Store import from another Module", () => {
  const target = boundaryPackage("@molis-ai/molis-work-module-goals", "modules/goals", "module");
  const importer = boundaryPackage(
    "@molis-ai/molis-work-module-shelf",
    "modules/shelf",
    "module",
    [target.name],
  );

  const codes = violationCodes({
    importer,
    target,
    specifier: `${target.name}/store`,
    sourceFile: "modules/shelf/src/promote.ts",
  });
  assert.ok(codes.has("cross-module-implementation"));
  assert.ok(codes.has("deep-import"));
});

test("rejects imports between Plugin implementations", () => {
  const target = boundaryPackage(
    "@molis-ai/molis-work-plugin-pages",
    "plugins/native/pages",
    "plugin",
  );
  const importer = boundaryPackage(
    "@molis-ai/molis-work-plugin-goals",
    "plugins/native/goals",
    "plugin",
    [target.name],
  );

  assert.ok(
    violationCodes({
      importer,
      target,
      specifier: target.name,
      sourceFile: "plugins/native/goals/src/index.ts",
    }).has("plugin-implementation-import"),
  );
});

test("rejects a Plugin's ./testing entry from production sources: another package's, or the Plugin's own modules", () => {
  const target = boundaryPackage("@molis-ai/molis-work-plugin-pages", "plugins/native/pages", "plugin", [], [".", "./testing"]);
  const importer = boundaryPackage("@molis-ai/molis-work-app-local-host", "apps/local-host", "app", [target.name]);

  assert.ok(
    violationCodes({ importer, target, specifier: `${target.name}/testing`, sourceFile: "apps/local-host/src/index.ts" })
      .has("plugin-testing-entry-import"),
  );
  assert.ok(
    violationCodes({ importer: target, specifier: "./testing.js", sourceFile: "plugins/native/pages/src/index.ts" })
      .has("plugin-testing-entry-import"),
  );
  // The public entry is not the test entry, and a foundation package's own `testing` subpath is another thing.
  assert.ok(!violationCodes({ importer, target, specifier: target.name, sourceFile: "apps/local-host/src/index.ts" }).has("plugin-testing-entry-import"));
  const contracts = boundaryPackage("@molis-ai/molis-work-contracts", "packages/contracts", "foundation", [], ["./platform/testing"]);
  assert.ok(!violationCodes({ importer, target: contracts, specifier: `${contracts.name}/platform/testing`, sourceFile: "apps/local-host/src/index.ts" })
    .has("plugin-testing-entry-import"));
});

test("rejects the Host's ./testing entry from production sources: another package's, or the Host's own modules", () => {
  const target = boundaryPackage("@molis-ai/molis-work-app-local-host", "apps/local-host", "app", [], [".", "./testing"]);
  const importer = boundaryPackage("@molis-ai/molis-work-app-desktop", "apps/desktop", "app", [target.name]);
  const refused = observation => violationCodes(observation).has("host-testing-entry-import");

  assert.ok(refused({ importer, target, specifier: `${target.name}/testing`, sourceFile: "apps/desktop/src/web-host.ts" }));
  assert.ok(refused({ importer: target, specifier: "./testing.js", sourceFile: "apps/local-host/src/index.ts" }));
  assert.ok(refused({ importer: target, specifier: "../testing.js", sourceFile: "apps/local-host/src/assistant/assistant-http.ts" }));
  // The Host's own entry is what production code takes; another package's `./testing` reports `testing-entry-import` rather than `host-testing-entry-import`.
  assert.ok(!refused({ importer, target, specifier: target.name, sourceFile: "apps/desktop/src/web-host.ts" }));
  assert.ok(!refused({ importer: target, specifier: "./index.js", sourceFile: "apps/local-host/src/testing.ts" }));
  const models = boundaryPackage("@molis-ai/molis-work-service-models", "horizontal/models", "horizontal", [], [".", "./testing"]);
  assert.ok(!refused({ importer: target, target: models, specifier: `${models.name}/testing`, sourceFile: "apps/local-host/src/model-host.ts" }));
});

test("rejects any other workspace package's ./testing entry from production sources, while allowing tests/ imports", () => {
  const hostBase = boundaryPackage("@molis-ai/molis-work-host-base", "packages/host-base", "foundation", [], [".", "./testing"]);
  const workbench = boundaryPackage("@molis-ai/molis-work-app-workbench", "apps/workbench", "app", [hostBase.name], [".", "./testing"]);
  const models = boundaryPackage("@molis-ai/molis-work-service-models", "horizontal/models", "horizontal", [hostBase.name], [".", "./testing"]);
  const syncRep = boundaryPackage("@molis-ai/molis-work-module-sync-replication", "modules/sync-replication", "module", [hostBase.name], [".", "./testing"]);
  const localHost = boundaryPackage(
    "@molis-ai/molis-work-app-local-host",
    "apps/local-host",
    "app",
    [hostBase.name, workbench.name, models.name, syncRep.name],
    [".", "./testing"],
  );

  // Package-specifier `./testing` imports from production sources across foundation, app, horizontal, and module packages.
  for (const target of [hostBase, workbench, models, syncRep]) {
    const codes = violationCodes({
      importer: localHost,
      target,
      specifier: `${target.name}/testing`,
      sourceFile: "apps/local-host/src/index.ts",
    });
    assert.deepEqual([...codes], ["testing-entry-import"], target.name);
  }

  // Relative `./testing` imports from a package's own production sources (including a `src/tests/` subdir and `.mjs`/`.ts` forms).
  for (const [pkg, specifier, sourceFile] of [
    [hostBase, "./testing.js", "packages/host-base/src/index.ts"],
    [hostBase, "../testing.js", "packages/host-base/src/sub/helper.ts"],
    [workbench, "./testing.js", "apps/workbench/src/browser/entry.ts"],
    [workbench, "../testing.ts", "apps/workbench/src/tests/fake.ts"],
    [models, "./testing.mjs", "horizontal/models/tooling/check.mjs"],
    [syncRep, "./testing", "modules/sync-replication/src/index.ts"],
  ]) {
    const codes = violationCodes({ importer: pkg, specifier, sourceFile });
    assert.deepEqual([...codes], ["testing-entry-import"], `${sourceFile} -> ${specifier}`);
  }

  // Path traversal attempting to disguise a production file under `tests/` is still refused.
  assert.deepEqual(
    [...violationCodes({
      importer: localHost,
      target: hostBase,
      specifier: `${hostBase.name}/testing`,
      sourceFile: "tests/../apps/local-host/src/index.ts",
    })],
    ["testing-entry-import"],
  );

  // Public entry imports, `src/testing.ts` importing `./index.js`, and non-`./testing` subpaths like `contracts/platform/testing` remain allowed.
  assert.deepEqual(
    evaluateImportBoundary({ importer: localHost, target: hostBase, specifier: hostBase.name, sourceFile: "apps/local-host/src/index.ts" }),
    [],
  );
  assert.deepEqual(
    evaluateImportBoundary({ importer: hostBase, specifier: "./index.js", sourceFile: "packages/host-base/src/testing.ts" }),
    [],
  );
  const contracts = boundaryPackage("@molis-ai/molis-work-contracts", "packages/contracts", "foundation", [], ["./platform/testing"]);
  const importerWithContracts = boundaryPackage("@molis-ai/molis-work-app-local-host", "apps/local-host", "app", [contracts.name]);
  assert.deepEqual(
    evaluateImportBoundary({
      importer: importerWithContracts,
      target: contracts,
      specifier: `${contracts.name}/platform/testing`,
      sourceFile: "apps/local-host/src/index.ts",
    }),
    [],
  );

  // Root `tests/` and package-level `<pkg>/tests/` imports of `./testing` remain allowed.
  for (const [importer, target, specifier, sourceFile] of [
    [localHost, hostBase, `${hostBase.name}/testing`, "tests/system-proxy.test.ts"],
    [localHost, workbench, `${workbench.name}/testing`, "tests/workbench-shell.test.ts"],
    [localHost, models, `${models.name}/testing`, "tests/managed-models-dual-track.test.ts"],
    [localHost, localHost, `${localHost.name}/testing`, "tests/security-invariants-code-intelligence.test.ts"],
    [hostBase, undefined, "../src/testing.js", "packages/host-base/tests/pinned-http.test.ts"],
    [workbench, undefined, "../src/testing.js", "apps/workbench/tests/view.test.ts"],
  ]) {
    assert.deepEqual(
      evaluateImportBoundary({ importer, target, specifier, sourceFile }),
      [],
      `${sourceFile} -> ${specifier}`,
    );
  }
});

test("rejects direct database drivers in Apps", () => {
  const importer = boundaryPackage(
    "@molis-ai/molis-work-app-workbench",
    "apps/workbench",
    "app",
  );

  assert.ok(
    violationCodes({
      importer,
      specifier: "better-sqlite3",
      sourceFile: "apps/workbench/src/write.ts",
    }).has("app-direct-database"),
  );
});

test("rejects imports back into the legacy root implementation", () => {
  const importer = boundaryPackage(
    "@molis-ai/molis-work-app-local-host",
    "apps/local-host",
    "app",
  );

  assert.ok(
    violationCodes({
      importer,
      specifier: "@molis-ai/molis-work/v1/store",
      sourceFile: "apps/local-host/src/index.ts",
    }).has("root-package-import"),
  );
});

test("rejects relative imports that escape a package owner", () => {
  const importer = boundaryPackage(
    "@molis-ai/molis-work-module-goals",
    "modules/goals",
    "module",
  );

  assert.ok(
    violationCodes({
      importer,
      specifier: "../../../src/v1/store.js",
      sourceFile: "modules/goals/src/index.ts",
      relativeCrossOwner: true,
    }).has("relative-cross-owner"),
  );
});

test("allows explicit public Contract subpaths", () => {
  const contracts = boundaryPackage(
    "@molis-ai/molis-work-contracts",
    "packages/contracts",
    "foundation",
    [],
    [".", "./modules/artifacts"],
  );
  const importer = boundaryPackage(
    "@molis-ai/molis-work-module-shelf",
    "modules/shelf",
    "module",
    [contracts.name],
  );

  assert.deepEqual(
    evaluateImportBoundary({
      importer,
      target: contracts,
      specifier: "@molis-ai/molis-work-contracts/modules/artifacts",
      sourceFile: "modules/shelf/src/index.ts",
    }),
    [],
  );
});

test("extracts static, dynamic, re-export, and CommonJS imports", () => {
  const source = `
    import type { Goal } from "@molis-ai/molis-work-contracts/modules/artifacts";
    export { capability } from "@molis-ai/molis-work-kernel";
    const lazy = import("@molis-ai/molis-work-plugin-goals/internal");
    const legacy = require("better-sqlite3");
    // import ignored from "@molis-ai/molis-work-module-shelf";
    const example = 'import ignored from "@molis-ai/molis-work-module-actions"';
  `;

  assert.deepEqual(extractImportSpecifiers(source), [
    "@molis-ai/molis-work-contracts/modules/artifacts",
    "@molis-ai/molis-work-kernel",
    "@molis-ai/molis-work-plugin-goals/internal",
    "better-sqlite3",
  ]);
});

test("reports workspace dependency cycles", () => {
  const graph = new Map([
    ["a", ["b"]],
    ["b", ["c"]],
    ["c", ["a"]],
    ["d", []],
  ]);

  assert.deepEqual(findDependencyCycles(graph), [["a", "b", "c", "a"]]);
});

test("extracts aliases, import options, and template interpolations without string or comment false positives", () => {
  const source = [
    'import GoalAlias from "@scope/default";',
    'import "@scope/side-effect";',
    'import type { Goal as GoalContract } from "@scope/type-alias";',
    'import { Goal as GoalContract, type Feed as FeedContract } from "@scope/alias";',
    'import * as Kernel from "@scope/namespace";',
    'export { Scheduler as SchedulerPort } from "@scope/reexport";',
    'export type { Panel as DesktopPanel } from "@scope/type-reexport";',
    'const withOptions = import("@scope/dynamic-options", { with: { type: "json" } });',
    "const multiline = import(",
    '  "@scope/multiline",',
    '  { with: { type: "json" } },',
    ");",
    "const staticTemplate = import(`@scope/template-static`);",
    "const templateOptions = import(`@scope/template-options`, { with: { type: \"json\" } });",
    'const commented = import(/* import("@scope/inside-comment") */ "@scope/commented-dynamic");',
    'const wrapped = `before ${import("@scope/interpolated")} after ${import("@scope/interpolated-options", options)} tail`;',
    'const nested = `outer ${`inner ${import("@scope/nested")}`} end`;',
    "const hidden = `keep ${",
    '  // import("@scope/comment-in-interpolation")',
    '  import("@scope/after-comment-in-interpolation")',
    "}`;",
    'const required = `x ${require("@scope/required-in-interpolation")}`;',
    "const skipped = import(`${packageName}`);",
    'const text = "import(\'@scope/string\')";',
    'const templateText = `import("@scope/template-text") ${"import(\'@scope/quoted\')"}`;',
    'export const template = `import { definePlugin } from "generated-plugin-sdk";`;',
    'export const prose = "from \\"not-a-module\\"";',
    '// import("@scope/line-comment");',
    '/* import("@scope/block-comment"); */',
    'type Events = import("../platform/storage.js").StorageSpace[];',
    'const concatenated = import("@scope/prefix" + packageName);',
  ].join("\n");

  assert.deepEqual(extractImportSpecifiers(source), [
    "@scope/default",
    "@scope/side-effect",
    "@scope/type-alias",
    "@scope/alias",
    "@scope/namespace",
    "@scope/reexport",
    "@scope/type-reexport",
    "@scope/dynamic-options",
    "@scope/multiline",
    "@scope/template-static",
    "@scope/template-options",
    "@scope/commented-dynamic",
    "@scope/interpolated",
    "@scope/interpolated-options",
    "@scope/nested",
    "@scope/after-comment-in-interpolation",
    "@scope/required-in-interpolation",
    "../platform/storage.js",
  ]);
});

test("rejects Contracts imports of databases, network clients, and implementation packages", () => {
  const contracts = boundaryPackage("@molis-ai/molis-work-contracts", "packages/contracts", "foundation");
  const forbiddenTechnology = [
    "node:sqlite",
    "better-sqlite3",
    "bun:sqlite",
    "undici",
    "undici/api",
    "node:https",
    "http",
    "ws",
  ];
  for (const specifier of forbiddenTechnology) {
    assert.deepEqual(
      [...violationCodes({
        importer: contracts,
        specifier,
        sourceFile: "packages/contracts/src/index.ts",
      })],
      ["contracts-implementation-dependency"],
      specifier,
    );
  }
  for (const specifier of ["node:fs", "node:path", "node:crypto", "node:util"]) {
    assert.deepEqual(
      evaluateImportBoundary({
        importer: contracts,
        specifier,
        sourceFile: "packages/contracts/src/index.ts",
      }),
      [],
      specifier,
    );
  }

  const dynamicDatabase = extractImportSpecifiers("export const open = import('node:sqlite', { with: { type: 'json' } });");
  const interpolatedClient = extractImportSpecifiers('const text = `open ${import("undici")} later`;');
  assert.deepEqual(dynamicDatabase, ["node:sqlite"]);
  assert.deepEqual(interpolatedClient, ["undici"]);
  assert.deepEqual(extractImportSpecifiers('const sample = "import(\'node:sqlite\')";'), []);
  assert.deepEqual(extractImportSpecifiers("// import('undici')\nexport const value = 1;\n"), []);

  const app = boundaryPackage("@molis-ai/molis-work-app-local-host", "apps/local-host", "app");
  const modulePackage = boundaryPackage("@molis-ai/molis-work-module-goals", "modules/goals", "module");
  const plugin = boundaryPackage("@molis-ai/molis-work-plugin-goals", "plugins/native/goals", "plugin");
  const kernel = boundaryPackage("@molis-ai/molis-work-kernel", "packages/kernel", "foundation");
  const horizontal = boundaryPackage("@molis-ai/molis-work-service-scheduler", "horizontal/scheduler", "horizontal");
  for (const target of [app, modulePackage, plugin, kernel, horizontal]) {
    assert.deepEqual(
      [...violationCodes({
        importer: boundaryPackage(contracts.name, contracts.path, contracts.kind, [target.name]),
        target,
        specifier: target.name,
        sourceFile: "packages/contracts/src/index.ts",
      })],
      ["contracts-implementation-dependency"],
      target.name,
    );
  }
});

test("rejects Horizontal and platform imports that point upward", () => {
  const app = boundaryPackage("@molis-ai/molis-work-app-workbench", "apps/workbench", "app");
  const modulePackage = boundaryPackage("@molis-ai/molis-work-module-goals", "modules/goals", "module");
  const plugin = boundaryPackage("@molis-ai/molis-work-plugin-feed", "plugins/native/feed", "plugin");
  const horizontal = boundaryPackage("@molis-ai/molis-work-service-scheduler", "horizontal/scheduler", "horizontal");
  const kernel = boundaryPackage("@molis-ai/molis-work-kernel", "packages/kernel", "foundation");

  for (const target of [app, modulePackage, plugin]) {
    assert.deepEqual(
      [...violationCodes({
        importer: boundaryPackage(horizontal.name, horizontal.path, horizontal.kind, [target.name]),
        target,
        specifier: target.name,
        sourceFile: "horizontal/scheduler/src/index.ts",
      })],
      ["horizontal-reverse-dependency"],
      target.name,
    );
  }
  for (const target of [app, modulePackage, plugin, horizontal]) {
    assert.deepEqual(
      [...violationCodes({
        importer: boundaryPackage(kernel.name, kernel.path, kernel.kind, [target.name]),
        target,
        specifier: target.name,
        sourceFile: "packages/kernel/src/index.ts",
      })],
      ["platform-reverse-dependency"],
      target.name,
    );
  }
});

test("allows Host composition, storage adapters, Contract subpaths, and colocated ports", () => {
  const contracts = boundaryPackage(
    "@molis-ai/molis-work-contracts",
    "packages/contracts",
    "foundation",
    [],
    [".", "./modules/goals", "./modules/artifacts", "./platform/plugin-source-pull", "./services/connector-host", "./platform/app-host", "./platform/kernel"],
  );
  const storage = boundaryPackage("@molis-ai/molis-work-storage", "packages/storage", "foundation");
  const goals = boundaryPackage("@molis-ai/molis-work-module-goals", "modules/goals", "module");
  const kernel = boundaryPackage(
    "@molis-ai/molis-work-kernel",
    "packages/kernel",
    "foundation",
    [contracts.name, storage.name],
  );
  const runtime = boundaryPackage(
    "@molis-ai/molis-work-plugin-runtime",
    "packages/plugin-runtime",
    "foundation",
    [contracts.name],
  );
  const host = boundaryPackage(
    "@molis-ai/molis-work-app-local-host",
    "apps/local-host",
    "app",
    [goals.name],
  );
  const desktop = boundaryPackage(
    "@molis-ai/molis-work-app-desktop",
    "apps/desktop",
    "app",
    [storage.name],
  );
  const scheduler = boundaryPackage(
    "@molis-ai/molis-work-service-scheduler",
    "horizontal/scheduler",
    "horizontal",
    [contracts.name],
  );
  const listener = boundaryPackage(
    "@molis-ai/molis-work-service-search",
    "horizontal/search",
    "horizontal",
    [contracts.name],
  );
  const runtimeHost = boundaryPackage(
    "@molis-ai/molis-work-service-runtime-host",
    "horizontal/runtime-host",
    "horizontal",
    [contracts.name],
  );
  const pages = boundaryPackage("@molis-ai/molis-work-plugin-pages", "plugins/native/pages", "plugin");
  const localHostApp = boundaryPackage("@molis-ai/molis-work-app-local-host", "apps/local-host", "app", [
    "@molis-ai/molis-work-app-workbench",
  ]);
  const workbenchApp = boundaryPackage("@molis-ai/molis-work-app-workbench", "apps/workbench", "app");

  const allowed = [
    {
      importer: storage,
      specifier: "node:sqlite",
      sourceFile: "packages/storage/src/home-sqlite.ts",
    },
    {
      importer: storage,
      specifier: "better-sqlite3",
      sourceFile: "packages/storage/src/sqlite.ts",
    },
    {
      importer: kernel,
      target: storage,
      specifier: storage.name,
      sourceFile: "packages/kernel/src/index.ts",
    },
    {
      importer: kernel,
      target: contracts,
      specifier: "@molis-ai/molis-work-contracts/platform/kernel",
      sourceFile: "packages/kernel/src/index.ts",
    },
    {
      importer: runtime,
      target: contracts,
      specifier: "@molis-ai/molis-work-contracts/modules/artifacts",
      sourceFile: "packages/plugin-runtime/src/wiring.ts",
    },
    {
      importer: host,
      target: goals,
      specifier: goals.name,
      sourceFile: "apps/local-host/src/index.ts",
    },
    {
      importer: desktop,
      target: storage,
      specifier: storage.name,
      sourceFile: "apps/desktop/src/adapters/sqlite-panels.ts",
    },
    {
      importer: desktop,
      specifier: "./adapters/sqlite-panels.js",
      sourceFile: "apps/desktop/src/project-catalog.ts",
    },
    {
      importer: desktop,
      specifier: "undici",
      sourceFile: "apps/desktop/src/shell.ts",
    },
    {
      importer: scheduler,
      target: contracts,
      specifier: "@molis-ai/molis-work-contracts/platform/app-host",
      sourceFile: "horizontal/scheduler/src/index.ts",
    },
    {
      importer: listener,
      target: contracts,
      specifier: "@molis-ai/molis-work-contracts/platform/plugin-source-pull",
      sourceFile: "horizontal/search/src/index.ts",
    },
    {
      importer: listener,
      target: contracts,
      specifier: "@molis-ai/molis-work-contracts/services/connector-host",
      sourceFile: "horizontal/search/src/index.ts",
    },
    {
      importer: runtimeHost,
      specifier: "./adapters/terminal-pty.js",
      sourceFile: "horizontal/runtime-host/src/index.ts",
    },
    {
      importer: runtimeHost,
      specifier: "node:fs",
      sourceFile: "horizontal/runtime-host/src/adapters/terminal-pty.ts",
    },
    {
      importer: runtimeHost,
      specifier: "node-pty",
      sourceFile: "horizontal/runtime-host/src/adapters/terminal-pty.ts",
    },
    {
      importer: pages,
      specifier: "node:sqlite",
      sourceFile: "plugins/native/pages/src/store.ts",
    },
    {
      importer: goals,
      specifier: "better-sqlite3",
      sourceFile: "modules/goals/src/planning/personal-methods.ts",
    },
    // A listed layer exception (APP_IMPORT_ALLOWLIST): a debt that exists today.
    {
      importer: localHostApp,
      target: workbenchApp,
      specifier: workbenchApp.name,
      sourceFile: "apps/local-host/src/web-server.ts",
    },
  ];

  for (const observation of allowed) {
    assert.deepEqual(evaluateImportBoundary(observation), [], observation.specifier);
  }
});

const layerPackages = () => ({
  contracts: boundaryPackage("@molis-ai/molis-work-contracts", "packages/contracts", "foundation"),
  app: boundaryPackage("@molis-ai/molis-work-app-workbench", "apps/workbench", "app"),
  modulePackage: boundaryPackage("@molis-ai/molis-work-module-goals", "modules/goals", "module"),
  otherModule: boundaryPackage("@molis-ai/molis-work-module-artifacts", "modules/artifacts", "module"),
  nativePlugin: boundaryPackage("@molis-ai/molis-work-plugin-feed", "plugins/native/feed", "plugin"),
  integration: boundaryPackage("@molis-ai/molis-work-integration-catalog", "plugins/official-integrations/catalog", "plugin"),
  horizontal: boundaryPackage("@molis-ai/molis-work-service-scheduler", "horizontal/scheduler", "horizontal"),
  kernel: boundaryPackage("@molis-ai/molis-work-kernel", "packages/kernel", "foundation"),
  sdk: boundaryPackage("@molis-ai/molis-work-plugin-sdk", "packages/plugin-sdk", "foundation"),
});

test("rejects a Module importing a Horizontal Service, an App or a Plugin", () => {
  const { app, modulePackage, nativePlugin, integration, horizontal, kernel, contracts, otherModule } = layerPackages();
  for (const target of [app, nativePlugin, integration, horizontal]) {
    assert.deepEqual(
      [...violationCodes({
        importer: boundaryPackage(modulePackage.name, modulePackage.path, modulePackage.kind, [target.name]),
        target,
        specifier: target.name,
        sourceFile: "modules/goals/src/index.ts",
      })],
      ["module-upward-dependency"],
      target.name,
    );
  }
  // The same rule covers a manifest dependency, which check-package-boundaries.mjs feeds through the same function.
  const declared = evaluateImportBoundary({
    importer: boundaryPackage(modulePackage.name, modulePackage.path, modulePackage.kind, [horizontal.name]),
    target: horizontal,
    specifier: horizontal.name,
    sourceFile: "modules/goals/package.json",
  });
  assert.deepEqual(declared.map((item) => item.code), ["module-upward-dependency"]);
  // Not this rule: platform packages stay legal, and another Module has its own, older rule.
  for (const target of [kernel, contracts]) {
    assert.ok(!violationCodes({
      importer: boundaryPackage(modulePackage.name, modulePackage.path, modulePackage.kind, [target.name]),
      target,
      specifier: target.name,
      sourceFile: "modules/goals/src/index.ts",
    }).has("module-upward-dependency"), target.name);
  }
  assert.ok(violationCodes({
    importer: boundaryPackage(modulePackage.name, modulePackage.path, modulePackage.kind, [otherModule.name]),
    target: otherModule,
    specifier: otherModule.name,
    sourceFile: "modules/goals/src/index.ts",
  }).has("cross-module-implementation"));
});

test("rejects a Plugin importing an App, a Horizontal Service or a Module, except the listed Shelf import", () => {
  const { app, modulePackage, nativePlugin, integration, horizontal, sdk, kernel } = layerPackages();
  // Local collaboration (identity, devices, continuity and the chat domain) is a business package, so it counts as a Module here.
  const serverModule = boundaryPackage("@molis-ai/molis-work-module-local-collab", "modules/local-collab", "module");
  for (const importerBase of [nativePlugin, integration]) {
    for (const target of [app, modulePackage, horizontal, serverModule]) {
      assert.ok(
        violationCodes({
          importer: boundaryPackage(importerBase.name, importerBase.path, importerBase.kind, [target.name]),
          target,
          specifier: target.name,
          sourceFile: `${importerBase.path}/src/index.ts`,
        }).has("plugin-upward-dependency"),
        `${importerBase.name} -> ${target.name}`,
      );
    }
    for (const target of [sdk, kernel]) {
      assert.deepEqual(
        evaluateImportBoundary({
          importer: boundaryPackage(importerBase.name, importerBase.path, importerBase.kind, [target.name]),
          target,
          specifier: target.name,
          sourceFile: `${importerBase.path}/src/index.ts`,
        }),
        [],
        `${importerBase.name} -> ${target.name}`,
      );
    }
  }
  // The Goals plugin declared the Goals Module without importing it; the decision is that it declares nothing upward.
  const goalsPlugin = boundaryPackage("@molis-ai/molis-work-plugin-goals", "plugins/native/goals", "plugin", [modulePackage.name]);
  assert.ok(violationCodes({
    importer: goalsPlugin,
    target: modulePackage,
    specifier: modulePackage.name,
    sourceFile: "plugins/native/goals/package.json",
  }).has("plugin-upward-dependency"));
  // Nothing is listed since Shelf became a platform part (44B): a plugin importing the Shelf Module is rejected like any other.
  const shelfModule = boundaryPackage("@molis-ai/molis-work-module-shelf", "modules/shelf", "module");
  const imagesPlugin = boundaryPackage("@molis-ai/molis-work-plugin-images", "plugins/native/images", "plugin", [shelfModule.name]);
  assert.ok(violationCodes({ importer: imagesPlugin, target: shelfModule, specifier: shelfModule.name, sourceFile: "plugins/native/images/src/index.ts" }).has("plugin-upward-dependency"));
});

test("rejects an App importing another App unless the edge is listed", () => {
  const apps = Object.fromEntries(["desktop", "local-host", "cli", "mcp", "workbench", "server"].map((name) => [name,
    boundaryPackage(`@molis-ai/molis-work-app-${name}`, `apps/${name}`, "app")]));
  const root = boundaryPackage("@molis-ai/molis-work", ".", "app");
  const edge = (from, to) => violationCodes({
    importer: boundaryPackage(from.name, from.path, from.kind, [to.name]),
    target: to,
    specifier: to.name,
    sourceFile: `${from.path}/src/index.ts`,
  });
  for (const [from, to] of [[apps.workbench, apps.cli], [apps.cli, apps["local-host"]], [apps.mcp, apps.workbench], [apps["local-host"], apps.desktop], [apps.desktop, apps.server], [root, apps.workbench], [root, apps.cli]]) {
    assert.ok(edge(from, to).has("app-dependency-not-allowed"), `${from.name} -> ${to.name}`);
  }
  for (const entry of APP_IMPORT_ALLOWLIST) {
    const [from, to] = entry.split(" -> ");
    const importer = from === root.path ? root : Object.values(apps).find((item) => item.path === from);
    const target = Object.values(apps).find((item) => item.path === to);
    assert.ok(importer && target, entry);
    assert.deepEqual(edge(importer, target), new Set(), entry);
  }
  // Only App → App is covered: an App may use any Module, Horizontal Service, Plugin or platform package it declares.
  const { modulePackage, horizontal, nativePlugin, kernel } = layerPackages();
  for (const target of [modulePackage, horizontal, nativePlugin, kernel]) {
    assert.ok(!edge(apps["local-host"], target).has("app-dependency-not-allowed"), target.name);
  }
});

test("the layer exceptions are exactly the edges that exist today", () => {
  // A change here is a decision that shows up in review: the lists only shrink as the debts are paid. Keyed by package path.
  assert.deepEqual([...PLUGIN_MODULE_IMPORT_ALLOWLIST], []);
  assert.deepEqual([...APP_IMPORT_ALLOWLIST], [
    ". -> apps/desktop",
    ". -> apps/local-host",
    ". -> apps/mcp",
    "apps/desktop -> apps/local-host",
    "apps/local-host -> apps/mcp",
    "apps/local-host -> apps/workbench",
  ]);
});

test("a listed layer exception that no import or dependency uses is reported, so the lists cannot keep dead edges", () => {
  const listed = [...APP_IMPORT_ALLOWLIST, ...PLUGIN_MODULE_IMPORT_ALLOWLIST];
  assert.deepEqual(unusedLayerExceptions(listed), []);
  // Edges the repository has beyond the lists are judged by the layer rules, not here.
  assert.deepEqual(unusedLayerExceptions([...listed, "apps/cli -> apps/mcp", "plugins/native/goals -> modules/goals"]), []);
  // Each entry is needed on its own: an edge the repository stopped using is named, and nothing else.
  for (const entry of listed) {
    assert.deepEqual(unusedLayerExceptions(listed.filter((edge) => edge !== entry)), [entry], entry);
  }
  assert.deepEqual(unusedLayerExceptions([]), listed);
  // Any iterable of observed edges works (the checker passes sets).
  assert.ok(!unusedLayerExceptions(new Set([". -> apps/desktop"])).includes(". -> apps/desktop"));
});

// The Plugin SDK is what an author installs next to the contracts. Anything else it depends on would be missing on the author's
// machine (it broke once: the SDK re-exported the private Kernel's lifetime helper, and the packed sample could not install), so
// the SDK may depend on the contracts only. The same rule runs on declared dependencies in package.json
// (scripts/check-package-boundaries.mjs evaluates those edges too).
const sdkImporting = (target, specifier = target.name) => {
  const { sdk } = layerPackages();
  return {
    importer: boundaryPackage(sdk.name, sdk.path, sdk.kind, [target.name]),
    target,
    specifier,
    sourceFile: "packages/plugin-sdk/src/index.ts",
  };
};

test("rejects the Plugin SDK importing the Kernel", () => {
  const { kernel } = layerPackages();
  assert.ok(violationCodes(sdkImporting(kernel)).has("public-sdk-private-dependency"));
});

test("rejects the Plugin SDK importing Plugin Runtime", () => {
  const runtime = boundaryPackage("@molis-ai/molis-work-plugin-runtime", "packages/plugin-runtime", "foundation");
  assert.ok(violationCodes(sdkImporting(runtime)).has("public-sdk-private-dependency"));
});

test("rejects the Plugin SDK importing the Local Host, whichever other rule also applies", () => {
  const localHost = boundaryPackage("@molis-ai/molis-work-app-local-host", "apps/local-host", "app");
  const codes = violationCodes(sdkImporting(localHost));
  assert.ok(codes.has("public-sdk-private-dependency"));
  assert.ok(codes.has("platform-reverse-dependency"));
});

test("allows the Plugin SDK importing the contracts through a subpath", () => {
  const contracts = boundaryPackage("@molis-ai/molis-work-contracts", "packages/contracts", "foundation", [], [".", "./platform/plugin"]);
  assert.deepEqual(evaluateImportBoundary(sdkImporting(contracts, `${contracts.name}/platform/plugin`)), []);
  // Only the SDK is held to this: the Kernel and Plugin Runtime depend on the SDK and on each other's lower layers freely.
  const { sdk, kernel } = layerPackages();
  const kernelImportingSdk = { importer: boundaryPackage(kernel.name, kernel.path, kernel.kind, [sdk.name]), target: sdk, specifier: sdk.name, sourceFile: "packages/kernel/src/action-service.ts" };
  assert.deepEqual(evaluateImportBoundary(kernelImportingSdk), []);
});

// RAC-549 RAC-550
test("rejects a Plugin importing a private UI package, and lets only Plugin Studio keep it", () => {
  const designSystem = boundaryPackage("@molis-ai/molis-work-design-system", "packages/design-system", "foundation");
  const importing = (path, name, target = designSystem) => ({
    importer: boundaryPackage(name, path, "plugin", [target.name]),
    target,
    specifier: target.name,
    sourceFile: `${path}/src/ui.ts`,
  });
  assert.ok(violationCodes(importing("plugins/native/diff", "@molis-ai/molis-work-plugin-diff")).has("plugin-private-ui-dependency"));
  for (const other of [
    boundaryPackage("@molis-ai/molis-work-ui-host", "packages/ui-host", "foundation"),
  ]) {
    assert.ok(violationCodes(importing("plugins/native/diff", "@molis-ai/molis-work-plugin-diff", other)).has("plugin-private-ui-dependency"), other.name);
  }
  assert.deepEqual(PRIVATE_UI_EXEMPT_PLUGINS, ["horizontal/plugin-studio"]);
  assert.ok(!violationCodes(importing("horizontal/plugin-studio", "@molis-ai/molis-work-plugin-studio")).has("plugin-private-ui-dependency"));
  // The service catalog is held to it too, and an App or the design system's own users are not.
  const integration = { ...importing("plugins/official-integrations/catalog", "@molis-ai/molis-work-integration-catalog"), importer: boundaryPackage("@molis-ai/molis-work-integration-catalog", "plugins/official-integrations/catalog", "plugin", [designSystem.name]) };
  assert.ok(violationCodes(integration).has("plugin-private-ui-dependency"));
  const workbench = { importer: boundaryPackage("@molis-ai/molis-work-app-workbench", "apps/workbench", "app", [designSystem.name]), target: designSystem, specifier: designSystem.name, sourceFile: "apps/workbench/src/renderer.ts" };
  assert.ok(!violationCodes(workbench).has("plugin-private-ui-dependency"));
});

test("F-cf3-01 extracts imports and re-exports after regex literals with quotes without false positives inside regexes", () => {
  const source = [
    'const attr = /\\bdata-directory-panel\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))/g;',
    "const oddQuote = /'/g;",
    "const ratio = total / count / 2;",
    'const fake = /import x from "@scope\\/inside-regex"/;',
    'const fakeInClass = /import x from "@scope[/]inside-class"/;',
    "if (flag) /'/.test(text);",
    'export { renderProjectHome } from "./project-home.js";',
    'import { forbidden } from "@scope/after-regex";',
  ].join("\n");

  assert.deepEqual(extractImportSpecifiers(source), [
    "./project-home.js",
    "@scope/after-regex",
  ]);
});

test("rejects @prologue/sdk imports outside horizontal/agent-host", () => {
  const agentHost = boundaryPackage("@molis-ai/molis-work-service-agent-host", "horizontal/agent-host", "horizontal");
  const localHost = boundaryPackage("@molis-ai/molis-work-app-local-host", "apps/local-host", "app");
  const plugin = boundaryPackage("@molis-ai/molis-work-plugin-coding", "plugins/native/coding", "plugin");
  const otherHorizontal = boundaryPackage("@molis-ai/molis-work-service-memory", "horizontal/memory", "horizontal");

  assert.deepEqual(
    evaluateImportBoundary({ importer: agentHost, specifier: "@prologue/sdk", sourceFile: "horizontal/agent-host/src/index.ts" }),
    [],
  );
  assert.deepEqual(
    evaluateImportBoundary({ importer: agentHost, specifier: "@prologue/sdk/node", sourceFile: "horizontal/agent-host/src/index.ts" }),
    [],
  );
  for (const importer of [localHost, plugin, otherHorizontal]) {
    for (const specifier of ["@prologue/sdk", "@prologue/sdk/node"]) {
      assert.ok(
        violationCodes({ importer, specifier, sourceFile: `${importer.path}/src/index.ts` }).has("prologue-sdk-outside-agent-host"),
        `${importer.path} importing ${specifier}`,
      );
    }
  }
});
