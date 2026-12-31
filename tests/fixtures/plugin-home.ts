import type { createPluginPlatform } from "@molis-ai/molis-work-app-local-host/testing";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";

export type TestPluginPlatformHome = NonNullable<Parameters<typeof createPluginPlatform>[0]["home"]>;

/** Complete PluginPlatformHome test stub matching the Home side contract without opening a Home lock. */
export function testPluginPlatformHome(
  directory: string,
  completeText: TestPluginPlatformHome["completeText"] = () => null,
): TestPluginPlatformHome {
  return {
    directory,
    completeText,
    consents: new MemoryPluginConsentLedger(),
    assertStorageOwner: () => { throw new Error("this platform holds no Home storage owner"); },
    storedServiceAllows: () => undefined,
  };
}
