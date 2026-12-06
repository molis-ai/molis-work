# B2 handoff (2026-12-06, second)

**Pushed:** `batch/113-final@e3066765b5`, which is the current head (it already contains 6db30bf2af). No uncommitted changes and no unfinished branch.

## Done
- **Skill delete no longer compares versions.** The SKP-11 / PWA-16/83 / BL-166 / QEA-107 tests now assert the new semantics.
- **Goals leftovers.**
- **Paid results kept:** C3, C5, C8, C11, C12, C13, C15 (C1/C2 were done by K).
- **Home cut 1a: per-person block layout.**
  - Actions `surfaces.home-layout.read/save/undo/reset@1`.
  - Table `home_layouts`, synced through the personal-config channel.
  - Workbench: an Adjust mode with undo and restore default; the 6/4/3 counts became a per-block count.
- **Shared-branch reds left by the 113-5 ④ merge:**
  - the SDK surface description no longer requires `version`;
  - fixtures: removed `adapter_version`;
  - fixtures: removed the installation `version`.

## Not done (by priority)
1. **Home cut 1b:** fold the home slot's `surface_corrections` (pin / remove / form per row) into the layout, and delete `home_order`. Only surveyed so far:
   - `surface-home-http`: `correct` intent and `home_order`;
   - `project-home-render`: `fix` / `correctionHeader`;
   - `project-home.ts`: `createPositionCorrections`;
   - contracts: `home_order` in `REQUEST_SCHEMA`;
   - `composition.ts` / `home.ts`: `pinned`.
2. **Full-suite reds** (coordinator list, run 47666504481): Goals ×8, plugins ×7, workbench e2e ×13, plus `security-invariants-home-overview`, `ui-text-no-chinese-punctuation-joins`, `workbench-entry-exports`, `workbench-goals-collection-i18n`. Check each on the new head first.
3. **plugin-callers PW-6:** Images list now pages with a cursor; update the assertion to the new shape.
4. **Limits (from B1):**
   - C14 PPT 80/2000/12;
   - Todo title cut at 200.

   The plugin decides limits; when it cuts, it says 「还有 N」 rather than cutting silently.
5. **Home cut 2:** custom page block and delete `horizontal/home`.
6. **Home cut 3:** waits for S05 `capture.quick_entries`.
7. **12-asset groups:** `handoff-A-1206.md` §3.
8. **U leftovers:** `handoff-U-1206.md`.

## Known reds
- **`security-invariants-surface-home-signed`:** 2 S-numbered tests (400≠409). The test still sends `version`; belongs to the version-removal lane.
- **Other tests** with an installation `version` in their fixtures: about ten files, not touched.
- **health:check:** only S-14, S-54 and S-skill-authoring (doc names deleted tests; handed to X).
- **Home Adjust flow:** no browser e2e yet (no test Chrome locally), no screenshots.

## Needs a user decision
- **Plugin blocks start hidden.** I chose this to keep the default home unchanged. The design says a newly installed plugin goes "at the end"; here it goes at the end but hidden.
