/**
 * What the running Host process is: which application it ships as and the Home a call that names none is served from. The Host provides them once,
 * when its Home resolution loads (`apps/local-host/src/product-home.ts`); what sits below the Host (computer use refusing to act on the
 * application itself or inside the Home) reads them here, without reading the Host's release configuration.
 */
export interface HostProcess {
  /** The bundle identifier the application ships under (`release-profiles.json` → `application.identifier`). */
  readonly applicationIdentifier: string;
  /** The Home the current request or background work runs in, else the configured one, as its real path (`resolveConfiguredHome()`), read at each call. */
  configuredHome(): string;
}

let provided: HostProcess | undefined;

export function provideHostProcess(process: HostProcess): void {
  provided = process;
}

export function hostProcess(): HostProcess {
  if (!provided) throw new Error("Host process facts are not provided: the Host provides them when its Home resolution loads (product-home)");
  return provided;
}
