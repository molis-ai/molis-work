> 归档（2026-12-13）：判定为**已实现**。一次性批次或审查修复工作单已完成并合入主干。

# Character import and browser observation text

This sweep delivers functional behavior for H3 and H6. The current scanner and snapshot parser cap Skill metadata and item counts. Browser observations omit some text without a usable reference.

## H3 Character import

Discovery, snapshot validation, preview and round selection accept the full names, descriptions and rule conditions and have no rule, Skill or file count ceiling. The existing import file and aggregate byte bounds remain as registered host buffering limits. A file that cannot fit is skipped as a whole with a reason in discovery. Snapshot validation refuses oversized content with a reason. Source, path and native compatibility checks still apply. Agent Host uses the existing on-demand reader when the selected role's instructions do not fit inline.

## H6 Browser observations

Browser accessibility and DOM observations use English labels and mark partial results. When an outline or page needs a preview, `read-round-text` reads the original capture by reference and UTF-16 range. The browser driver keeps the capture within its original round and page. A newer observation, navigation, takeover, blocked site or ended round makes the prior text unavailable. Follow-up reads require no new page action. The person's browser handoff uses the full material and keeps its Workbench locale labels.

The work spans the import and browser contracts, Local Host scanners and browser driver, the Agent Host's readers and Workbench's handoff. Update consumers in place. The other sweep items and the repository's security policy are outside this change.

Verify discovery and storage above the old metadata and count limits, the file-size refusal, and on-demand delivery of the exact role text. Verify both browser preview paths, range continuation, stale reference rejection and whole handoff. Build the affected packages, run focused files through `scripts/run-tests.mjs` and run the health, boundary and lint checks.
