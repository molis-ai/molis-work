# Installed-package port shapes

SSOT: `docs/SSOT-MATRIX.md`.

What is left of the per-plugin sandbox after batch 113 X-2a ①. Every installed plugin is now a code package (`manifest.json` +
`index.mjs` + optional `client.mjs`) whose code runs in the Home's one ExtensionHost (`apps/local-host/src/extension-host/`): the
per-plugin runner, broker, worker, Seatbelt profile and process monitor are gone, and so is the old sandbox package format.

This package now holds only the shapes the installed-package Host's capability and network ports still answer in
(`apps/local-host/src/installed-plugin-catalog.ts`, `installed-plugin-network.ts`): `SandboxError`, `SandboxServiceContext` and the
`capability` / `network` members of `SandboxServices`. X-2b merges that Host into the main one and removes this package.

## 开发要求

- Add nothing here. A service a plugin needs is given through the uniform session (`apps/local-host/src/plugin-host-services.ts`) by
  Manifest declaration plus authorization.
