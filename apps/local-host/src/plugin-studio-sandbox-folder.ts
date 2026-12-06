/**
 * The folder under `plugin-packages/` where the Studio's sandbox stages a draft's build (`plugin-studio-sandbox.ts`). It is inside the
 * ExtensionHost's code root, so no root is widened; every reader of the Home's kept packages skips it by this name, so a sandboxed build
 * is never taken for an installed plugin.
 */
export const STUDIO_SANDBOX_DIRECTORY = ".studio-sandbox";
export const isStudioSandboxEntry = (name: string): boolean => name === STUDIO_SANDBOX_DIRECTORY;
