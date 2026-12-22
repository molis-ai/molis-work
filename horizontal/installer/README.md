# Installer

Puts Molis Work on this machine and takes it off again: installing and refreshing the program of a Home, connecting the coding tools installed here, the background service that keeps the web entry running, uninstalling, and the packages the product is distributed as. The package is `@molis-ai/molis-work-service-installer`.

## Integration and boundaries

The Host makes one installer, `createInstaller(host)`, and hands it everything it needs of the Host at that one place (`apps/local-host/src/host-installer.ts`, `InstallerHost` in `src/installer-host.ts`): which Home is meant and every store in it, the command line's own sentences, a new Home's memory preferences, a coding tool's connection credential, the check that starts an installed launcher, whether the web entry answers, and the account environment a release ships with. The services reach the Host in no other way. The CLI, the settings pages, the desktop launcher and the desktop payload script use the `hostInstaller` the Host exports, never a service class of their own. The build record and the npm package need nothing of the Host, so their scripts (`apps/local-host/tooling`) call the package directly.

**Home program** (`home.ts`, `home-source.ts`, `home-release.ts`, `home-contract.ts`). A release is checked against its build record, copied to a staging directory and moved into place at once; a failure puts back what was there. `prepareDesktopHome` sets up a new Home whose program came with the desktop app.

**Coding tools** (`runtime-integration*.ts`, `runtime-config-adapters.ts`). A connection is previewed, confirmed, written into the tool's own configuration, checked by starting the launcher, and rolled back when any step fails. A receipt records which entries are ours.

**Background service** (`web-service*.ts`). The macOS per-user LaunchAgent of the web entry. Whether the entry answers and which ports it may take are the Host's to say (`webHealthy`, `webPortsBusy`), because they ask about the Host's own web entry.

**Uninstall** (`uninstall.ts`, `uninstall-files.ts`). An ordinary uninstall removes only unchanged program files; a purge also removes every store the Host registers. An uninstall can also run inside a running Host (`runningHost`), which lends its storage ownership and closes only after the uninstall settles; the security tests cover this path, and no entry of the product offers it yet.

**Distribution** (`runtime-payload.ts`, `home-source.ts`). The self-contained program the desktop app carries, the npm package directory, and the build record both are checked against.

## Development requirements

- Owns: the installer (`createInstaller`, `Installer`) and the port it is given (`InstallerHost`, `RunningHost`, `ClientCredentials`); the build record (`writeMolisWorkBuildManifest`); the npm package directory (`createMolisWorkNpmPackageDirectory`); the installer's identity (`isOwnedInstaller`); the saved originals of a coding tool's configuration (`readRuntimeConfigBackup`, the way back to one); the files `config/installation.json`, `config/web-service.json`, `config/uninstall.json`, `bin/`, `releases/`, `runtime-integrations/`, `runtime-config-backups/` and `runtime-integration-attempts/` of a Home, the lock `run/installer`, and the reserved name `backups/`.
- Does not own: Home resolution, the list of a Home's stores, storage ownership, the web entry and its ports, connection credentials (`apps/local-host`); the launcher check (`apps/mcp`); the person's projects, which an uninstall reads through `UninstallProjectAccess`; the desktop app's own packaging (`apps/desktop/tooling`).
- Public entry: `@molis-ai/molis-work-service-installer` (`src/index.ts`) and, for tests that check a single step of a release, `@molis-ai/molis-work-service-installer/testing` (`src/testing.ts`), both exported through `dist`; contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-service-account` (the account environment of a release), `@molis-ai/molis-work-service-memory` (a new Home's memory preferences), `@molis-ai/molis-work-service-runtime-host` (how a tool's program is looked up), `@molis-ai/molis-work-storage`. Direction: a Horizontal Service; `apps/local-host` depends on it, and it depends on no app, module or plugin ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - `installHome` is given its source directory; only the product's own CLI fills in a default from where it was started.
  - A change to the person's machine is previewed first, and confirmed against the state it was previewed on; a stale preview is refused.
  - Only files and entries recorded as ours, and unchanged since, are replaced or removed. A purge asks for the exact Home and project count.
  - A coding tool's connection credential stays in the Home's secret store; its configuration and our receipts hold no plaintext of it (S-mcp-client-credentials).
  - A child process is started without a shell and with the Host's reduced environment (`hostChildEnvironment`); `launchctl` is started by its fixed path.
  - A release keeps the account environment it was built for (S-account-environment-isolation).
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/install.test.ts tests/runtime-integration.test.ts tests/runtime-integration-ownership.test.ts tests/service.test.ts tests/uninstall.test.ts`, and when packaging changes `tests/npm-package.test.ts tests/runtime-payload.test.ts tests/release-assets.test.ts tests/package-release-files.test.ts`.
- Related handbooks: [Local Host](../../docs/platform/LOCAL-HOST.md), [Home data](../../docs/system/HOME-DATA.md), [Security invariants](../../docs/system/SECURITY-INVARIANTS.md).
