/**
 * Opens a Host; with `missing`, as it is on a computer whose system has no command sandbox, where the person agreed to go on without one: every
 * command, and every check of theirs, is asked about each time. The runtime looks for the sandbox once, as it opens.
 */
export async function openedOn<T>(missing: true | undefined, open: (consent: { commandSandboxConsent?: true }) => Promise<T>): Promise<T> {
  if (!missing) return open({});
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "freebsd" });
  try { return await open({ commandSandboxConsent: true }); } finally { Object.defineProperty(process, "platform", platform); }
}
