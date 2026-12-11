import { openFunctionsService, type FunctionsHostOptions } from "../../apps/local-host/dist/judgment-rules-host.js";

type FunctionsService = ReturnType<typeof openFunctionsService>["service"];

/** Opens the Home's Functions service for one awaited operation and closes it after; the Host itself only opens it synchronously. */
export async function withFunctionsServiceAsync<T>(homeDirectory: string, run: (service: FunctionsService) => Promise<T>, options: FunctionsHostOptions = {}): Promise<T> {
  const resource = openFunctionsService(homeDirectory, options);
  try { return await run(resource.service); }
  finally { resource.close(); }
}
