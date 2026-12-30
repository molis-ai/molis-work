import type { TestContext } from "node:test";
import { bindManagedAccount } from "@molis-ai/molis-work-service-models";

/** A local model preference belongs to a signed-in person. No gateway or billing in these tests. */
export function useOfflineModelAccount(t: TestContext, home: string) {
  const lease = {
    userId: "alice", applicationId: "work", authOrigin: "https://auth.test", signal: t.signal,
    assertCurrent: () => t.signal.throwIfAborted(),
    async accessToken(): Promise<string> { throw new Error("No gateway in this test"); },
  };
  t.after(bindManagedAccount(home, { lease, assertCurrent: lease.assertCurrent }));
}
