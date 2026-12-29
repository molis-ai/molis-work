export type BoundaryPackageKind =
  | "app"
  | "foundation"
  | "module"
  | "horizontal"
  | "plugin"
  | "tooling";

export interface BoundaryPackage {
  readonly name: string;
  readonly path: string;
  readonly kind: BoundaryPackageKind;
  readonly exportedSubpaths: readonly string[];
  readonly declaredDependencies: readonly string[];
}

export type BoundaryViolationCode =
  | "app-direct-database"
  | "contracts-implementation-dependency"
  | "contracts-root-import"
  | "cross-module-implementation"
  | "deep-import"
  | "app-dependency-not-allowed"
  | "horizontal-reverse-dependency"
  | "host-testing-entry-import"
  | "module-upward-dependency"
  | "root-package-import"
  | "platform-reverse-dependency"
  | "plugin-implementation-import"
  | "plugin-testing-entry-import"
  | "plugin-private-ui-dependency"
  | "plugin-upward-dependency"
  | "production-test-kit-dependency"
  | "prologue-sdk-outside-agent-host"
  | "public-sdk-private-dependency"
  | "relative-cross-owner"
  | "testing-entry-import"
  | "undeclared-workspace-dependency";

export interface ImportObservation {
  readonly importer: BoundaryPackage;
  readonly target?: BoundaryPackage;
  readonly specifier: string;
  readonly sourceFile: string;
  readonly relativeCrossOwner?: boolean;
}

export interface BoundaryViolation {
  readonly code: BoundaryViolationCode;
  readonly sourceFile: string;
  readonly specifier: string;
  readonly message: string;
}

const CONTRACTS_PACKAGE_NAME = "@molis-ai/molis-work-contracts";
const PLUGIN_SDK_PACKAGE_NAME = "@molis-ai/molis-work-plugin-sdk";
const PROLOGUE_SDK_PACKAGE_NAME = "@prologue/sdk";
const PROLOGUE_SDK_SOLE_CONSUMER_PATH = "horizontal/agent-host";
const LOCAL_HOST_PATH = "apps/local-host";

/**
 * The private UI packages. A Plugin draws with the public parts of the Plugin SDK (`/ui`, `/browser`, `/page-globals`), the
 * same ones a third-party author installs, so no Plugin imports these (PG-055).
 */
const PRIVATE_UI_PACKAGE_NAMES = new Set([
  "@molis-ai/molis-work-design-system",
  "@molis-ai/molis-work-ui-host",
]);

/**
 * The Plugins that may use the private UI packages, by package path. Plugin Studio edits the component catalog and the
 * presentation checks, which live in the design system: a platform capability (10-18 decision), not a precedent.
 */
export const PRIVATE_UI_EXEMPT_PLUGINS: readonly string[] = [
  "horizontal/plugin-studio",
];

const DATABASE_IMPLEMENTATIONS = new Set([
  "better-sqlite3",
  "bun:sqlite",
  "node:sqlite",
  "sqlite",
  "sqlite3",
]);

// Network clients forbidden for Contracts. Ordinary node builtins such as
// node:fs stay legal; this is not a ban on every non-workspace import.
const NETWORK_CLIENTS = new Set([
  "http",
  "http2",
  "https",
  "node:http",
  "node:http2",
  "node:https",
  "undici",
  "ws",
]);

/**
 * App → App edges that exist today, by package path ("." is the product root, whose launchers start the apps). An App is a
 * composition root: one App importing another is a launcher embedding the host it starts, never a shortcut around a public
 * Contract. Anything not listed is rejected, and the list only shrinks (docs/system/PACKAGE-BOUNDARIES.md §2).
 */
export const APP_IMPORT_ALLOWLIST: readonly string[] = [
  ". -> apps/desktop",
  ". -> apps/local-host",
  ". -> apps/mcp",
  "apps/desktop -> apps/local-host",
  "apps/local-host -> apps/mcp",
  "apps/local-host -> apps/workbench",
];

/**
 * Plugin → Module edges that exist today, by package path. A Plugin reaches a business fact through the unified action
 * directory or a public Contract, not through a Module implementation package. Empty since Shelf became a platform part (44B); the
 * list only shrinks.
 */
export const PLUGIN_MODULE_IMPORT_ALLOWLIST: readonly string[] = [];

/**
 * The listed layer exceptions that nothing uses: entries of APP_IMPORT_ALLOWLIST or PLUGIN_MODULE_IMPORT_ALLOWLIST for which
 * the repository has neither an import nor a declared dependency. `observedEdges` are "<importer path> -> <target path>" strings
 * from every scanned import and manifest dependency (scripts/check-package-boundaries.mjs). An edge the repository no longer
 * has must leave the list, or it stays allowed and can come back without a decision.
 */
export function unusedLayerExceptions(observedEdges: Iterable<string>): readonly string[] {
  const observed = new Set(observedEdges);
  return [...APP_IMPORT_ALLOWLIST, ...PLUGIN_MODULE_IMPORT_ALLOWLIST].filter((edge) => !observed.has(edge));
}

function importsListedPackage(specifier: string, packageNames: ReadonlySet<string>): boolean {
  return [...packageNames].some(
    (packageName) => specifier === packageName || specifier.startsWith(`${packageName}/`),
  );
}

function importsDatabaseImplementation(specifier: string): boolean {
  return importsListedPackage(specifier, DATABASE_IMPLEMENTATIONS);
}

function importsNetworkClient(specifier: string): boolean {
  return importsListedPackage(specifier, NETWORK_CLIENTS);
}

function isAppModuleOrPlugin(target: BoundaryPackage): boolean {
  return target.kind === "app" || target.kind === "module" || target.kind === "plugin";
}

function exportedSubpath(specifier: string, target: BoundaryPackage): string | null {
  if (specifier === target.name) return ".";
  if (!specifier.startsWith(`${target.name}/`)) return null;
  return `./${specifier.slice(target.name.length + 1)}`;
}

/**
 * Whether `sourceFile` lives under a test directory (`tests/` at repo root or `<pkg>/tests/`). Production directories
 * (`src/`, `tooling/`, `bin/`, including any nested `src/tests/`) are never exempted.
 */
function isTestSourceFile(sourceFile: string, importerPath: string): boolean {
  const normalized = sourceFile.replaceAll("\\", "/");
  if (normalized.split("/").includes("..")) return false;
  return normalized.startsWith("tests/")
    || (importerPath !== "." && normalized.startsWith(`${importerPath}/tests/`));
}

/**
 * Whose `./testing` entry an import takes: another package's by its name, or the importer's own by a relative path. The sources the
 * checker scans are all production, so importing any package's `./testing` entry is a violation.
 */
function testingEntryOwner({ importer, target, specifier }: ImportObservation): BoundaryPackage | undefined {
  if (specifier.startsWith(".")) return /(?:^|\/)testing(?:\.[cm]?[jt]s)?$/u.test(specifier) ? (target ?? importer) : undefined;
  return target !== undefined && exportedSubpath(specifier, target) === "./testing" ? target : undefined;
}

function testingEntryViolations(observation: ImportObservation): readonly BoundaryViolation[] {
  if (isTestSourceFile(observation.sourceFile, observation.importer.path)) return [];
  const owner = testingEntryOwner(observation);
  if (!owner) return [];
  // A Plugin's opens its data the way a test does, outside the Plugin Runtime.
  if (owner.kind === "plugin") return [violation(
    "plugin-testing-entry-import",
    observation,
    `${observation.specifier} is a test entry: production code opens a Plugin's data through the Plugin Runtime, never through its ./testing export`,
  )];
  // The Host's hands out its parts one by one; what the product takes is in the Host's own entry (user decision 2026-12-27).
  if (owner.path === LOCAL_HOST_PATH) return [violation(
    "host-testing-entry-import",
    observation,
    `${observation.specifier} is a test entry: export what production code needs from ${LOCAL_HOST_PATH}/src/index.ts`,
  )];
  // Any other workspace package's `./testing` entry is equally test-only.
  return [violation(
    "testing-entry-import",
    observation,
    `${observation.specifier} is a test entry: export what production code needs from ${owner.path}/src/index.ts`,
  )];
}

function violation(
  code: BoundaryViolationCode,
  observation: ImportObservation,
  message: string,
): BoundaryViolation {
  return {
    code,
    sourceFile: observation.sourceFile,
    specifier: observation.specifier,
    message,
  };
}

/** A Plugin draws with the Plugin SDK's public UI parts; the private UI packages are not its to import (PG-055). */
function privateUiViolations(observation: ImportObservation, target: BoundaryPackage): readonly BoundaryViolation[] {
  const { importer } = observation;
  if (importer.kind !== "plugin" || !PRIVATE_UI_PACKAGE_NAMES.has(target.name) || PRIVATE_UI_EXEMPT_PLUGINS.includes(importer.path)) return [];
  return [
    violation(
      "plugin-private-ui-dependency",
      observation,
      `${importer.name} must draw with the Plugin SDK's public UI parts, not import ${target.name}: an author installs the contracts and the SDK only`,
    ),
  ];
}

/** Dependency direction between layers: Apps over Plugins and Modules and Horizontal Services over platform packages. */
function layerViolations(observation: ImportObservation, target: BoundaryPackage): readonly BoundaryViolation[] {
  const { importer } = observation;
  const violations: BoundaryViolation[] = [];
  const edge = `${importer.path} -> ${target.path}`;

  if (importer.kind === "horizontal" && isAppModuleOrPlugin(target)) {
    violations.push(
      violation(
        "horizontal-reverse-dependency",
        observation,
        `${importer.name} must not import ${target.name}; a Horizontal Service consumes public Contracts and colocated adapter ports, not an App, Module implementation, or Plugin implementation`,
      ),
    );
  }

  if (
    importer.kind === "foundation"
    && importer.name !== CONTRACTS_PACKAGE_NAME
    && (isAppModuleOrPlugin(target) || target.kind === "horizontal")
  ) {
    violations.push(
      violation(
        "platform-reverse-dependency",
        observation,
        `${importer.name} must not import ${target.name}; a platform package does not depend upward on an App, Module, Horizontal Service, or Plugin implementation`,
      ),
    );
  }

  if (importer.kind === "module" && (target.kind === "horizontal" || target.kind === "app" || target.kind === "plugin")) {
    violations.push(
      violation(
        "module-upward-dependency",
        observation,
        `${importer.name} must not import ${target.name}; a Module consumes public Contracts and platform packages, not a Horizontal Service, App, or Plugin implementation`,
      ),
    );
  }

  if (
    importer.kind === "plugin"
    && (target.kind === "app" || target.kind === "horizontal" || target.kind === "module")
    && !PLUGIN_MODULE_IMPORT_ALLOWLIST.includes(edge)
  ) {
    violations.push(
      violation(
        "plugin-upward-dependency",
        observation,
        `${importer.name} must not import ${target.name}; a Plugin consumes the Plugin SDK, public Contracts and the action directory, not an App, Horizontal Service, or Module implementation`,
      ),
    );
  }

  if (importer.kind === "app" && target.kind === "app" && !APP_IMPORT_ALLOWLIST.includes(edge)) {
    violations.push(
      violation(
        "app-dependency-not-allowed",
        observation,
        `${importer.name} must not import ${target.name}; the App-to-App edges are listed in APP_IMPORT_ALLOWLIST, and a new one needs a decision, not a shortcut`,
      ),
    );
  }

  return violations;
}

/**
 * Evaluate one import without touching the filesystem. Repository scanners and
 * package authors can reuse the same policy instead of copying architecture rules.
 */
export function evaluateImportBoundary(observation: ImportObservation): readonly BoundaryViolation[] {
  const { importer, target, specifier } = observation;
  const violations: BoundaryViolation[] = [];

  if (importer.kind === "app" && importsDatabaseImplementation(specifier)) {
    violations.push(
      violation(
        "app-direct-database",
        observation,
        `${importer.name} is an App composition boundary and must not import database implementation ${specifier}`,
      ),
    );
  }

  if (
    (specifier === PROLOGUE_SDK_PACKAGE_NAME || specifier.startsWith(`${PROLOGUE_SDK_PACKAGE_NAME}/`))
    && importer.path !== PROLOGUE_SDK_SOLE_CONSUMER_PATH
  ) {
    violations.push(
      violation(
        "prologue-sdk-outside-agent-host",
        observation,
        `${importer.name} must not import ${specifier}; ${PROLOGUE_SDK_SOLE_CONSUMER_PATH} is the sole @prologue/sdk consumer`,
      ),
    );
  }

  if (specifier === "@molis-ai/molis-work" || specifier.startsWith("@molis-ai/molis-work/")) {
    violations.push(
      violation(
        "root-package-import",
        observation,
        "The root package exports no code; import an explicit public Contract instead",
      ),
    );
  }

  if (specifier === CONTRACTS_PACKAGE_NAME) {
    violations.push(
      violation(
        "contracts-root-import",
        observation,
        "Use an explicit @molis-ai/molis-work-contracts subpath so the consumed Contract owner is visible",
      ),
    );
  }

  if (observation.relativeCrossOwner) {
    violations.push(
      violation(
        "relative-cross-owner",
        observation,
        "A relative import crossed a package owner boundary; use the target package public entrypoint",
      ),
    );
  }

  // Database drivers and network clients are not workspace packages. Contracts
  // forbids them by name; the workspace-target return below must not skip that.
  if (
    importer.name === CONTRACTS_PACKAGE_NAME
    && (importsDatabaseImplementation(specifier) || importsNetworkClient(specifier))
  ) {
    violations.push(
      violation(
        "contracts-implementation-dependency",
        observation,
        `The Contracts package must not depend on database or network client ${specifier}`,
      ),
    );
  }

  violations.push(...testingEntryViolations(observation));

  if (!target || target.name === importer.name) return violations;

  const subpath = exportedSubpath(specifier, target);
  if (subpath && !target.exportedSubpaths.includes(subpath)) {
    violations.push(
      violation(
        "deep-import",
        observation,
        `${specifier} is not a public export of ${target.name}`,
      ),
    );
  }

  if (!importer.declaredDependencies.includes(target.name)) {
    violations.push(
      violation(
        "undeclared-workspace-dependency",
        observation,
        `${importer.name} imports ${target.name} without declaring it as a dependency`,
      ),
    );
  }

  if (importer.kind === "module" && target.kind === "module") {
    violations.push(
      violation(
        "cross-module-implementation",
        observation,
        `${importer.name} must consume ${target.name}'s Contract, not its implementation package`,
      ),
    );
  }

  if (importer.kind === "plugin" && target.kind === "plugin") {
    violations.push(
      violation(
        "plugin-implementation-import",
        observation,
        `${importer.name} must exchange Goals or Artifacts through public Contracts, not import ${target.name}`,
      ),
    );
  }

  violations.push(...privateUiViolations(observation, target));

  if (target.name === "@molis-ai/molis-work-test-kit" && importer.name !== target.name) {
    violations.push(
      violation(
        "production-test-kit-dependency",
        observation,
        "Production packages must not depend on the internal test-kit runtime",
      ),
    );
  }

  // The two packages an author installs are the contracts and the Plugin SDK; the SDK is the lowest layer that runs code, and
  // every private package may depend on it, so it may depend on nothing private (docs/system/PACKAGE-BOUNDARIES.md §1).
  if (importer.name === PLUGIN_SDK_PACKAGE_NAME && target.name !== CONTRACTS_PACKAGE_NAME) {
    violations.push(
      violation(
        "public-sdk-private-dependency",
        observation,
        `${importer.name} must depend on ${CONTRACTS_PACKAGE_NAME} only: an author installs the contracts and the SDK, so ${target.name} would be missing`,
      ),
    );
  }

  if (
    importer.name === CONTRACTS_PACKAGE_NAME
    && !importsDatabaseImplementation(specifier)
    && !importsNetworkClient(specifier)
  ) {
    violations.push(
      violation(
        "contracts-implementation-dependency",
        observation,
        "The Contracts package must not depend on an implementation package",
      ),
    );
  }

  violations.push(...layerViolations(observation, target));
  return violations;
}

interface CodeFrame {
  t: "code";
  brace: number;
  close: "eof" | "interp";
  regexAllowed: boolean;
  lastKeyword: string;
  afterDot: boolean;
  parenAllowsRegex: boolean[];
}
interface LineFrame { t: "line" }
interface BlockFrame { t: "block" }
interface SingleQuoteFrame { t: "sq"; chunkStart: number }
interface DoubleQuoteFrame { t: "dq"; chunkStart: number }
interface TemplateFrame { t: "tpl"; chunkStart: number }
interface RegexFrame { t: "regex"; inClass: boolean; chunkStart: number }
type ScanFrame = CodeFrame | LineFrame | BlockFrame | SingleQuoteFrame | DoubleQuoteFrame | TemplateFrame | RegexFrame;

const REGEX_PREFIX_KEYWORDS = new Set([
  "return", "throw", "case", "in", "instanceof", "typeof", "void",
  "delete", "new", "yield", "await", "of", "do", "else", "export", "default",
]);
const CONDITIONAL_KEYWORDS = new Set(["if", "while", "for", "with"]);

function markParentValueEnded(stack: readonly ScanFrame[]): void {
  const parent = stack[stack.length - 1];
  if (parent && parent.t === "code") {
    parent.regexAllowed = false;
    parent.lastKeyword = "";
    parent.afterDot = false;
  }
}

/**
 * Blank comments and regex literals, and record string/template/regex ranges without swallowing `${...}`
 * code. Offsets stay UTF-16 so they match RegExp match.index.
 */
function scanImportSource(source: string): {
  searchable: string;
  literalRanges: readonly (readonly [number, number])[];
} {
  const characters = source.split("");
  const ranges: Array<readonly [number, number]> = [];
  const stack: ScanFrame[] = [{ t: "code", brace: 0, close: "eof", regexAllowed: true, lastKeyword: "", afterDot: false, parenAllowsRegex: [] }];
  const pushRange = (start: number, end: number): void => {
    if (start >= 0 && start <= end) ranges.push([start, end]);
  };

  for (let index = 0; index < characters.length; index += 1) {
    const context = stack[stack.length - 1];
    if (!context) break;
    const character = characters[index] ?? "";
    const next = characters[index + 1];

    if (context.t === "line") {
      if (character === "\n") stack.pop();
      else characters[index] = " ";
      continue;
    }
    if (context.t === "block") {
      if (character === "*" && next === "/") {
        characters[index] = " ";
        characters[index + 1] = " ";
        index += 1;
        stack.pop();
      } else if (character !== "\n") characters[index] = " ";
      continue;
    }
    if (context.t === "regex") {
      if (character === "\\") {
        characters[index] = " ";
        if (index + 1 < characters.length && next !== "\n") {
          characters[index + 1] = " ";
          index += 1;
        }
        continue;
      }
      if (character === "\n") {
        pushRange(context.chunkStart, index - 1);
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent && parent.t === "code") {
          parent.regexAllowed = true;
          parent.lastKeyword = "";
          parent.afterDot = false;
        }
        continue;
      }
      characters[index] = " ";
      if (character === "[") {
        context.inClass = true;
      } else if (character === "]") {
        context.inClass = false;
      } else if (character === "/" && !context.inClass) {
        pushRange(context.chunkStart, index);
        stack.pop();
        markParentValueEnded(stack);
      }
      continue;
    }
    if (context.t === "sq" || context.t === "dq") {
      const quote = context.t === "sq" ? "'" : '"';
      if (character === "\\") index += 1;
      else if (character === quote) {
        pushRange(context.chunkStart, index);
        stack.pop();
        markParentValueEnded(stack);
      }
      continue;
    }
    if (context.t === "tpl") {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === "`") {
        pushRange(context.chunkStart, index);
        stack.pop();
        markParentValueEnded(stack);
        continue;
      }
      if (character === "$" && next === "{") {
        pushRange(context.chunkStart, index + 1);
        context.chunkStart = -1;
        index += 1;
        stack.push({ t: "code", brace: 0, close: "interp", regexAllowed: true, lastKeyword: "", afterDot: false, parenAllowsRegex: [] });
      }
      continue;
    }

    if (character === "/" && next === "/") {
      characters[index] = " ";
      characters[index + 1] = " ";
      index += 1;
      stack.push({ t: "line" });
      continue;
    }
    if (character === "/" && next === "*") {
      characters[index] = " ";
      characters[index + 1] = " ";
      index += 1;
      stack.push({ t: "block" });
      continue;
    }
    if (character === "'") {
      stack.push({ t: "sq", chunkStart: index });
      continue;
    }
    if (character === '"') {
      stack.push({ t: "dq", chunkStart: index });
      continue;
    }
    if (character === "`") {
      stack.push({ t: "tpl", chunkStart: index });
      continue;
    }
    if (context.t !== "code") continue;
    if (character === "/") {
      if (context.regexAllowed) {
        characters[index] = " ";
        stack.push({ t: "regex", inClass: false, chunkStart: index });
      } else {
        context.regexAllowed = true;
        context.lastKeyword = "";
        context.afterDot = false;
      }
      continue;
    }
    if (/\s/u.test(character)) continue;
    if (character === "{") {
      context.brace += 1;
      context.regexAllowed = true;
      context.lastKeyword = "";
      context.afterDot = false;
      continue;
    }
    if (character === "}") {
      if (context.brace > 0) {
        context.brace -= 1;
        context.regexAllowed = true;
        context.lastKeyword = "";
        context.afterDot = false;
      } else if (context.close === "interp") {
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent && parent.t === "tpl") parent.chunkStart = index;
      }
      continue;
    }
    if (character === "(") {
      context.parenAllowsRegex.push(CONDITIONAL_KEYWORDS.has(context.lastKeyword));
      context.regexAllowed = true;
      context.lastKeyword = "";
      context.afterDot = false;
      continue;
    }
    if (character === ")") {
      context.regexAllowed = context.parenAllowsRegex.pop() ?? false;
      context.lastKeyword = "";
      context.afterDot = false;
      continue;
    }
    if (character === "[") {
      context.regexAllowed = true;
      context.lastKeyword = "";
      context.afterDot = false;
      continue;
    }
    if (character === "]") {
      context.regexAllowed = false;
      context.lastKeyword = "";
      context.afterDot = false;
      continue;
    }
    if (/[A-Za-z_$]/u.test(character)) {
      let end = index + 1;
      while (end < characters.length && /[\w$]/u.test(characters[end] ?? "")) end += 1;
      const word = source.slice(index, end);
      index = end - 1;
      if (context.afterDot) {
        context.regexAllowed = false;
        context.lastKeyword = "";
      } else {
        context.regexAllowed = REGEX_PREFIX_KEYWORDS.has(word);
        context.lastKeyword = word;
      }
      context.afterDot = false;
      continue;
    }
    if (/[0-9]/u.test(character)) {
      let end = index + 1;
      while (end < characters.length && /[0-9A-Za-z_]/u.test(characters[end] ?? "")) end += 1;
      index = end - 1;
      context.regexAllowed = false;
      context.lastKeyword = "";
      context.afterDot = false;
      continue;
    }
    if ((character === "+" && next === "+") || (character === "-" && next === "-")) {
      index += 1;
      context.lastKeyword = "";
      context.afterDot = false;
      continue;
    }
    if (character === ".") {
      context.afterDot = true;
      context.regexAllowed = false;
      context.lastKeyword = "";
      continue;
    }
    if (character === "!" && next !== "=" && !context.regexAllowed) {
      context.lastKeyword = "";
      context.afterDot = false;
      continue;
    }
    context.regexAllowed = true;
    context.lastKeyword = "";
    context.afterDot = false;
  }

  for (const frame of stack) {
    if ((frame.t === "sq" || frame.t === "dq" || frame.t === "tpl" || frame.t === "regex") && frame.chunkStart >= 0) {
      pushRange(frame.chunkStart, characters.length);
    }
  }
  return { searchable: characters.join(""), literalRanges: ranges };
}

function continuesImportArgument(source: string, index: number): boolean {
  let cursor = index;
  while (cursor < source.length && /\s/u.test(source[cursor] ?? "")) cursor += 1;
  const next = source[cursor];
  return next === "," || next === ")";
}

/** Extract static, dynamic, re-export, and CommonJS module specifiers. */
export function extractImportSpecifiers(source: string): readonly string[] {
  const { searchable, literalRanges: ignoredKeywordRanges } = scanImportSource(source);
  const found: Array<{ index: number; specifier: string }> = [];
  const patterns = [
    { expression: /\b(?:import|export)\s+(?:type\s+)?(?:[^"'`;=]*?\s+from\s+)?["']([^"']+)["']/gu, dynamicArgument: false },
    { expression: /\bimport\s*\(\s*(?:["']([^"']+)["']|`([^`$]*)`)/gu, dynamicArgument: true },
    { expression: /\brequire\s*\(\s*["']([^"']+)["']\s*\)/gu, dynamicArgument: false },
  ];

  for (const pattern of patterns) {
    for (const match of searchable.matchAll(pattern.expression)) {
      const matchIndex = match.index ?? -1;
      if (ignoredKeywordRanges.some(([start, end]) => matchIndex >= start && matchIndex <= end)) continue;
      if (pattern.dynamicArgument && !continuesImportArgument(searchable, matchIndex + match[0].length)) continue;
      const specifier = match[1] ?? match[2];
      if (specifier) found.push({ index: matchIndex, specifier });
    }
  }

  found.sort((left, right) => left.index - right.index);
  const specifiers = new Set<string>();
  for (const item of found) specifiers.add(item.specifier);
  return [...specifiers];
}

/** Return stable cycle paths. Each path repeats its first node at the end. */
export function findDependencyCycles(
  graph: ReadonlyMap<string, readonly string[]>,
): readonly (readonly string[])[] {
  const cycles = new Map<string, readonly string[]>();
  const visited = new Set<string>();
  const active = new Set<string>();
  const stack: string[] = [];

  const visit = (node: string): void => {
    if (active.has(node)) {
      const start = stack.indexOf(node);
      const cycle = [...stack.slice(start), node];
      const body = cycle.slice(0, -1);
      const rotations = body.map((_, index) => [...body.slice(index), ...body.slice(0, index)]);
      rotations.sort((left, right) => left.join("\0").localeCompare(right.join("\0")));
      const normalized = [...(rotations[0] ?? body), rotations[0]?.[0] ?? node];
      cycles.set(normalized.join(" -> "), normalized);
      return;
    }
    if (visited.has(node)) return;

    active.add(node);
    stack.push(node);
    for (const dependency of graph.get(node) ?? []) {
      if (graph.has(dependency)) visit(dependency);
    }
    stack.pop();
    active.delete(node);
    visited.add(node);
  };

  for (const node of [...graph.keys()].sort()) visit(node);
  return [...cycles.values()].sort((left, right) => left.join("\0").localeCompare(right.join("\0")));
}
