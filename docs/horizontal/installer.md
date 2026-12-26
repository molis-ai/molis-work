# Installer (Home setup, tool integration and background service)

**In plain words:** installs and updates a Home's program, previews and connects external coding tools, manages the macOS LaunchAgent web service, removes unchanged files or purges a Home on uninstall, and builds distribution packages.

**Authoritative package description:** [`horizontal/installer/README.md`](../../horizontal/installer/README.md) (package name `@molis-ai/molis-work-service-installer`).

## Provides

- **Explicit Host-port assembly (`createInstaller(host: InstallerHost)`)**: takes every Host dependency through one typed port (`apps/local-host/src/host-installer.ts`, exported as `hostInstaller`) with no hidden global state.
- **Home program lifecycle (`installHome`, `prepareDesktopHome`)**: verifies releases against the build manifest, stages atomically and rolls back on failure.
- **Coding-tool integration and LaunchAgent service**: previews and confirms edits to external tool configs (saving originals under `runtime-config-backups/`, keeping credentials out of tool configs per `S-mcp-client-credentials`), and manages the macOS per-user web LaunchAgent.
- **Uninstall and distribution**: removes only unchanged owned files (or purges registered stores after explicit count confirmation) and generates build manifests and npm/desktop payload packages (`writeMolisWorkBuildManifest`, `createMolisWorkNpmPackageDirectory`).

## Does not own

Home resolution, store registration, live storage ownership, web-entry health checks and ports, connection credentials (`apps/local-host`), launcher probes (`apps/mcp`), project lists (`UninstallProjectAccess`), or desktop app bundling (`apps/desktop/tooling`).

## Current source and requirements

`horizontal/installer` + Host wiring in `apps/local-host/src/host-installer.ts`. See [Call chains §9](../system/CALL-CHAINS.md#9-chain-8-cli-install-and-upgrade), [Home data](../system/HOME-DATA.md), and [S-mcp-client-credentials](../system/security-invariants/S-mcp-client-credentials.md).
