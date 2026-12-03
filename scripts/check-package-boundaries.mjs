import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { sqliteDriverFindings } from "./gates/project-sqlite-driver.mjs";
import { checkArtifactsPlatformUi } from "./gates/artifacts-platform-ui.mjs";
import { actionContractCycleProblems } from "./gates/action-contract-cycle.mjs";
import { checkPlatformNoPluginPackageImports } from "./gates/platform-plugin-imports.mjs";
import { checkPluginBuiltinImports } from "./gates/plugin-builtin-imports.mjs";
import { checkPluginPackageIntegrity } from "./gates/plugin-package-integrity.mjs";

import {
  evaluateImportBoundary,
  extractImportSpecifiers,
  findDependencyCycles,
  unusedLayerExceptions,
} from "@molis-ai/molis-work-test-kit";

import { isMainScript } from "./script-paths.mjs";
import { checkWorkspacePackages, REGISTERED_PLUGINS, WORKSPACE_PACKAGES } from "./workspace-packages.mjs";

const SOURCE_EXTENSIONS = new Set([".cjs", ".js", ".jsx", ".mjs", ".ts", ".tsx"]);

const WEB_DISPATCH_FILES = [
  "apps/local-host/src/web-request.ts",
  "apps/local-host/src/web-route-table.ts",
  "apps/local-host/src/web-catalog-index-routes.ts",
  "apps/local-host/src/web-project-context.ts",
  "apps/local-host/src/web-project-platform-routes.ts",
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function filesUnder(directory, predicate) {
  if (!fs.existsSync(directory)) return [];
  const result = [];
  for (const name of fs.readdirSync(directory)) {
    if (name === "dist" || name === "node_modules") continue;
    const child = path.join(directory, name);
    const stat = fs.lstatSync(child);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) result.push(...filesUnder(child, predicate));
    else if (predicate(child)) result.push(child);
  }
  return result;
}

function isWithin(candidate, directory) {
  const relative = path.relative(directory, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function exportedSubpaths(manifest) {
  if (typeof manifest.exports === "string") return ["."];
  return Object.keys(manifest.exports ?? {});
}

function packageInfos(repositoryRoot) {
  return WORKSPACE_PACKAGES.map((item) => {
    const manifest = readJson(path.join(repositoryRoot, item.path, "package.json"));
    return {
      name: item.name,
      path: item.path,
      kind: item.kind,
      exportedSubpaths: exportedSubpaths(manifest),
      declaredDependencies: Object.keys(manifest.dependencies ?? {}),
      root: path.join(repositoryRoot, item.path),
      manifest,
    };
  });
}

function targetForSpecifier(specifier, packages) {
  return packages.find((item) => specifier === item.name || specifier.startsWith(`${item.name}/`));
}

function ownerForPath(candidate, packages) {
  return packages.find((item) => isWithin(candidate, item.root));
}

function formatViolation(violation) {
  return `${violation.sourceFile}: [${violation.code}] ${violation.message} (${violation.specifier})`;
}

function checkSourceImports(repositoryRoot, packages) {
  const errors = [];
  const edges = new Set();
  let sourceFileCount = 0;
  let importCount = 0;

  const productDirectories = ["apps/desktop/launchers"];
  const productManifest = readJson(path.join(repositoryRoot, "package.json"));
  const product = {
    name: productManifest.name, path: ".", root: repositoryRoot, kind: "app",
    declaredDependencies: Object.keys(productManifest.dependencies ?? {}),
  };
  for (const importer of [...packages, product]) {
    const directories = importer === product ? productDirectories : ["src", "tooling", "bin"];
    const sourceFiles = directories.flatMap(directory => filesUnder(path.join(importer.root, directory), (filePath) =>
      SOURCE_EXTENSIONS.has(path.extname(filePath)),
    ));
    sourceFileCount += sourceFiles.length;

    for (const sourceFile of sourceFiles) {
      const relativeSource = path.relative(repositoryRoot, sourceFile);
      const source = fs.readFileSync(sourceFile, "utf8");
      for (const specifier of extractImportSpecifiers(source)) {
        importCount += 1;
        let target = targetForSpecifier(specifier, packages);
        let relativeCrossOwner = false;

        if (specifier.startsWith(".")) {
          const resolvedTarget = path.resolve(path.dirname(sourceFile), specifier);
          const relativeOwner = importer === product && productDirectories.some(directory =>
            isWithin(resolvedTarget, path.join(repositoryRoot, directory)))
            ? product : ownerForPath(resolvedTarget, packages);
          if (relativeOwner && relativeOwner.name !== importer.name) target = relativeOwner;
          relativeCrossOwner = !isWithin(resolvedTarget, importer.root);
        }
        if (target && target.path !== importer.path) edges.add(`${importer.path} -> ${target.path}`);

        for (const violation of evaluateImportBoundary({
          importer,
          target,
          specifier,
          sourceFile: relativeSource,
          relativeCrossOwner,
        })) {
          errors.push(formatViolation(violation));
        }
      }
    }
  }

  for (const { file, text } of sqliteDriverFindings(repositoryRoot)) errors.push(`${file}: ${text}`);
  return { errors, edges, importCount, sourceFileCount };
}

function checkDependencyGraph(packages) {
  const errors = [];
  const edges = new Set();
  const packageNames = new Set(packages.map((item) => item.name));
  const graph = new Map();

  for (const importer of packages) {
    const workspaceDependencies = importer.declaredDependencies.filter((name) => packageNames.has(name));
    graph.set(importer.name, workspaceDependencies);
    for (const dependency of importer.declaredDependencies) {
      const target = packages.find((item) => item.name === dependency);
      if (target) edges.add(`${importer.path} -> ${target.path}`);
      for (const violation of evaluateImportBoundary({
        importer,
        target,
        specifier: dependency,
        sourceFile: `${importer.path}/package.json`,
      })) {
        // A manifest declares the npm package; source code must still select an
        // explicit exported Contract subpath.
        if (violation.code === "contracts-root-import") continue;
        errors.push(formatViolation(violation));
      }
    }
  }

  for (const cycle of findDependencyCycles(graph)) {
    errors.push(`[workspace-dependency-cycle] ${cycle.join(" -> ")}`);
  }
  return { errors, edges, edgeCount: [...graph.values()].reduce((total, targets) => total + targets.length, 0) };
}

/**
 * APP_IMPORT_ALLOWLIST and PLUGIN_MODULE_IMPORT_ALLOWLIST (packages/test-kit/src/boundaries.ts) only ever shrink: an entry that
 * no import and no manifest dependency uses any more has to leave the list, or the edge could come back without a decision.
 */
function checkLayerExceptionsInUse(...observed) {
  return unusedLayerExceptions(observed.flatMap((edges) => [...edges])).map((edge) =>
    `[layer-exception-unused] "${edge}" is allowed in packages/test-kit/src/boundaries.ts but no import or declared dependency has that edge; remove it from the list and from the pinned list in packages/test-kit/tests/boundaries.test.mjs`);
}

/** The old root `src/` left the product (PACKAGE-BOUNDARIES.md); nothing may bring it back. */
function checkNoRootSource(repositoryRoot) {
  return fs.existsSync(path.join(repositoryRoot, "src")) ? ["root src/ is retired; put code in a workspace package"] : [];
}

const HOST_INTEGRATION_FREE_DIRECTORIES = ["apps/local-host/src", "apps/workbench/src"];
const GENERATED_DRIVER_REGISTRY = "apps/local-host/src/plugin-registry.generated.ts";
const INTEGRATION_PACKAGE_PREFIX = "@molis-ai/molis-work-integration-";

export function checkMigratedIntegrationOwnership(repositoryRoot) {
  const errors = [];
  const servicePath = "plugins/native/feed/src/connector-sync.ts";
  const service = fs.readFileSync(path.join(repositoryRoot, servicePath), "utf8");
  for (const forbidden of [
    "legacy-adapter:",
    "RawEventAdapter",
    "ConnectorDriver",
    "createGithubConnector",
    "createGmailConnector",
  ]) {
    if (service.includes(forbidden)) {
      errors.push(`${servicePath}: ${forbidden} belongs to the official Plugin composition boundary`);
    }
  }
  // The Runtime Feed opens its Listener through the platform connector service (FI-5): Feed's `services.connector` is the
  // platform source-pull connector, and the Host backs that port with the Home's integration registry. The Feed names no
  // Provider and the Host keeps no Feed connector composition of its own.
  const runtimePath = "plugins/native/feed/src/runtime-connector.ts";
  const runtime = fs.readFileSync(path.join(repositoryRoot, runtimePath), "utf8");
  const pluginPath = "plugins/native/feed/src/plugin.ts";
  const plugin = fs.readFileSync(path.join(repositoryRoot, pluginPath), "utf8");
  const hostPath = "apps/local-host/src/plugin-source-pull-service.ts";
  const host = fs.readFileSync(path.join(repositoryRoot, hostPath), "utf8");
  const wiring = feedListenerWiringProblems({ service, runtime, plugin, host });
  if (wiring.length > 0) {
    errors.push(`${servicePath}: Feed must consume a Listener opened through the platform connector service, backed by the Home's integration registry (${wiring.join("; ")})`);
  }

  const listenerPath = "plugins/native/feed/src/store/listener.ts";
  const listener = fs.readFileSync(path.join(repositoryRoot, listenerPath), "utf8");
  if (/io\.molis\.work\.integration\.|\b(?:github|gmail|youtube)\b|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/iu.test(listener)) {
    errors.push(`${listenerPath}: Listener Host must remain Provider-neutral`);
  }

  for (const provider of ["github", "gmail"]) {
    for (const retired of [`src/feed/connectors/${provider}.ts`, `apps/local-host/src/${provider}-connector.ts`]) {
      if (fs.existsSync(path.join(repositoryRoot, retired))) {
        errors.push(`${retired}: the Host keeps no file of its own for one integration; it reads the drivers the integrations export`);
      }
    }
  }
  // 44C (user 2026-11-25): the Host and the Workbench take an integration only through the generated registry of drivers. No other
  // file names an integration package, in code, a comment or a string, and none writes a provider's mail endpoint.
  for (const directory of HOST_INTEGRATION_FREE_DIRECTORIES) {
    for (const filePath of filesUnder(path.join(repositoryRoot, directory), candidate => /\.(?:[cm]?ts|[cm]?js)$/u.test(candidate))) {
      const relative = path.relative(repositoryRoot, filePath).split(path.sep).join("/");
      if (relative === GENERATED_DRIVER_REGISTRY) continue;
      const source = fs.readFileSync(filePath, "utf8");
      if (source.includes(INTEGRATION_PACKAGE_PREFIX)) errors.push(`${relative}: the Host names an integration package outside ${GENERATED_DRIVER_REGISTRY}`);
      if (source.includes("gmail.googleapis.com")) errors.push(`${relative}: the Host writes a provider's endpoint that belongs to its integration`);
    }
  }
  return { errors };
}

export function checkArtifactsOwnership(repositoryRoot) {
  const errors = [];
  const read = (relativePath) => fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");
  const contractPath = "packages/contracts/src/modules/artifacts.ts";
  const contract = read(contractPath);
  for (const [required, has] of [
    ['maturity: "partial"', hasInText],
    ["ArtifactReference", hasInCode],
    ["ArtifactVersionRecord", hasInCode],
    ["RegisterArtifactVersionInput", hasInCode],
    ["ArtifactsApplicationApi", hasInCode],
    ["team_share_authorized", hasInCode],
  ]) {
    if (!has(contract, required)) {
      errors.push(`${contractPath}: AR1 public Contract is missing ${required}`);
    }
  }

  const entryPath = "modules/artifacts/src/index.ts";
  if (!hasInCode(read(entryPath), "class ArtifactsModule")) {
    errors.push(`${entryPath}: AR1 public Module entrypoint is missing class ArtifactsModule`);
  }
  const artifactsPackage = WORKSPACE_PACKAGES.find((item) => item.path === "modules/artifacts");
  if (artifactsPackage?.maturity !== "production") {
    errors.push("modules/artifacts: AR1 owner requires production maturity");
  }
  for (const capability of ["artifacts.identity.v1", "artifacts.version-repository.v1", "artifacts.opaque-content.v1", "artifacts.compatibility.v1"]) {
    if (!artifactsPackage?.capabilities.includes(capability)) {
      errors.push(`modules/artifacts: AR1 owner requires ${capability}`);
    }
  }

  const repository = read("modules/artifacts/src/repository.ts");
  for (const [required, has] of [
    // One engine, two stores: the 成果库 and the process items plugins hand to each other (artifact-positioning A2).
    ["export const ARTIFACT_TABLES", hasInCode],
    ["export const PROCESS_ITEM_TABLES", hasInCode],
    ["CREATE TABLE IF NOT EXISTS ${t.identities}", hasInText],
    ["CREATE TABLE IF NOT EXISTS ${t.versions}", hasInText],
    ["PRIMARY KEY (artifact_id, version)", hasInText],
    ["producer_binding_signature", hasInCode],
    ["content_digest", hasInCode],
  ]) {
    if (!has(repository, required)) {
      errors.push(`modules/artifacts/src/repository.ts: Artifact Repository is missing ${required}`);
    }
  }

  // Lifecycle and compatibility rules stay in the Artifact owner, shared by the service and paginated consumers.
  const service = read("modules/artifacts/src/service.ts") + read("modules/artifacts/src/registration.ts") + (fs.existsSync(path.join(repositoryRoot, "modules/artifacts/src/compatibility.ts")) ? read("modules/artifacts/src/compatibility.ts") : "");
  for (const required of [
    "artifacts.artifact.version_not_increasing",
    "artifacts.artifact.version_conflict",
    "artifacts.artifact.producer_mismatch",
    "artifacts.artifact.hash_mismatch",
    "artifacts.artifact.team_share_not_authorized",
    '"consumer_missing"',
  ]) {
    if (!hasInText(service, required)) {
      errors.push(`modules/artifacts/src/{service,registration,compatibility}.ts: Artifact lifecycle is missing ${required}`);
    }
  }
  if (/plugins\/(?:native|official-integrations)\//u.test(service + repository)) {
    errors.push("modules/artifacts: Artifact owner must not import producer or consumer Plugin implementations");
  }

  if (fs.existsSync(path.join(repositoryRoot, "src/web/artifact-native-plugin-http.ts"))) {
    errors.push("src/web/artifact-native-plugin-http.ts: migrated Artifact HTTP entry must stay deleted");
  }
  if (fs.existsSync(path.join(repositoryRoot, "src/web/onboarding.ts"))) {
    errors.push("src/web/onboarding.ts: local onboarding state must remain owned by Local Host");
  }
  if (/export function (?:buildMolisWorkWebView|cachedMolisWorkWebView)/u.test(WEB_DISPATCH_FILES.map(read).join("\n"))) {
    errors.push("apps/local-host/src/web-request.ts: Goal read projection and cache must remain outside HTTP routing");
  }
  const artifactHttp = read("apps/local-host/src/artifact-library-http.ts");
  if (!hasInCode(artifactHttp, "createLocalArtifactHttp") || artifactHttp.includes("@molis-ai/molis-work-app-desktop")) {
    errors.push("Artifact HTTP composition must receive Desktop bootstrap through its Host factory");
  }

  errors.push(...checkArtifactsPlatformUi(repositoryRoot));

  const projectSchema = read("apps/local-host/src/project-database-schema.ts");
  if (!hasInCode(read("apps/local-host/src/project-database.ts"), "PROJECT_DATABASE_BASELINE") || !hasInCode(projectSchema, "ARTIFACTS_SCHEMA_SQL") || !hasInCode(projectSchema, "PROCESS_ITEMS_SCHEMA_SQL")) {
    errors.push("apps/local-host/src/project-database-schema.ts: the project database baseline must compose the Artifact owner schema");
  }
  // D3: the project's runtime opens the one pair of version stores (the Artifacts module's `projectVersionStores`, RAC-410), and no other host file opens a second.
  const versionStores = read("apps/local-host/src/project-version-stores.ts");
  if (!hasInCode(versionStores, "projectVersionStores") || !hasInCode(versionStores, "readonly artifacts: ArtifactsApplicationApi")) {
    errors.push("apps/local-host/src/project-version-stores.ts: the project's version stores must expose the public Artifacts API");
  }
  const directArtifactSql = /\b(?:CREATE TABLE(?: IF NOT EXISTS)?|FROM|INTO|UPDATE|DELETE FROM)\s+(artifacts|artifact_versions)\b/giu;
  for (const relativePath of ["apps/local-host/src/project-version-stores.ts"]) {
    const source = read(relativePath);
    for (const match of source.matchAll(directArtifactSql)) {
      errors.push(`${relativePath}: direct ${match[1]} SQL must stay inside modules/artifacts`);
    }
  }

  const testPath = "tests/artifacts-module.test.ts";
  const test = read(testPath);
  for (const required of [
    "opaque content, scope and producer binding",
    "artifacts.artifact.version_not_increasing",
    "artifacts.artifact.producer_mismatch",
    "artifacts.artifact.hash_mismatch",
    "artifacts.artifact.team_share_not_authorized",
    "consumer_missing",
    "artifact_unavailable",
  ]) {
    if (!hasInText(test, required)) {
      errors.push(`${testPath}: missing AR1 coverage for ${required}`);
    }
  }

  for (const relativePath of [
    contractPath,
    "modules/artifacts/src/repository.ts",
    "modules/artifacts/src/service.ts",
    "apps/workbench/src/artifacts/index.ts",
    testPath,
  ]) {
    const lineCount = read(relativePath).split(/\r?\n/u).length;
    if (lineCount > 500) {
      errors.push(`${relativePath}: ${lineCount} lines exceeds the AR1 owner limit; split by responsibility`);
    }
  }
  return { errors };
}

export function checkPrivateWorkContextOwnership(repositoryRoot) {
  const errors = [];
  const read = (relativePath) => fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");
  const requiredOwnerFiles = [
    "modules/private-work-context/src/context-bindings.ts",
    "modules/private-work-context/src/runtime-context-module.ts",
    "packages/contracts/src/modules/private-work-context.ts",
    "tests/runtime-binding-ledger.test.ts",
  ];
  for (const relativePath of requiredOwnerFiles) {
    if (!fs.existsSync(path.join(repositoryRoot, relativePath))) {
      errors.push(`${relativePath}: missing Private Work Context owner boundary`);
    }
  }

  const contract = read("packages/contracts/src/modules/private-work-context.ts");
  for (const [required, has] of [
    ['maturity: "partial"', hasInText],
    ["RuntimeContextBindingRecord", hasInCode],
  ]) {
    if (!has(contract, required)) {
      errors.push(`packages/contracts/src/modules/private-work-context.ts: missing ${required}`);
    }
  }

  const entry = read("modules/private-work-context/src/index.ts");
  if (!hasInCode(entry, "createRuntimeContextModule")) {
    errors.push("modules/private-work-context/src/index.ts: missing createRuntimeContextModule");
  }
  const privateWorkContextPackage = WORKSPACE_PACKAGES.find((item) => item.path === "modules/private-work-context");
  if (privateWorkContextPackage?.maturity !== "slice") {
    errors.push("modules/private-work-context: owner requires slice maturity");
  }
  if (!privateWorkContextPackage?.capabilities.includes("runtime-context-bindings")) {
    errors.push("modules/private-work-context: owner requires runtime-context-bindings capability");
  }

  if (entry.includes("RuntimeContextBindingRepository")) {
    errors.push("modules/private-work-context/src/index.ts: Runtime binding Repository must remain private");
  }

  for (const retired of ["src/sessions/registry.ts","src/sessions/content-store.ts"]) {
    if (fs.existsSync(path.join(repositoryRoot, retired))) {
      errors.push(`${retired}: retired after WK3 caller cutover; use the public owner entrypoint`);
    }
  }
  for (const retired of ["src/sessions/types.ts", "src/sessions/compatibility.ts"]) {
    if (fs.existsSync(path.join(repositoryRoot, retired))) errors.push(`${retired}: retired; use the public Session owner`);
  }

  const catalog = read("apps/local-host/src/project-catalog.ts");
  if (!hasInCode(catalog, "createRuntimeContextModule")) {
    errors.push("apps/local-host/src/project-catalog.ts: Runtime binding composition must use the Private Work Context public entrypoint");
  }
  if (catalog.includes("RuntimeContextBindingRepository")) {
    errors.push("apps/local-host/src/project-catalog.ts: Runtime binding Repository must remain private");
  }
  const directContextSql = /\b(?:CREATE TABLE(?: IF NOT EXISTS)?|FROM|INTO|UPDATE|DELETE FROM)\s+(runtime_context_bindings|runtime_context_binding_events|runtime_context_setup_requests|runtime_context_suggestion_rejections)\b/giu;
  for (const match of catalog.matchAll(directContextSql)) {
    errors.push(`apps/local-host/src/project-catalog.ts: direct ${match[1]} SQL must stay inside modules/private-work-context`);
  }

  for (const relativePath of requiredOwnerFiles.filter((file) => file.endsWith(".ts"))) {
    const lineCount = read(relativePath).split(/\r?\n/u).length;
    if (lineCount > 500) {
      errors.push(`${relativePath}: ${lineCount} lines exceeds the WK1 owner limit; split by responsibility`);
    }
  }
  return { errors };
}

export function checkRuntimeHostOwnership(repositoryRoot) {
  const errors = [];
  const read = (relativePath) => fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");
  const ownerFiles = [
    "horizontal/runtime-host/src/adapters/terminal-pty.ts",
  ];
  for (const relativePath of [
    ...ownerFiles,
    "packages/contracts/src/services/runtime-host.ts",
    "tests/runtime-host.test.ts",
  ]) {
    if (!fs.existsSync(path.join(repositoryRoot, relativePath))) {
      errors.push(`${relativePath}: missing Runtime Host owner boundary`);
    }
  }
  if (errors.length > 0) return { errors };

  const contract = read("packages/contracts/src/services/runtime-host.ts");
  for (const [required, has] of [
    ['maturity: "partial"', hasInText],
    ["PtySpawnRequest", hasInCode],
    ["PtySpawnResult", hasInCode],
    ["PtyHostHandlers", hasInCode],
  ]) {
    if (!has(contract, required)) {
      errors.push(`packages/contracts/src/services/runtime-host.ts: missing ${required}`);
    }
  }

  const entry = read("horizontal/runtime-host/src/index.ts");
  if (!hasInCode(entry, "MolisWorkPtyHost")) {
    errors.push("horizontal/runtime-host/src/index.ts: missing MolisWorkPtyHost");
  }
  const runtimeHostPackage = WORKSPACE_PACKAGES.find((item) => item.path === "horizontal/runtime-host");
  if (runtimeHostPackage?.maturity !== "slice") {
    errors.push("horizontal/runtime-host: owner requires slice maturity");
  }
  for (const capability of ["runtime.host.v1", "runtime.terminal-pty.v1"]) {
    if (!runtimeHostPackage?.capabilities.includes(capability)) {
      errors.push(`horizontal/runtime-host: owner requires ${capability}`);
    }
  }

  const ownerSource = ownerFiles.map(read).join("\n");
  for (const forbidden of [
    "MolisWorkSessionRegistry",
    "@molis-ai/molis-work-module-private-work-context",
    "better-sqlite3",
    "SqliteMolisWorkStore",
    "src/web/server",
  ]) {
    if (ownerSource.includes(forbidden)) {
      errors.push(`horizontal/runtime-host: ${forbidden} belongs to a business owner or caller`);
    }
  }

  for (const retired of ["src/sessions/adapters.ts", "src/sessions/codex-transport.ts", "src/web/pty-host.ts", "src/web/desktop-shell.ts", "src/web/visual-foundation.ts", "src/web/pty-socket.ts", "src/web/capsule.ts"]) {
    if (fs.existsSync(path.join(repositoryRoot, retired))) {
      errors.push(`${retired}: retired after WK3 caller cutover; use the public owner entrypoint`);
    }
  }
  if (!hasImportFrom(read("apps/local-host/src/web-request.ts"), "@molis-ai/molis-work-service-runtime-host")) {
    errors.push("apps/local-host/src/web-request.ts: Runtime composition must consume the public Runtime Host entrypoint");
  }
  if (!hasImportFrom(read("apps/local-host/src/pty-socket.ts"), "@molis-ai/molis-work-service-runtime-host")) {
    errors.push("apps/local-host/src/pty-socket.ts: PTY socket must consume the public Runtime Host entrypoint");
  }

  for (const relativePath of ownerFiles) {
    const lineCount = read(relativePath).split(/\r?\n/u).length;
    if (lineCount > 500) {
      errors.push(`${relativePath}: ${lineCount} lines exceeds the WK2 owner limit; split by responsibility`);
    }
  }
  return { errors };
}

/** The tokens whose text is data, not code: a quoted string, a regular expression and every piece of a template's text. */
const LITERAL_TEXT_KINDS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
]);
const REGULAR_EXPRESSION_KINDS = new Set([ts.SyntaxKind.RegularExpressionLiteral]);

/**
 * The source with every comment, and every token in `kinds`, blanked to spaces (offsets and line breaks kept). A literal is blanked
 * whole: its quotes or backticks, a regular expression's slashes and flags, and the `${` and `}` around a template's pieces go with it.
 * The code inside a template's `${ … }` is code and stays.
 */
function blankedSource(source, kinds) {
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  // TypeScript's offsets count UTF-16 code units, which is what split("") gives.
  const text = source.split("");
  const blank = ({ pos, end }) => {
    for (let index = pos; index < end; index += 1) if (text[index] !== "\n") text[index] = " ";
  };
  const visit = node => {
    for (const child of node.getChildren(file)) {
      if (child.kind < ts.SyntaxKind.FirstNode || child.kind === ts.SyntaxKind.EndOfFileToken) {
        for (const range of ts.getLeadingCommentRanges(source, child.getFullStart()) ?? []) blank(range);
        for (const range of ts.getTrailingCommentRanges(source, child.getEnd()) ?? []) blank(range);
        if (kinds.has(child.kind)) blank({ pos: child.getStart(file), end: child.getEnd() });
      } else visit(child);
    }
  };
  visit(file);
  return text.join("");
}

/** The source's code: every comment, and every string, regular expression and piece of template text, blanked, so a comment or a quoted text that names the wiring does not count as it. */
function withoutCommentsAndLiterals(source) {
  return blankedSource(source, LITERAL_TEXT_KINDS);
}

/** The source's code and its quoted text: only comments and regular expressions blanked, so what is left is what the file really says. */
function withoutCommentsAndRegexes(source) {
  return blankedSource(source, REGULAR_EXPRESSION_KINDS);
}

/**
 * The ways a "must contain" check reads a file's text. Each is the old plain `source.includes(…)` (or `regex.test(…)`) AND the same
 * look at a blanked copy, so what was refused before is still refused and only what a comment, a string or a regular expression stood in
 * for is refused now.
 * - `hasInCode`: for a name or a piece of syntax (`class X`, `this.f(`, an identifier). It must be in the code: not in a comment, a
 *   string, a regular expression or template text.
 * - `hasInText`: for text that is the content, an error code, a test title, SQL in a template, `maturity: "partial"`. It must be in the
 *   file's code or in a string or template, not in a comment or a regular expression.
 * - `hasImportFrom`: `from "<specifier>"` must close a real `import` or `export … from` statement, written with double quotes.
 * Not checked by any of them: that the text sits where it is used. A name that is declared and never used, or a string nobody reads,
 * satisfies its check; aliases and renamed imports are not followed.
 */
export const hasInCode = (source, needle) => source.includes(needle) && withoutCommentsAndLiterals(source).includes(needle);
export const hasInText = (source, needle) => source.includes(needle) && withoutCommentsAndRegexes(source).includes(needle);
export function hasImportFrom(source, specifier) {
  const ending = `from "${specifier}"`;
  if (!source.includes(ending)) return false;
  const file = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  return file.statements.some(statement => (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
    && statement.moduleSpecifier !== undefined && statement.getText(file).replace(/;$/u, "").endsWith(ending));
}

function unwrapped(node) {
  while (node && ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

/** `() => homeIntegrationRegistry(home)`, parentheses aside. */
function isHomeRegistryThunk(node) {
  node = unwrapped(node);
  if (!ts.isArrowFunction(node) || node.parameters.length > 0) return false;
  const body = unwrapped(node.body);
  return ts.isCallExpression(body) && ts.isIdentifier(body.expression) && body.expression.text === "homeIntegrationRegistry"
    && body.arguments.length === 1 && ts.isIdentifier(body.arguments[0]) && body.arguments[0].text === "home";
}

const propertyNamed = (property, name) => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === name;
/** A spread or a computed name (`[key]: …`) could be the property that was checked, written again: the name is not read, so it is refused. */
const opaqueProperty = property => ts.isSpreadAssignment(property) || Boolean(property.name && ts.isComputedPropertyName(property.name));

/** Why one `createConnectorSourcePort(…)` call does not take the Home's registry: one options object, no spread, exactly one `registry`. */
function connectorPortProblems(call) {
  const options = unwrapped(call.arguments[0]);
  if (call.arguments.length !== 1 || !options || !ts.isObjectLiteralExpression(options)) {
    return ["the Host's `createConnectorSourcePort` does not take one options object"];
  }
  if (options.properties.some(opaqueProperty)) return ["the Host's `createConnectorSourcePort` options have a spread or a computed name, which could replace `registry`"];
  const registries = options.properties.filter(property => propertyNamed(property, "registry"));
  if (registries.length !== 1 || !ts.isPropertyAssignment(registries[0])) {
    return ["the Host's `createConnectorSourcePort` options do not have exactly one `registry: …`"];
  }
  const value = unwrapped(registries[0].initializer);
  const fallback = ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ? value.right : value;
  return isHomeRegistryThunk(fallback) ? [] : ["the Host's `createConnectorSourcePort` registry is not `() => homeIntegrationRegistry(home)` (alone, or after `??`)"];
}

const isConnectorPortCall = node => {
  node = unwrapped(node);
  return node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "createConnectorSourcePort";
};

/** The object `createSourcePullPort` returns: the one site where the Host wires the Feed's Listener connector, or why there is not one. */
function sourcePullPortObject(file) {
  const ports = file.statements.filter(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === "createSourcePullPort" && statement.body);
  const returns = [];
  const visit = node => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) returns.push(unwrapped(node.expression));
    ts.forEachChild(node, visit);
  };
  if (ports.length === 1) ts.forEachChild(ports[0].body, visit);
  return ports.length === 1 && returns.length === 1 && returns[0] && ts.isObjectLiteralExpression(returns[0]) ? returns[0] : undefined;
}

/**
 * Why the Feed's Listener wiring is not the platform connector service backed by the Home's integration registry (BL-802). Two kinds
 * of check are made, and nothing else is read.
 *
 * Text checks, one on each of three Feed files. The file's code (`withoutCommentsAndLiterals`: comments, strings, regular expressions
 * and the text of templates blanked, the code inside a template's `${ … }` kept) must contain this text, as plain text:
 * - the Feed service: `this.ports.createListener`;
 * - the Runtime Feed: `services.connector.open(`;
 * - the Feed plugin: `connector = sourcePull?.connector`.
 * This is a substring match, not a reading of the syntax: it does not see what the line does, and a longer name that begins with the
 * same text (`this.ports.createListenerOther`) matches too.
 *
 * Syntax checks on the Host file, read from the syntax tree, so a comment or a quoted text cannot stand in for them:
 * - the file has exactly one top-level `function createSourcePullPort`, its body (nested functions not counted) has exactly one
 *   `return`, and that returns an object literal, parentheses aside;
 * - that object has no spread and no computed name, and exactly one property named `connector`, written
 *   `connector: createConnectorSourcePort({ … })`;
 * - every `connector: createConnectorSourcePort({ … })` property in the file, that one included, passes one options object with no
 *   spread and no computed name and exactly one `registry: …` property, whose value is `() => homeIntegrationRegistry(home)`, or
 *   `<any expression> ?? (() => homeIntegrationRegistry(home))`, parentheses aside.
 *
 * Not checked: the left of `??` is not read at all (T-125 ruling 3: a test may inject any registry there), so
 * `fixtureRegistry ?? (() => homeIntegrationRegistry(home))` passes, and the check does not see which registry runs when the left has
 * a value; it only makes the Home's registry the fallback. Nor is it checked that `createSourcePullPort` is the function the Host
 * builds its source-pull port with, or that `home` and `homeIntegrationRegistry` are what the names say (aliases, shadowing and renamed
 * imports are not followed).
 */
export function feedListenerWiringProblems({ service, runtime, plugin, host }) {
  const problems = [];
  for (const [source, needle, owner] of [
    [service, "this.ports.createListener", "the Feed service"],
    [runtime, "services.connector.open(", "the Runtime Feed"],
    [plugin, "connector = sourcePull?.connector", "the Feed plugin"],
  ]) {
    if (!withoutCommentsAndLiterals(source).includes(needle)) problems.push(`${owner} no longer has \`${needle}\` in its code (a comment, a string, a regular expression or template text does not count)`);
  }
  const file = ts.createSourceFile("host.ts", host, ts.ScriptTarget.Latest, true);
  const port = sourcePullPortObject(file);
  let wired;
  if (!port) problems.push("the Host has no single `createSourcePullPort` returning one object literal");
  else if (port.properties.some(opaqueProperty)) problems.push("the source-pull port `createSourcePullPort` returns has a spread or a computed name, which could replace its `connector`");
  else {
    const connectors = port.properties.filter(property => propertyNamed(property, "connector"));
    if (connectors.length !== 1) problems.push("the source-pull port `createSourcePullPort` returns does not have exactly one `connector`");
    else if (!ts.isPropertyAssignment(connectors[0]) || !isConnectorPortCall(connectors[0].initializer)) {
      problems.push("the source-pull port `createSourcePullPort` returns has no `connector: createConnectorSourcePort({ … })`");
    } else {
      wired = unwrapped(connectors[0].initializer);
      problems.push(...connectorPortProblems(wired));
    }
  }
  const others = [];
  const visit = node => {
    if (ts.isPropertyAssignment(node) && propertyNamed(node, "connector") && isConnectorPortCall(node.initializer) && unwrapped(node.initializer) !== wired) {
      others.push(unwrapped(node.initializer));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const call of others) problems.push(...connectorPortProblems(call));
  return [...new Set(problems)];
}

export function checkPackageBoundaries(repositoryRoot) {
  const inventory = checkWorkspacePackages(repositoryRoot);
  const packages = packageInfos(repositoryRoot);
  const sourceImports = checkSourceImports(repositoryRoot, packages);
  const dependencyGraph = checkDependencyGraph(packages);
  const rootSource = checkNoRootSource(repositoryRoot);
  const migratedIntegrationOwnership = checkMigratedIntegrationOwnership(repositoryRoot);
  const artifactsOwnership = checkArtifactsOwnership(repositoryRoot);
  const privateWorkContextOwnership = checkPrivateWorkContextOwnership(repositoryRoot);
  const runtimeHostOwnership = checkRuntimeHostOwnership(repositoryRoot);
  const errors = [
    ...inventory.errors.map((message) => `[workspace-inventory] ${message}`),
    ...checkPluginPackageIntegrity(repositoryRoot).map((message) => `[plugin-package-integrity] ${message}`),
    ...sourceImports.errors,
    ...checkPlatformNoPluginPackageImports(repositoryRoot, packages).map((message) => `[peq-03-platform-plugin-import] ${message}`),
    ...checkPluginBuiltinImports(repositoryRoot).map((message) => `[plugin-builtin-import] ${message}`),
    ...dependencyGraph.errors,
    ...actionContractCycleProblems(repositoryRoot),
    ...checkLayerExceptionsInUse(sourceImports.edges, dependencyGraph.edges),
    ...rootSource.map((message) => `[root-source] ${message}`),
    ...migratedIntegrationOwnership.errors.map((message) => `[integration-owner] ${message}`),
    ...artifactsOwnership.errors.map((message) => `[artifacts-owner] ${message}`),
    ...privateWorkContextOwnership.errors.map((message) => `[private-work-context-owner] ${message}`),
    ...runtimeHostOwnership.errors.map((message) => `[runtime-host-owner] ${message}`),
  ];

  return {
    packageCount: packages.length,
    sourceFileCount: sourceImports.sourceFileCount,
    importCount: sourceImports.importCount,
    dependencyEdgeCount: dependencyGraph.edgeCount,
    contractSubpaths: inventory.contractSubpaths,
    errors,
  };
}

if (isMainScript(import.meta.url)) {
  const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = checkPackageBoundaries(repositoryRoot);
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length > 0) process.exitCode = 1;
}
