import { settingsPath } from "../settings/assets.js";
import { offeredPackage, PACKAGE_INSTALL_UNAVAILABLE, type pagePackageInstall as install } from "./package-install.js";
import { isSafePositiveId } from "./port-rpc.js";
import type { PackageInstallDown, PackageInstallUp } from "./types.js";

/** While the sheet loads, retain only the current offer and its latest position. A closed page never starts a preview. */
export const pagePackageInstall: typeof install = (...args) => {
  const [port, scope] = args;
  let receive: ReturnType<typeof install> | undefined;
  let pending: Extract<PackageInstallUp, { type: "package-install-open" }> | undefined;
  let layout: Extract<PackageInstallUp, { type: "package-install-layout" }> | undefined;
  let loading = false;
  const clear = () => { pending = undefined; layout = undefined; };
  scope.own(clear);
  const refuse = (id: number, error = PACKAGE_INSTALL_UNAVAILABLE) =>
    port.postMessage({ type: "package-install-done", id, error } satisfies PackageInstallDown);
  const load = async () => {
    loading = true;
    try {
      const module: typeof import("./install-entry.js") = await import(settingsPath("packageInstall"));
      if (!scope.alive) return;
      receive = module.pagePackageInstall(...args);
      if (pending) receive(pending);
      if (layout) receive(layout);
    } catch {
      if (scope.alive && pending) refuse(pending.id);
    } finally { clear(); loading = false; }
  };
  return message => {
    if (!scope.alive || !message || !isSafePositiveId(message.id)) return;
    if (receive) return receive(message);
    if (message.type === "package-install-open") {
      if (!scope.visible || pending?.id === message.id || !offeredPackage(message)) return refuse(message.id);
      if (pending) refuse(pending.id, "AbortError");
      pending = message;
      layout = undefined;
      if (!loading) void load();
    } else if (pending?.id === message.id) {
      if (message.type === "package-install-close") clear();
      else layout = message;
    }
  };
};
