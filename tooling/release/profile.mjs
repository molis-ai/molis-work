import { workEnvironment } from "../../scripts/account-environments.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const root = new URL("../../", import.meta.url);
const read = file => readFileSync(new URL(file, root), "utf8");
const configurationFile = "apps/local-host/src/release-profiles.json";
const tauriFile = "apps/desktop/src-tauri/tauri.conf.json";
const tauriMacOSFile = "apps/desktop/src-tauri/tauri.macos.conf.json";
const macOSWorkflow = ".github/workflows/release-macos.yml";

// Read release-profiles.json directly so release/install scripts and CI work on a clean checkout before `pnpm build`.
const profileConfiguration = JSON.parse(read(configurationFile));
const releaseApplication = profileConfiguration.application;
const releaseMacOS = profileConfiguration.macOS;
const releaseRuntime = profileConfiguration.runtime;
const connectorApplications = profileConfiguration.connectorApplications;

function releaseProfile(name) {
  if (!Object.hasOwn(profileConfiguration.profiles, name)) {
    throw new Error("Choose a release profile: dev, test or release");
  }
  return profileConfiguration.profiles[name];
}

export function connectorApplicationReferences(profile, service) {
  const { applicationRefs, applications } = releaseProfile(profile).connectors;
  const table = applications === null ? undefined : connectorApplications[applications];
  const primary = Object.hasOwn(applicationRefs, service)
    ? applicationRefs[service]
    : table?.secretPrefix
      ? `${table.secretPrefix}${service.replaceAll("-", "_").toUpperCase()}`
      : undefined;
  return { primary, fallback: primary ? table?.fallbackMapRef ?? undefined : undefined };
}

export function nodeVersion(environment = process.env) {
  const version = environment.MOLIS_WORK_NODE_VERSION || read(releaseRuntime.nodeVersionFile).trim();
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error("Invalid bundled Node version");
  return version;
}

export function tauriSettings(profile) {
  const { minimumSystemVersion } = releaseApplication;
  const { identifier, productName } = profile.desktopApplication ?? releaseApplication;
  return {
    identifier, productName,
    bundle: { macOS: {
      minimumSystemVersion,
      ...(profile.signingIdentity ? { signingIdentity: profile.signingIdentity } : {}),
      ...(profile.entitlements ? { entitlements: profile.entitlements } : {}),
    } },
  };
}

export function missingProfileValues(name, profile = releaseProfile(name)) {
  const required = {
    ...(name !== "dev" ? { accountEnvironment: profile.accountEnvironment } : {}),
    signingIdentity: profile.signingIdentity,
    notarization: profile.notarization,
    ...(name === "release" ? {
      entitlements: profile.entitlements,
      "connectors.brokerOrigin": profile.connectors.brokerOrigin,
      "connectors.applicationRefs": Object.keys(profile.connectors.applicationRefs).length,
      "connectors.applications": profile.connectors.applications,
      updateChannel: profile.updateChannel,
      symbolUploadTarget: profile.symbolUploadTarget,
    } : {}),
  };
  return Object.keys(required).filter(field => !required[field]);
}

export function carrierIssues(name, rootRead = read) {
  const json = file => JSON.parse(rootRead(file));
  const tauri = json(tauriFile), macos = json(tauriMacOSFile);
  const workflows = [...rootRead(macOSWorkflow).matchAll(/^\s*(node-version(?:-file)?):\s*([^#\r\n]+?)\s*$/gm)];
  const nodeFile = workflows.length === 1 && workflows[0][1] === "node-version-file" ? workflows[0][2] : undefined;
  const expected = tauriSettings(releaseProfile("dev"));
  const { identifier, productName, bundle: { macOS } } = expected;
  const carried = [
    [tauriFile, "identifier", tauri.identifier, identifier],
    [tauriFile, "productName", tauri.productName, productName],
    [tauriFile, "bundle.macOS.minimumSystemVersion", tauri.bundle.macOS.minimumSystemVersion, macOS.minimumSystemVersion],
    [tauriMacOSFile, "bundle.macOS.signingIdentity", macos.bundle.macOS.signingIdentity, macOS.signingIdentity],
    [tauriMacOSFile, "bundle.macOS.entitlements", macos.bundle.macOS.entitlements, macOS.entitlements],
    [macOSWorkflow, "node-version-file", nodeFile, releaseRuntime.nodeVersionFile],
  ];
  return carried.filter(([, , actual, value]) => actual !== value)
    .map(([file, field]) => `${file} ${field} differs from the developer profile (checking ${name})`);
}

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const hasStandaloneMatch = (lineText, value) => {
  const escaped = escapeRegExp(value);
  // Secret prefixes ending in `_` match prefixed names; full identifiers require both word boundaries so test-kit packages do not match.
  const pattern = value.endsWith("_")
    ? `(?<![A-Za-z0-9_-])${escaped}`
    : `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`;
  return new RegExp(pattern, "u").test(lineText);
};

export function misplacedValues(repository = root) {
  const configuration = JSON.parse(readFileSync(new URL(configurationFile, repository), "utf8"));
  const { application, connectorApplications, macOS } = configuration;
  const accounts = ["dev", "test", "prod"].map(name => workEnvironment(name, repository, { publicOnly: true }));
  const values = new Set([
    ...macOS.machO,
    ...accounts.flatMap(account => [account.authOrigin, account.applicationId, account.clientId]),
    ...Object.values(connectorApplications).flatMap(table => [table.secretPrefix, table.fallbackMapRef]),
    ...Object.values(configuration.profiles).flatMap(profile => [
      profile.connectors.brokerOrigin, profile.entitlements, profile.updateChannel, profile.symbolUploadTarget,
      ...Object.values(profile.connectors.applicationRefs),
    ]),
  ].filter(Boolean));
  const references = Object.values(macOS.secretRefs);
  const quotedTargets = [
    `"${application.identifier}"`, `'${application.identifier}'`,
    ...references.flatMap(value => [`secrets.${value}`, `secrets['${value}']`]),
  ];
  const boundaryTargets = [...values];
  const search = spawnSync("git", [
    "grep", "-n", "-F", "--untracked", ...boundaryTargets.flatMap(value => ["-e", value]),
    ...quotedTargets.flatMap(value => ["-e", value]),
    "--", "apps/local-host", "apps/desktop", "scripts", "tooling", macOSWorkflow,
    ":(exclude)scripts/account-environments.mjs", `:(exclude)${configurationFile}`, `:(exclude)${tauriFile}`, `:(exclude)${tauriMacOSFile}`,
    // Synthetic load-test harness uses local loopback auth origin directly.
    ":(exclude)scripts/bench-personal-sync/**",
    ":(exclude)**/*.md", ":(exclude)**/*.test.*", ":(exclude)**/test/**", ":(exclude)**/test.mjs",
  ], { cwd: fileURLToPath(repository), encoding: "utf8" });
  if (search.status !== 0 && search.status !== 1) throw new Error("Unable to check release configuration literals");
  return search.stdout.trim().split("\n").filter(Boolean).flatMap(line => {
    const match = /^([^:]+:\d+):(.*)$/u.exec(line);
    if (!match) return ["Unknown source contains a release configuration value"];
    const [, location, text] = match;
    const file = location.slice(0, location.lastIndexOf(":"));
    // C-07 self-protection check in computer helper intentionally verifies our own macOS bundle identifier.
    if (file === "apps/local-host/native/computer/Sources/Input.swift"
      && text.includes(`"${application.identifier}"`)
      && text.includes(`"${application.identifier}."`)) {
      return [];
    }
    const matchedQuoted = quotedTargets.some(target => text.includes(target));
    const matchedValue = boundaryTargets.some(value => value.includes("/") || value.includes(":") || value.includes(".")
      ? text.includes(value) && (value !== application.identifier || matchedQuoted)
      : hasStandaloneMatch(text, value));
    return matchedQuoted || matchedValue ? [`${location} contains a release configuration value`] : [];
  });
}

function run(args) {
  const [flag, name, command, ...rest] = args;
  if (flag !== "--profile" || !name || !command || rest.length !== 0) {
    throw new Error("Usage: node tooling/release/profile.mjs --profile dev|test|release --check|--tauri|--node|--app-name|--signing-identity|--mach-o|--ci-outputs");
  }
  const profile = releaseProfile(name);
  switch (command) {
    case "--check": {
      const missing = missingProfileValues(name, profile);
      const issues = [...carrierIssues(name), ...misplacedValues()];
      for (const field of missing) process.stdout.write(`${name}: missing ${field}\n`);
      for (const issue of issues) process.stdout.write(`${issue}\n`);
      if (missing.length || issues.length) process.exitCode = 1;
      return;
    }
    case "--tauri": process.stdout.write(JSON.stringify(tauriSettings(profile))); return;
    case "--node": process.stdout.write(nodeVersion()); return;
    case "--app-name": process.stdout.write(tauriSettings(profile).productName); return;
    case "--signing-identity": process.stdout.write(profile.signingIdentity ?? ""); return;
    case "--mach-o": process.stdout.write(releaseMacOS.machO.join("\n") + "\n"); return;
    case "--ci-outputs": {
      const outputs = { ...releaseMacOS.secretRefs, profile: name, notarization: profile.notarization ?? "" };
      for (const [key, value] of Object.entries(outputs)) {
        if (value && !/^[A-Za-z][A-Za-z0-9_-]*$/u.test(value)) throw new Error(`Invalid CI reference for ${key}`);
        process.stdout.write(`${key}=${value}\n`);
      }
      return;
    }
    default: throw new Error(`Unknown release profile option: ${command}`);
  }
}

export { releaseMacOS };

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) run(process.argv.slice(2));
