// Node counts a file that merely loaded as one passing test in the coordinator's totals.
// Only a child that registered tests emits its own summary. A real skipped case still counts.
export default async function* registered(events) {
  let found = false;
  for await (const { type, data } of events) {
    if (type !== "test:summary") continue;
    if (data.file) found ||= data.counts.tests > 0;
    else if (data.success && !found) {
      process.exitCode = 1;
      yield "No tests registered in the selected file.\n";
    }
  }
}
