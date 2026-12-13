> 归档（2026-12-13）：判定为**已实现**。一次性批次或审查修复工作单已完成并合入主干。

# Project plugin pages and recovery

Batch 113 review found project page, fragment and side-tab lookups tied to the build catalog, Home start forms skipping package stages, and successful recoveries consuming the failed-recovery budget. The governing decisions are §3.4 and the manifest and frame contracts in `specs/slimming-and-unified-permissions/spec.md`.

Resolve project UI against the running partition and keep the selected plugin, installation, contribution and declared request parameters together through rendering. A package page uses its installation-bound opaque frame. A fragment belongs to one owner and must be safe on direct navigation. A side tab opens its own declared view. Home offers a form only if its running contribution declares the requested overlay for the action in this scope. Crash diagnostics and explicit restart stay available. A successful restart clears failed-recovery history.

Exercise a real package through project HTTP, including an absent or stopped owner, side frame selection, form navigation, and repeated successful recovery. Run the workspace build, related tests, health, boundaries, lint and secret checks. Run security regressions twice. Membership IDs, dependency inference and market placement belong to another batch. Assess moving bundled HTML generation into the browser separately from resolving the live contribution.

Successful recoveries clear the failed-attempt counter. The existing rule for consecutive failed starts and the explicit release of an existing quarantine are separately specified in `specs/archive/repository-anti-corruption/slices/bl628-sandboxed-home-plugins.md`. Changing that rule would require reconciling it with §3.4.

Live bundled side views can render through their running ExtensionHost contribution. Moving every bundled view's HTML production into the browser also changes the client entry points, server-rendered initial markup and the page presentation contract for main views, settings and overlays. That wider migration is deferred.
