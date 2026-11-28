// G2 zero dual track / zero privilege (batch 109-3, specs/unified-partition-plugins/unified-assembly-design.md, the gates section): a plugin
// runs once in each partition it is added to, so the names of the mechanisms that ran it twice or gave one plugin a private road are counted in
// the sources (`isSource`: apps, horizontal, modules, packages, plugins, server, tooling; tests and builds are not counted).
//
// - RETIRED: what batch 109-3 has deleted. Absolute zero: one occurrence fails, whatever the merge-base says.
// - PENDING: what is still being taken out. Counted per file against the merge-base: a new file starts at 0, an existing file may only fall.
//   When a name reaches zero in every file it moves to RETIRED in this one table.
//
// A name is matched as written (case-sensitive, at word boundaries), in code, strings and comments alike, so an explanation that names a deleted
// mechanism is counted too: say what replaced it instead. A plugin's Manifest under plugins/ that declares `runtime: { scope: "home" }` is
// counted under RETIRED: only a Host surface (Shelf, the studio) runs in the Home.

export const ZERO_DUAL_TRACK_RETIRED = Object.freeze(["dual_instance", "dualInstance", "DualInstance", "dual-instance", "isDualPackage", "installOtherHalf",
  "permissionBound", "redemptionIn", "outside_project", "project_rows", "artifact_join", "projects:reach", "isPersonalPlugin", "listHiddenPlugins",
  "project_plugin_exclusions", "project_reach", "outsideBuild", "homePluginsOutsideBuild", "HomeInstalledPlugins", "assertScopeKept", "plugin-scope-entries",
  "home-package-admission"]);
/** Empty since batch 109-3 finished taking the personal skeleton, hiding and the Home package road out; a name added here must reach zero again. */
export const ZERO_DUAL_TRACK_PENDING = Object.freeze([]);

const escape = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordPattern = (words) => words.length ? new RegExp(`(?<![\\w-])(?:${words.map(escape).join("|")})(?![\\w-])`, "g") : null;
const RETIRED = wordPattern(ZERO_DUAL_TRACK_RETIRED);
const PENDING = wordPattern(ZERO_DUAL_TRACK_PENDING);
const HOME_MANIFEST = /\bruntime\s*:\s*\{\s*scope\s*:\s*["']home["']/g;

/** What one source file holds of each list. Exported for tests. */
export const countZeroDualTrack = (file, text, which) => {
  if (typeof text !== "string") return 0;
  const pattern = which === "retired" ? RETIRED : PENDING;
  const words = pattern ? (text.match(pattern) ?? []).length : 0;
  return which === "retired" && file.startsWith("plugins/") ? words + (text.match(HOME_MANIFEST) ?? []).length : words;
};

export const measureZeroDualTrack = (snapshot, isSource, which) => {
  const result = {};
  for (const file of snapshot.files) {
    if (!isSource(file)) continue;
    const count = countZeroDualTrack(file, snapshot.read(file), which);
    if (count) result[file] = count;
  }
  return result;
};

export const zeroDualTrackRetiredProblems = (counts) => Object.entries(counts ?? {}).map(([file, count]) =>
  `zeroDualTrackRetired: ${file} names a mechanism batch 109-3 deleted ${count} time${count === 1 ? "" : "s"} (${ZERO_DUAL_TRACK_RETIRED.join(", ")}, or a plugin Manifest with runtime.scope "home"); a plugin runs once in each partition, and only a Host surface runs in the Home`);
