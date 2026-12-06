# Browser tests: looks-only vs behaviour (113-2, 2026-12-06)

Read-only classification of `origin/main` at 6e5b17c8fe (worktree `g-113-security-rust`). Rule from the user (2026-12-06): delete only browser tests that purely check looks; keep anything that checks real behaviour. When unsure, a file was put under FLOW or MIXED, never LOOKS.

## Summary

- Files classified: **283** browser test files (26 `VISUAL_AUDIT_TESTS` + 253 other `tests/*.e2e.test.ts` matching the keywords or named `board-*` + 4 non-e2e files that drive a real browser).
- **LOOKS: 30** (whole file can be deleted). **MIXED: 32** (file stays, the listed cases could go). **FLOW: 221** (keep).
- Under "delete LOOKS only": **30 files deleted**, 17 of them from `VISUAL_AUDIT_TESTS`. Of the 26 `VISUAL_AUDIT_TESTS`: 17 LOOKS, 1 MIXED, 8 FLOW.
- None of the LOOKS files is cited in `docs/system/security-invariants/`, listed in `tests/ci-product-subset.txt`, or named in a `package.json` script. Most carry spec acceptance IDs (mainly VUX-*, plus a few others); deleting them leaves those spec rows pointing at a missing test, so the spec rows need updating in the same PR.
- The keyword grep over `tests/*.test.ts` literally matches 570 files. 287 of them are Node unit tests that never open a browser (they match on words like `overflow`, `board-` or `getBoundingClientRect` inside strings or source snapshots), so they are out of scope and not listed. `getBoundingClientRect` alone matched 233 e2e files, mostly for finding where to click, which is why the in-scope count is above the expected 60-110.
- `visual:compare` (`scripts/visual-compare.mjs`) uses `tests/fixtures/visual-capture.mts`, not any test file here. Only two files sit in a package.json script (`test:security`), both FLOW.

### Notes and judgement calls

- `install-sheet-board.e2e.test.ts`: its asserts are all fit-on-one-screen checks, but `S-package-install-sheet` cites it (PBU-47-5, local-only column). Per the rule it stays FLOW. It also asserts the permission tiles hold no switches and cannot take focus.
- `touch-targets.e2e.test.ts` / `touch-targets-dark.e2e.test.ts`: mostly 44px sizing, but the shared fixture `tests/fixtures/touch-targets.ts` (`assertHomeToolsReachable`) also checks that on a phone the arrow keys move focus in the side list (ISSUE-30, POLISH-05). Kept as FLOW. The two fine-pointer variants run at 1280px where that phone check is skipped, so they are LOOKS. If all four go, move that arrow-key check somewhere else first.
- `truncation-tip-desktop/-mobile.e2e.test.ts`: truncation crawls, but they hover each cut text and assert the tooltip shows it whole. Kept as FLOW (borderline). `truncation-tip.e2e.test.ts` tests the tooltip itself on hover, focus and press-and-hold (FLOW).
- `load-geometry.e2e.test.ts`: layout-shift scores only; its one side-panel assert is a step precondition. LOOKS.
- `narrow-lists.e2e.test.ts`: checks that choosing a Todo view tab at 390px scrolls it into view. Kept as FLOW (borderline), to match how `todo.e2e.test.ts` was treated.
- `layout-audit.e2e.test.ts` (LOOKS) is the self-test of `tests/fixtures/layout-audit.ts`. If the crawls that use the helper are deleted, it has nothing left to protect. The helper is still used by kept/MIXED files.
- `onboarding-journey.e2e.test.ts` (MIXED): the English crawl case also checks progress-count text (for example 4/8 and 48.0 MB / 120.0 MB) inside its readiness waits. That check exists nowhere else, so move it before removing that case.
- `visual-surfaces.e2e.test.ts` (FLOW): tests when the screenshot tool is ready to capture, plus a files-list loading state. Worth deleting if the screenshot tooling goes too.
- Several large board crawls (`board-capability-packs`, `board-coding-basics`, `board-keep-edits`, `board-navigation`, `board-skill-packs`, `board-overflow`) are mostly width/language crawls with keyboard, focus or popover checks inside the same case, so they stay FLOW.
- MIXED files that a security record cites (`composer`, `settings-return-trips`, `work-line-event-tab`, `workbench-language`): the cited case is never the looks-only case.
- A file tagged `[V]` is in `VISUAL_AUDIT_TESTS` (`scripts/run-tests/strata.mjs`). "spec IDs" shows one example ID from the file that also appears in a `specs/**/spec.md`.

## LOOKS: whole file can be deleted (30)

| file | class | reason | looks-only cases (MIXED only) | security record | product subset | spec IDs | package.json |
| --- | --- | --- | --- | --- | --- | --- | --- |
| board-session-sources.e2e.test.ts | LOOKS | Only checks names, no sideways scroll, wrapping, colours and 44px switch target across widths | - | no | no | no | no |
| board-work-records.e2e.test.ts | LOOKS | Only checks names, overflow, wrapping, mark colours and forced-colors styles across widths and themes | - | no | no | no | no |
| chinese-layers-mobile.e2e.test.ts [V] | LOOKS | Opens menus/popovers/dialogs at 390px and only asserts long Chinese names fit (layout findings) | - | no | no | yes (VUX-40) | no |
| chinese-layers-settings-desktop.e2e.test.ts [V] | LOOKS | Walks Settings, Project Settings and Goal views at 1440px; only asserts no layout findings | - | no | no | yes (VUX-40) | no |
| chinese-layers-settings-mobile.e2e.test.ts [V] | LOOKS | Same Settings layout walk at 390px; only layout findings asserted | - | no | no | yes (VUX-40) | no |
| chinese-layers-settings-tablet.e2e.test.ts [V] | LOOKS | Same Settings layout walk at 820px; only layout findings asserted | - | no | no | yes (VUX-40) | no |
| chinese-layers-tablet.e2e.test.ts [V] | LOOKS | Menus/popovers/dialogs layout walk at 820px; only fit findings asserted | - | no | no | yes (VUX-40) | no |
| chinese-layers.e2e.test.ts [V] | LOOKS | Menus/popovers/dialogs layout walk at 1440px; only fit findings asserted | - | no | no | yes (VUX-40) | no |
| chinese-walkthrough.e2e.test.ts [V] | LOOKS | Seeds long Chinese names and crawls project page and plugins at three widths for layout findings only | - | no | no | yes (VUX-04) | no |
| chrome-inner-scroll.e2e.test.ts | LOOKS | Only checks chrome stays put and containers own overflow/scroll plus hit-test placement | - | no | no | yes (POLISH-04) | no |
| chrome-tab-share-width.e2e.test.ts | LOOKS | Only measures titlebar tab widths and that they stay inside the strip | - | no | no | no | no |
| code-rows-geometry.e2e.test.ts | LOOKS | only row alignment, heights, baselines and tab widths under zoom and fonts | - | no | no | yes (DFP-03) | no |
| geometry-boundaries.e2e.test.ts [V] | LOOKS | Board crawl: control states must not move boxes, no double frames, no synthesised font weight | - | no | no | yes (VUX-03) | no |
| layout-audit.e2e.test.ts | LOOKS | Self-test of the layout audit helper on static pages: overlap, clipping, overflow, target size | - | no | no | no | no |
| load-geometry.e2e.test.ts [V] | LOOKS | Layout-shift scores while pages and plugins load and switch; the side-panel open assert is only a step precondition | - | no | no | yes (VUX-31) | no |
| low-viewport.e2e.test.ts | LOOKS | Only asserts the Feed dialog footer stays in the viewport and page does not scroll | - | no | no | no | no |
| menu-exit-motion.e2e.test.ts | LOOKS | Only checks menu fade/animation frames, opacity, pointer-events and disclosure height transitions | - | no | no | yes (VUX-22) | no |
| narrow-surfaces.e2e.test.ts [V] | LOOKS | Project page and every plugin at split/narrow/phone widths in two languages; only layout findings asserted | - | no | no | yes (VUX-05) | no |
| overflow-fade.e2e.test.ts | LOOKS | Only checks the scroll-edge fade mask values, sensor sides and font-load remeasure | - | no | no | yes (VUX-27) | no |
| panel-entry.e2e.test.ts | LOOKS | Only checks panel entry animation direction and remaining page width | - | no | no | yes (VUX-25) | no |
| placement-card-clearance.e2e.test.ts | LOOKS | Only asserts the placement card buttons do not overlap stage buttons | - | no | no | no | no |
| text-wrap.e2e.test.ts | LOOKS | Only text wrapping audits and narrow-width stacking layout | - | no | no | yes (VUX-04) | no |
| touch-targets-fine-pointer-dark.e2e.test.ts [V] | LOOKS | Desktop 1280px bar control sizes and floors only (dark) | - | no | no | no | no |
| touch-targets-fine-pointer.e2e.test.ts [V] | LOOKS | Desktop 1280px bar control sizes and floors only (light) | - | no | no | no | no |
| visual-order-details-dark.e2e.test.ts [V] | LOOKS | Detail views and settings screens: marks, icons, font sizes, corners, button rows in order (dark) | - | no | no | yes (VUX-46) | no |
| visual-order-details-layers.e2e.test.ts [V] | LOOKS | Same visual-order audit over settings layers (light) | - | no | no | yes (VUX-46) | no |
| visual-order-details-phone.e2e.test.ts [V] | LOOKS | Same visual-order audit at phone size | - | no | no | yes (VUX-46) | no |
| visual-order-details.e2e.test.ts [V] | LOOKS | Same visual-order audit (light) | - | no | no | yes (VUX-46) | no |
| visual-order.e2e.test.ts [V] | LOOKS | Common pages: marks, words and button rows in order across light, dark, compact, phone | - | no | no | yes (LINE-01) | no |
| work-line-layout.e2e.test.ts | LOOKS | All cases measure input, keys, stack and list geometry and CSS position variables | - | no | no | yes (POLISH-09) | no |

## MIXED: keep the file, the listed cases are looks-only (32)

| file | class | reason | looks-only cases (MIXED only) | security record | product subset | spec IDs | package.json |
| --- | --- | --- | --- | --- | --- | --- | --- |
| appearance-settings.e2e.test.ts | MIXED | Most cases check saving/undoing looks and language switch; one is a width/theme/language layout crawl | FSS-02 FSS-17 FSS-20 the same appearance specimen works at three widths in both languages and themes | no | no | yes (FSS-01) | no |
| assistant-strip-narrow.e2e.test.ts | MIXED | Paused-work actions and audit logic are behaviour; one case only checks a button stays visible across widths | a page's suggestion stays one visible button above the input across the Assistant's width changes | no | no | yes (FLOW-01) | no |
| board-appearance.e2e.test.ts | MIXED | Card picking, keyboard menu and live look change are behaviour; crawl and spring-curve size checks are looks-only | FSS-66, FSS-67: the look card and the specimen card are named, whole and drawn from their own tokens ; POLISH-35: on the component board and a project's workbench, nothing wider or taller than 32px moves | no | no | yes (FSS-66) | no |
| bottom-bar-zones.e2e.test.ts | MIXED | Desktop case also asserts plus opens picker with warning dot; phone case is only 44px row geometry | PFG-22 WLN-18 POLISH-07 on a phone the strip is one row of whole 44px targets and the first place is its only fi | no | no | yes (PFG-22) | no |
| characters-window-drafts.e2e.test.ts | MIXED | Draft recovery, save and undo are behaviour; one case only checks computed styles, widths and screenshots | RAC-2851 RAC-2852 Characters keeps its own styles on first open, cached reopen and project changes | no | no | yes (B36F-04) | no |
| chinese-completion-layout.e2e.test.ts | MIXED | First case asserts toast content after creating a page and closes it; Home row case is only fit at widths | IUI-21: a long Chinese goal keeps its title and status inside the Home row at both widths | no | no | yes (IUI-21) | no |
| coding-question-card.e2e.test.ts | MIXED | answering, keyboard focus and refusal are behaviour; one case is width/contrast/wrap only | AC-10-1, AC-10-2, AC-10-7: Coding's card fits 1440, 1024 and 390 px, reads in Dark, and wraps long content | no | no | yes (AC-10) | no |
| composer-steady.e2e.test.ts | MIXED | first two cases also check running-state controls and rest state; last two only positions | VUX-16 UIV-19: the Assistant's box and send stay put as a file is added and a round runs, and the file sits ; VUX-16: the discussion's send stays at the composer's corner when the status beside it speaks | no | no | yes (POLISH-28) | no |
| composer.e2e.test.ts | MIXED | drafts, sends, keys, delivery modes are behaviour; phone case only checks target size and overlap | B10-R6 QEA-66: unknown and failed sends keep recovery actions reachable on a phone | S-composer-source-call (cited case is not the looks-only one) | no | yes (POLISH-52) | no |
| connections-page.e2e.test.ts | MIXED | switching accounts, key refusal and drafts are behaviour; fold motion and stylesheet count are looks | ASC-73: a row opens in place to its natural height on the chevron's clock, not by animating its rows ; ASC-78: the step progress's styles are in each settings sheet once, and the card this page does not draw is not | no | no | yes (ASC-73) | no |
| contextual-interaction.e2e.test.ts | MIXED | select-choose-write flows are behaviour; one case only checks label line and reason position | contextual actions: a command that cannot run keeps its name on one line and gives the reason beneath it (E-10) | no | no | yes (QA-014) | no |
| english-walkthrough.e2e.test.ts [V] | MIXED | Second case switches language from Settings and checks reload lands in place with both panes | VUX-40: every section of Settings fits in English and in Chinese, at a desktop and a narrow width | no | no | yes (VUX-30) | no |
| field-fit.e2e.test.ts | MIXED | Auto-growing field heights are layout; Coding case also checks new session resets the box | VUX-16 (field-sizing/fallback): the field grows, falls back, stops at its max and keeps the caret ; VUX-16: the component board shows the field growing and at its max, as the product draws it | no | no | yes (VUX-16) | no |
| home-side-surfaces.e2e.test.ts | MIXED | Field growth and wrap/layout audits are looks; radio group keyboard roving is behaviour | VUX-16 (fallback): the fields on the Home Issue page, the Issue side view and the Lingguang si ; VUX-16 (fallback): the discussion side panel's IM composer is the same field, and grows and fal ; VUX-04 VUX-30: Home Issue/Todo pages and Issue/Lingguang side views wrap text and lay out clea | no | no | yes (VUX-04) | no |
| hover-actions.e2e.test.ts | MIXED | Stylesheet hover-rule audit is style-only; the other case checks keyboard reach and tap reveal | VUX-06: every stylesheet rule that draws something on hover also draws it on keyboard focus, an | no | no | yes (N2-01) | no |
| issue-draft-preview.e2e.test.ts | MIXED | Draft save/send/undo and preview zoom/close are behaviour; one case only measures side panel position | T01-LAYOUT-01 arrival side controls stay above the bar across responsive layouts | no | no | yes (ISSUE-45) | no |
| onboarding-journey.e2e.test.ts | MIXED | Journey steps, naming, navigation and caps are behaviour; two cases are pure layout crawls | the opening and the two questions lay out cleanly at every width, in light and dark ; in English every screen of the journey lays out cleanly too: longer words, the same room | no | no | yes (FILE-01) | no |
| open-recall-layout.e2e.test.ts | MIXED | Open, recall, move tabs and focus are behaviour; one case only takes review screenshots | PFG-23 review shots of ＋ and the layout menu at 1440, 1024 and 390, Chinese and English, light and dark | no | no | yes (PFG-22) | no |
| plugin-picker-pins.e2e.test.ts | MIXED | Add/remove/open/keyboard flows kept; hover style, glyph colour and layout-clean audits are looks-only | DOCK-03 at rest an entry shows no buttons; looked at, it shows its two, and its text gives up the room ; DOCK-05 DOCK-06 the toggle shows a plus where the plugin is not in the project and a red trash can ; DOCK-12 every state of the grid lays out cleanly: at rest, with an entry looked at, with a removal ; RAC-1317 the market's longest status line lays out cleanly at 390 in light and dark | no | no | yes (DOCK-01) | no |
| presentation-forms.e2e.test.ts | MIXED | Keyboard peek/menu focus test kept; board visibility/colour/corners/fit test is looks-only | IUI-21 IUI-26: the real board keeps names, state and consequences visible in both languages, themes | no | no | yes (IUI-21) | no |
| project-arrival.e2e.test.ts | MIXED | Chooser navigation, search, retry and drafts kept; phone target size and all-widths layout audit are looks-only | BCS-01: on a phone the personal search keeps its words and a 44px target ; every state of the chooser lays out cleanly at every width, in light and dark: nothing overla | no | no | yes (ARRIVAL-01) | no |
| request-failure-call-id.e2e.test.ts | MIXED | Diagnostic ID copy/lookup test kept; toast ink contrast and toast geometry tests are looks-only | toast diagnostic links keep readable ink through pointer and keyboard states ; the settings page opened on its own: its toast hangs on the right edge on one line, and on a | no | no | yes (RING-03) | no |
| settings-return-trips.e2e.test.ts | MIXED | Return-trip refusals and carry delivery kept; return bar position across themes and widths is looks-only | DRT-20 the return bar is the top of the settings' own column, on their ground, with room under it | S-return-trip-source,S-return-trip-delivery (cited cases are not the looks-only one) | no | yes (DRT-03) | no |
| side-pane-workspace.e2e.test.ts | MIXED | Side tab collapse/close/recall flows kept; glyph anchoring and review screenshots are looks-only | QEA-10 a glyph stays anchored when its expanded strip overflows by one pixel, including after refocus ; PFG-22 review shots of the right side at 1440, 1024 and 390, Chinese and English, light and dark | no | no | yes (PFG-22) | no |
| top-strip-ears.e2e.test.ts | MIXED | Most cases mix geometry with Escape, cover switching and list behaviour; 390px case is only layout | at 390px the top strip is one row (POLISH-07) | no | no | yes (POLISH-01) | no |
| visual-mechanisms.e2e.test.ts | MIXED | Copy, show-more, zoom and collapsible focus are behaviour; thumb position and number width are looks | VUX-22 the segmented thumb follows the current option when its pane resizes or its labels ch ; VUX-42 VUX-44 VUX-45 a live number keeps its width over its range, in another font too | no | no | yes (AC-21) | no |
| visual-review-consumers.e2e.test.ts | MIXED | Overflow fade marking is looks; Pages code copy to clipboard is behaviour | VUX-27: a plugin's page fades its strip, and a strip drawn after load is found on its own ; VUX-27: the workspace's container tabs are marked for the fade | no | no | yes (VUX-19) | no |
| work-line-event-tab.e2e.test.ts | MIXED | Most cases record answers, restore drafts, send messages; WLN-18 asserts only 390px geometry | WLN-18: at 390 the event's conversation is a layer above the one input and the three keys | S-work-line-person-doors (cited WLHR-02 is not the looks-only one) | no | yes (B36F-04) | no |
| work-line-shell.e2e.test.ts | MIXED | Line height and positioning case is geometry only; request queueing and stale-line refresh are behaviour | WLN-01 WLN-02 QEA-179: the line keeps its height while the input grows to many lines and back | no | no | yes (B37R-3) | no |
| workbench-language.e2e.test.ts | MIXED | Language reloads and locale denial are behaviour; switcher one-row fit is layout only | FSS-34 the three-language switcher fits on one row without overflow at 1440, 1024 and 390 | S-ui-text-page (cited case is not the looks-only one) | no | yes (FSS-07) | no |
| workflows-touch-tools.e2e.test.ts | MIXED | Touch moves persist and cancelled drag saves nothing; fine-pointer case only checks tool visibility | VUX-06/29: fine pointers without hover see complete station tools before focus or input | no | no | yes (VUX-06) | no |
| write-checkers-settings.e2e.test.ts | MIXED | Save, reread, conflict and revoke are behaviour; locale/theme/width crawl with screenshots is looks | PA-40 PA-43 settings remain readable in Chinese/English, light/dark, and wide/tablet/narrow | no | no | yes (PA-40) | no |

## FLOW: keep (221)

| file | class | reason | looks-only cases (MIXED only) | security record | product subset | spec IDs | package.json |
| --- | --- | --- | --- | --- | --- | --- | --- |
| account-registration.e2e.test.ts | FLOW | Unregistered page refuses input, then accepts it after registration; stale status cannot unfreeze frame | - | no | no | yes (ASR-04) | no |
| agent-review-availability.e2e.test.ts | FLOW | Stopping Git withdraws review card; decisions, receipts and git staging state asserted | - | no | no | yes (QEA-22) | no |
| artifact-clipboard.e2e.test.ts | FLOW | Copy puts exact text on clipboard and denied permission is handled without changing facts | - | no | no | yes (VUX-19) | no |
| assistant-attachment-chips.e2e.test.ts | FLOW | File rows read, fail, retry, remove; Send enable state and late answers asserted | - | no | no | yes (UIV-12) | no |
| assistant-context-strip.e2e.test.ts | FLOW | Send carries added objects, Tab walks chips, wheel scrolls, toolbar hides and returns on panel close | - | no | no | yes (COVER-01) | no |
| assistant-memory-availability.e2e.test.ts | FLOW | Unreadable memory suggestions keep draft and retry restores candidates | - | no | no | yes (QEA-50) | no |
| assistant-page-cards.e2e.test.ts | FLOW | Executing or ignoring page cards survives reload; Tab/Enter keyboard reach | - | no | no | yes (CARDS-01) | no |
| assistant-paste-newlines.e2e.test.ts | FLOW | Pasted multi-line text keeps newlines in field and in the sent request body | - | no | no | yes (UIV-02) | no |
| assistant-process-info.e2e.test.ts | FLOW | Step rows open sources, memory receipts, group summary text and API facts in two languages | - | no | no | yes (FSS-35) | no |
| assistant-repeat-no-accumulation.e2e.test.ts | FLOW | Switching works repeatedly does not leak DOM nodes, listeners or arrays | - | no | no | yes (VUX-36) | no |
| assistant-retry-countdown.e2e.test.ts | FLOW | Rate-limited round counts down to retry time and then answers | - | no | no | yes (VUX-20) | no |
| assistant-scroll-follow.e2e.test.ts | FLOW | Scrolled-up reader is not moved by new content; new-message button resumes following | - | no | no | yes (VUX-26) | no |
| assistant-side-groups.e2e.test.ts | FLOW | Groups fold/unfold, show-more reveals and moves focus, updates keep folded state | - | no | no | yes (QEA-183) | no |
| assistant-subtask-navigation.e2e.test.ts | FLOW | Sibling navigation keeps drafts and reading place while late child replies arrive | - | no | no | yes (SAI-04) | no |
| assistant-subtasks.e2e.test.ts | FLOW | Child task opens in float, continues own context, leaves main input untouched | - | no | no | yes (FIX-01) | no |
| assistant-typed-questions.e2e.test.ts | FLOW | Questionnaire answers reach the run, refusals shown, two tabs answer once | - | no | no | yes (AC-03) | no |
| attention-journey.e2e.test.ts | FLOW | Wheel scroll routing in kanban and frame picker adds a persistent reference with focus agreement | - | no | no | no | no |
| authorization-settings.e2e.test.ts | FLOW | Authorization manager revokes and narrows grants; stored preferences asserted | - | no | no | yes (APR-11) | no |
| blueprint-assistant-preferences.e2e.test.ts | FLOW | Settings and prompt editing save end to end; partial adoption retries only unconfirmed setting | - | no | no | yes (AUT-06) | no |
| board-assistant.e2e.test.ts | FLOW | Drives board Assistant island: clicks, drafts, attachments, notices, focus not stolen, recovery | - | no | no | yes (POLISH-11) | no |
| board-capability-packs.e2e.test.ts | FLOW | Single case mixes width crawl with keyboard menu open/ArrowDown/Escape focus and list open/back focus | - | no | no | no | no |
| board-coding-basics.e2e.test.ts | FLOW | Single case mixes layout crawl with Enter folding and opening the command prompt | - | no | no | no | no |
| board-conditions.e2e.test.ts | FLOW | Copy to clipboard, show-more focus, cancel keeps written text, scroll place kept while streaming | - | no | no | yes (SYS-48) | no |
| board-design-language.e2e.test.ts | FLOW | Typing filters the index, Escape restores, touch tap opens comparison, motion demos change state | - | no | no | yes (CBC-01) | no |
| board-keep-edits.e2e.test.ts | FLOW | Single case mixes layout crawl with swap/put-back changing field value and focus | - | no | no | no | no |
| board-locale-switch.e2e.test.ts | FLOW | Clicking a language reloads the board with translated words while user text and place stay | - | S-ui-text-markup | no | yes (FSS-35) | no |
| board-navigation.e2e.test.ts | FLOW | Mostly layout crawl but asserts layout menu opens on click, Escape closes and returns focus | - | no | no | yes (FADE-01) | no |
| board-overflow.e2e.test.ts | FLOW | Mostly fit checks but subtests assert popover opens and Escape returns focus; Shift+Tab reaches collapse | - | no | no | yes (BQN-01) | no |
| board-skill-packs.e2e.test.ts | FLOW | Single case mixes layout crawl with Enter opening detail, back button and focus moves | - | no | no | no | no |
| board-specimens.e2e.test.ts | FLOW | Language switch, questionnaire send once and refusal, countdown ticking on the board | - | no | no | yes (AEC-04) | no |
| busy-feedback.e2e.test.ts | FLOW | Waiting mark timing: no flash on quick loads, spinner after delay, label returns on answer | - | no | no | yes (VUX-31) | no |
| code-diff-reader.e2e.test.ts | FLOW | Layout switch saved, reading place kept, patch copy and output POST asserted, Tab focus | - | no | no | yes (B27SRC-06) | no |
| code-diff-scale.e2e.test.ts | FLOW | Large diff content correctness, frame-time performance and font listener cleanup on reopen | - | no | no | yes (DFP-01) | no |
| code-incremental.e2e.test.ts | FLOW | streamed code keeps fold open, copy returns written code, nodes reused | - | no | no | yes (B27SRC-06) | no |
| code-layout.e2e.test.ts | FLOW | checks text content, token kinds and native selection survive growth, not only geometry | - | no | no | yes (RAC-2077) | no |
| code-scale.e2e.test.ts | FLOW | large blocks read whole, colour in frame slices, copy and reopen correctness; some timing | - | no | no | yes (B27SRC-05) | no |
| coding-action-cards.e2e.test.ts | FLOW | suggestion card runs once with the edited value and creates one Goal | - | no | no | yes (AC-25) | no |
| coding-board-origins.e2e.test.ts | FLOW | step links to supplement, clicking opens receipt; English labels on boards | - | no | no | yes (VUX-40) | no |
| coding-budget-recovery.e2e.test.ts | FLOW | extends subagent budgets, retries failed write, persisted state checked | - | no | no | yes (QEA-48) | no |
| coding-commands.e2e.test.ts | FLOW | slash menu sends exact prompt, /init writes file only after review approval | - | no | no | no | no |
| coding-composer-materials.e2e.test.ts | FLOW | materials sent once, rejected pick kept, no inference on refusal | - | no | no | yes (POLISH-28) | no |
| coding-diagnose-timeline.e2e.test.ts | FLOW | write-check caching and retry logic plus timeline labels for checker results | - | no | no | yes (A2-2b) | no |
| coding-images.e2e.test.ts | FLOW | pasted pictures uploaded, shrunk, viewer opens, round sends by reference | - | no | no | no | no |
| coding-input-receipts.e2e.test.ts | FLOW | supplements sent with mode, resend under same key, Esc does not stop round | - | no | no | yes (RC-10) | no |
| coding-inputs.e2e.test.ts | FLOW | draft conflict handling between writers, saves and adoption checked via API | - | no | no | no | no |
| coding-model-controls.e2e.test.ts | FLOW | chosen effort and model switch reach model calls; focus kept after keyboard pick | - | no | no | yes (PA-24) | no |
| coding-process-fold.e2e.test.ts | FLOW | fold stays as person opened it while streaming; step counts and summaries | - | no | no | yes (VUX-13) | no |
| coding-rules-menu.e2e.test.ts | FLOW | rules file reaches model request or not per setting, menu explains why | - | no | no | yes (POLISH-28) | no |
| coding-screen-polish.e2e.test.ts | FLOW | mostly layout but also asserts menus open/close by click/Escape, reads once, dialog opens | - | no | no | yes (POLISH-23) | no |
| coding-subtask-entry.e2e.test.ts | FLOW | child row opens float without changing main conversation or draft | - | no | no | yes (SAI-02) | no |
| coding-subtask-real-entry.e2e.test.ts | FLOW | focus returns after child refresh, main draft preserved, model calls counted | - | no | no | yes (FIX-01) | no |
| coding-taskboard.e2e.test.ts | FLOW | board clicks navigate, collapse, skip, claim and hand back steps | - | no | no | yes (RING-07) | no |
| coding-timeline.e2e.test.ts | FLOW | timeline states, resume offers, failure reasons and duration formats from receipts | - | no | no | yes (PA-24) | no |
| coding-workbench.e2e.test.ts | FLOW | tools open stages, tabs preserved, Git and Diff read real content, drawer toggles | - | no | no | yes (PCSYNC-22) | no |
| compact-icon-tabs.e2e.test.ts | FLOW | pin, unpin, close tabs and keyboard focus after right-click menu | - | no | no | yes (PTG-01) | no |
| composer-bar-receiver.e2e.test.ts | FLOW | framed composer receives sends, hidden page cannot write, 403 refusals hold | - | S-composer-source-call | no | yes (POLISH-30) | no |
| configured-text.e2e.test.ts | FLOW | Lingguang reply uses configured model and settings keep disconnected selection | - | no | no | no | no |
| connection-need-board.e2e.test.ts | FLOW | closing fold keeps focus on toggle, completed card hands focus to result line | - | no | no | yes (ASC-71) | no |
| connector-local-setup.e2e.test.ts | FLOW | local setup saves a callable tool; CLI page checks again and resumes login | - | no | no | yes (ASC-07) | no |
| connector-setup.e2e.test.ts | FLOW | protected setup request saved, cancelled and failed states persisted and secret kept out | - | no | no | yes (ASC-08) | no |
| connector-tenant-reconnect.e2e.test.ts | FLOW | reconnect keeps binding, cross-tenant requests refused, network sends checked | - | S-connector-candidate-key | no | no | no |
| content-editing-regressions.e2e.test.ts | FLOW | popups refuse replaced documents, saves and late responses do not write wrong doc | - | no | no | yes (ACTIONS-01) | no |
| context-landing-flash-panes.e2e.test.ts | FLOW | hover flashes only the right pane, writes nothing, menu entries not pinned | - | S-30 | no | no | no |
| context-onboarding-action-copy.e2e.test.ts | FLOW | retry names missing model, keeps material, continues and adopts after connection | - | no | no | yes (ACTCOPY-01) | no |
| context-onboarding-blank.e2e.test.ts | FLOW | typed name survives click, missing name refused, project created and opened | - | no | yes | yes (QRF-07) | no |
| context-onboarding-recovery.e2e.test.ts | FLOW | upload persistence, secret strip not sent to model, resume offsets; catalog case also checks progress text | - | no | no | yes (CHO-11) | no |
| context-pick-result.e2e.test.ts | FLOW | picked result goes to cursor, title opens object, Esc puts card down | - | no | no | yes (PICK-05) | no |
| context-toolbar-narrow.e2e.test.ts | FLOW | mostly fit checks but clicks on bar and menu choose the action | - | no | no | yes (QA-014) | no |
| context-toolbar-panes.e2e.test.ts | FLOW | bar held keeps focus, Esc puts away as ignored, link form takes focus | - | no | no | yes (SYS-15) | no |
| context-toolbar.e2e.test.ts | FLOW | choosing action reaches host, selection and focus kept, menu and form open/close | - | no | no | yes (QA-014) | no |
| contextual-pages-goals.e2e.test.ts | FLOW | Pages recommendation, save as document, undo and open flow | - | no | no | yes (QEA-163) | no |
| continuous-surfaces.e2e.test.ts | FLOW | Mostly modal geometry and focus styles but also asserts cancelled note is not written | - | no | no | no | no |
| cross-plugin-recovery.e2e.test.ts | FLOW | Drafts saved, retried and reopened across Characters, Shelf and Schedule | - | no | no | yes (ASC-40) | no |
| dataset-actions.e2e.test.ts | FLOW | Dataset local creation and column edits work without a model | - | no | no | yes (BSH-09) | no |
| dataset-file-import.e2e.test.ts | FLOW | File import barriers, retries and stale-write handling | - | no | no | yes (DATASET-01) | no |
| dense-workspace.e2e.test.ts | FLOW | Mostly overflow checks but asserts tabs opened, split panes bound and Feed entry opens its detail | - | no | no | no | no |
| desktop-drag-regions.e2e.test.ts | FLOW | Drag regions must not take control presses; notice must not steal focus | - | no | no | yes (VUX-34) | no |
| desktop-shelf-side.e2e.test.ts | FLOW | Shelf hotkey and wheel binding, stale reply rejection, side tab opening | - | no | no | yes (ONB-22) | no |
| dialog-submit-rules.e2e.test.ts [V] | FLOW | Tab focus loops inside modals, double submit sends once, refused submit keeps input and says why, backdrop covers | - | no | no | yes (VUX-29) | no |
| drop-zone.e2e.test.ts | FLOW | Drop zone accepts or refuses drags and clears state on leave/drop/blur | - | no | no | yes (VUX-18) | no |
| editor-control-names.e2e.test.ts | FLOW | Accessible names in editors plus saved selection state | - | no | no | yes (AEC-01) | no |
| feed-capture.e2e.test.ts | FLOW | Feed authoring retry, permissions, judgment save and paging behaviour | - | no | no | yes (AIC-08) | no |
| form-actions.e2e.test.ts | FLOW | Form response language, local question creation and recovery after lost response | - | no | no | yes (AC-26) | no |
| form-experience.e2e.test.ts | FLOW | Authors, fills, saves and exports a form through the real Host | - | no | no | yes (FORM-01) | no |
| form-question-reflow.e2e.test.ts | FLOW | Moving and removing questions changes saved order and keeps focus | - | no | no | yes (VUX-16) | no |
| git-edit-conflict-drafts.e2e.test.ts | FLOW | Git conflict read, save and parser behaviour | - | no | no | yes (QEA-192) | no |
| git-edit-review-history.e2e.test.ts | FLOW | History refresh and save receipts keep chosen result | - | no | no | yes (QEA-170) | no |
| git-source-controls.e2e.test.ts | FLOW | Git operations offered as repo state changes and drafts kept | - | no | no | yes (ACTCOPY-03) | no |
| global-ui-interaction.e2e.test.ts | FLOW | Search keyboard, Feed source creation saved, settings navigation, shortcut bridging | - | no | no | no | no |
| goal-canvas-workspace.e2e.test.ts | FLOW | Camera and draft survive reopen and reload; focus moves on click | - | no | no | no | no |
| goal-form-viewport.e2e.test.ts | FLOW | Concern form cancel, failed save, retry and persistence | - | no | no | yes (QEA-03) | no |
| goal-kanban.e2e.test.ts | FLOW | Kanban opens Frame, remembers board view, view tabs switch which view shows | - | no | no | no | no |
| goals-dialogs.e2e.test.ts | FLOW | Goal create, cancel, trash, restore, title cap and focus return | - | no | no | yes (ASC-40) | no |
| goals-kanban-visibility.e2e.test.ts | FLOW | Kanban columns after hidden refresh, folded state kept, cancelled filter | - | no | no | yes (TOGGLE-01) | no |
| goals-momentum.e2e.test.ts | FLOW | Canvas loading retry, drag without changing dependencies, view restore | - | no | no | yes (QEA-38) | no |
| goals-narrow-navigation.e2e.test.ts | FLOW | Narrow drawer restores view; graph return switches tabs and keeps data | - | no | no | yes (PTG-01) | no |
| goals-navigation.e2e.test.ts | FLOW | History, focus, archive persistence and link opening | - | no | no | yes (UI-02) | no |
| goals-proposal.e2e.test.ts | FLOW | Proposal drafts preserved, atomic retry, rejection without creating Goals | - | no | no | no | no |
| goals-tree.e2e.test.ts | FLOW | Tree collapse, search, filter and selection | - | no | no | no | no |
| graph-home-refinement.e2e.test.ts | FLOW | Graph selection vs opening, camera persists on reload, Enter opens | - | no | no | no | no |
| home-offers.e2e.test.ts | FLOW | Home executes plugin offers and Inbox status | - | no | no | yes (ASC-38) | no |
| home-pages-security.e2e.test.ts | FLOW | CSP sandbox, approvals and page version security refusals | - | S-home-page-files,S-home-page-authority,S-home-page-approval | no | yes (B37R-1) | test:security |
| im-follow-copy.e2e.test.ts | FLOW | Discussion keeps focus, follows new messages, copy button answers | - | no | no | yes (VUX-19) | no |
| im-invitations.e2e.test.ts | FLOW | Invitation generation, retries, stale replay rejection, server words route | - | S-61 | no | no | no |
| images-plugin.e2e.test.ts | FLOW | Images generation, download, retry and connection card press refusal and account pick | - | S-plugin-connection-card | no | yes (ASC-71) | no |
| images-service-pick.e2e.test.ts | FLOW | Choosing a service fills model and sizes; cancel keeps words | - | no | no | yes (ASC-63) | no |
| immersive-directory.e2e.test.ts | FLOW | Mostly styling but asserts plugin switching, filter opening and data unchanged; second case is work-line flow | - | no | no | yes (B36F-04) | no |
| immersive-workbench.e2e.test.ts | FLOW | Navigation, market adds, artifact versions and refresh preservation | - | no | no | no | no |
| inbox-pages-actions.e2e.test.ts | FLOW | Held compose response survives hide; generation recovered and opened | - | no | no | yes (BHI-03) | no |
| install-sheet-board.e2e.test.ts | FLOW | Content is looks-only (install sheet fits one screen per stage, language, theme) but it is cited evidence in S-package-install-sheet, so kept | - | S-package-install-sheet | no | yes (PBU-47) | no |
| interaction-no-crosstalk.e2e.test.ts | FLOW | Drafts, answers and selections stay scoped; double answer refused | - | no | no | yes (AC-05) | no |
| issue-global-navigation.e2e.test.ts | FLOW | Chord opens Issues, drafts survive navigation, sender refusals, capture and find owner | - | S-30 | no | yes (B2R-09) | no |
| issue-reorganize.e2e.test.ts | FLOW | Review, save, failure, cancel and conflict keep edits and records | - | no | no | yes (ISSUE-48) | no |
| jelly-outside-changes.e2e.test.ts | FLOW | Shows Assistant changes and opens entries or events by id | - | no | no | no | no |
| keyboard-groups.e2e.test.ts | FLOW | Arrow/Home/End roving focus and tab stops across groups | - | no | no | yes (SYS-07) | no |
| knowledge-import-queue.e2e.test.ts | FLOW | Import batches store files once, retries, folder drops, reopen keeps result | - | no | no | yes (QEA-05) | no |
| language-switch-reload.e2e.test.ts | FLOW | Language switch reloads, keeps drafts, asks before losing text, failure handling | - | no | no | yes (FSS-35) | no |
| late-list-responses.e2e.test.ts | FLOW | Late responses never overwrite the latest view, search or decision | - | no | no | yes (UI-01) | no |
| lingguang-plugin.e2e.test.ts | FLOW | Capture, refresh, discard, chat failure keeps input, no duplicate send, keyboard multi-select | - | S-13 | no | yes (PTG-06) | no |
| long-content-viewport.e2e.test.ts | FLOW | Besides geometry it completes an Inbox entry, checks status, export and direct address routing | - | no | no | no | no |
| mainline-workbench.e2e.test.ts | FLOW | Switcher, groups, rename, drafts, tabs preserved, search ranking; few geometry asserts inside | - | no | no | yes (MLN-01) | no |
| mcp-access-browser.test.ts | FLOW | Saves grants, drives MCP calls, handles lost responses and failures | - | no | no | yes (POLISH-30) | no |
| media-zoom-board.e2e.test.ts | FLOW | Pinch zooms and control returns to fit; cancelled drag does not swallow clicks | - | no | no | yes (VUX-32) | no |
| memory-settings-walkthrough-fixes.e2e.test.ts | FLOW | Setting message, Escape closes filter with focus back, memory moves between projects | - | no | no | yes (POLISH-29) | no |
| model-first-setup.e2e.test.ts | FLOW | Model setup check saves nothing on failure, returns to caller, template fills form | - | no | no | yes (ASC-62) | no |
| model-ready-surfaces.e2e.test.ts | FLOW | Model actions turn on and links lead to settings once a model is ready | - | no | no | yes (SSC-17) | no |
| model-settings-plan-a.e2e.test.ts | FLOW | Key refusals, rate limit message and saved-key errors shown | - | no | no | yes (ASC-62) | no |
| narrow-lists.e2e.test.ts | FLOW | Borderline: after choosing a Todo view tab at 390px it checks the tab scrolls into view; also Goals row overflow | - | no | no | no | no |
| overlay-placement.e2e.test.ts | FLOW | Besides placement it asserts Escape closes layers and focus returns, outside press closes | - | no | no | yes (VUX-29) | no |
| page-interaction-flow.e2e.test.ts | FLOW | Bar toggles, covers close, history, Escape order, plugin state across reload | - | no | no | yes (ESC-01) | no |
| page-reads-quiet.e2e.test.ts | FLOW | Request counts and stopping reads after 404 | - | no | no | yes (MR19-09) | no |
| pages-assistant-surfaces.e2e.test.ts | FLOW | Offers keep comments, sidebar follows document, drafts kept, composer moves | - | no | no | yes (PAS-01) | no |
| pages-block-drag.e2e.test.ts | FLOW | Grip menu, drag moves or copies blocks, cancel and remount | - | no | no | yes (PGH-01) | no |
| pages-block-menu.e2e.test.ts | FLOW | Block menu changes blocks and undoes | - | no | no | yes (PGM-01) | no |
| pages-clipboard.e2e.test.ts | FLOW | Copy, cut, paste formats, image paste and drop | - | no | no | yes (PGP-01) | no |
| pages-editing-ownership.e2e.test.ts | FLOW | Save merge with versions, candidate kept, refusals and late completions | - | no | no | yes (QEA-69) | no |
| pages-find.e2e.test.ts | FLOW | Find cycles, replaces, undoes, works after reload | - | no | no | yes (PGF-01) | no |
| pages-import-entry.e2e.test.ts | FLOW | Import creates documents, cancel creates none, errors keep input, 413 retry id | - | no | no | no | no |
| pages-insert-plugins.e2e.test.ts | FLOW | Slash and mention insert content, gap input, undo | - | no | no | yes (PGI-01) | no |
| pages-keyboard.e2e.test.ts | FLOW | Formatting shortcuts, Enter/delete handlers, Tab table navigation | - | no | no | yes (PGK-01) | no |
| pages-previews.e2e.test.ts | FLOW | Previews follow marks and edits, focus and instance ownership | - | no | no | yes (PPV-01) | no |
| pages-size-keys.e2e.test.ts | FLOW | Keyboard resizes columns and images, Shift-Tab reaches handles, aria values update | - | no | no | yes (SYS-08) | no |
| pages-tools.e2e.test.ts | FLOW | Tools change selection, undo, route panels, follow setDoc | - | no | no | yes (PGT-01) | no |
| personal-menu.e2e.test.ts | FLOW | Account menu polling, keyboard entry, switch/logout, relogin, cancellation | - | no | no | yes (ASR-02) | no |
| personal-sync.e2e.test.ts | FLOW | Sync status, history pagination, retry, saves, restore and confirmation flows | - | no | no | yes (PCSYNC-03) | no |
| plugin-event-recovery.e2e.test.ts | FLOW | Event recovery via real HTTP and SQLite; refusals, focus and explicit decision asserted | - | no | no | yes (POLISH-15) | no |
| plugin-frame-browser-diagnostics.test.ts | FLOW | Unit checks of frame runtime: fetch, shortcuts, toasts, dialogs, announcer, refresh ports | - | no | no | yes (P1-1) | no |
| plugin-frame-input-receipt.e2e.test.ts | FLOW | Input receipt delivery, stale-geometry refusal and cleanup failures | - | no | no | no | no |
| plugin-frame-readiness.e2e.test.ts | FLOW | Readiness guards, real clicks delivered once, failure notices and retry cycles | - | no | no | yes (VUX-16) | no |
| plugin-page-reviews.e2e.test.ts | FLOW | Git review needs real Host confirmation; staging and commit results checked in git | - | S-47 | no | yes (GIT-04) | test:security |
| plugin-tab-groups.e2e.test.ts | FLOW | Split panes, clicks open items, tab state and keyboard multi-select asserted | - | no | no | yes (FSS-07) | no |
| plugin-trust-home-upgrade.e2e.test.ts | FLOW | Install/upgrade previews; cancel writes nothing, confirmed upgrade takes effect | - | S-95,S-84 | no | no | no |
| plugin-uninstall-retained.e2e.test.ts | FLOW | Uninstall leaves rows until acknowledged; import keeps or discards real notes | - | no | no | yes (UN-02) | no |
| presentation-inventory.e2e.test.ts | FLOW | Asserts board rows equal the built-in plugin catalog data, not only layout | - | no | no | yes (IUI-21) | no |
| product-experience-polish.e2e.test.ts | FLOW | Create, save, recover, tab restore and search-open journeys | - | no | no | yes (PFG-24) | no |
| product-interaction.e2e.test.ts | FLOW | Splits, Feed task creation, validation, schedule save and read state | - | no | no | yes (ASC-40) | no |
| project-home-start.e2e.test.ts | FLOW | Settings open in stage, Home opens items, refresh isolation, data not deleted | - | no | no | yes (ENTRY-01) | no |
| project-plugin-membership.e2e.test.ts | FLOW | Picker and market saves, committed failures and conflict re-read | - | no | no | no | no |
| project-settings-navigation.e2e.test.ts | FLOW | Rename persistence, delete dialog choices, retries; narrow links test also checks Tab and Enter navigation | - | no | no | yes (PG-026) | no |
| project-settings-standalone.e2e.test.ts | FLOW | Plugin hints, draft retention, settings pages and failed-save preservation | - | S-120 | no | yes (FSS-35) | no |
| project-workspaces-settings.e2e.test.ts | FLOW | Add, set output, stale revision refusal and unlink directories | - | no | no | yes (SSC-03) | no |
| remaining-forms-viewport.e2e.test.ts [V] | FLOW | Goal relation editor: create, failure recovery, double-submit once, cancel and deactivate checked in stored data | - | no | no | no | no |
| repeat-no-accumulation.e2e.test.ts [V] | FLOW | Repeated split/close/switch/side panel/Assistant actions must not leak DOM nodes, listeners or arrays | - | no | no | yes (VUX-36) | no |
| return-trip-consumers.e2e.test.ts | FLOW | Return from model settings keeps draft and sends only when pressed | - | no | no | yes (DRT-20) | no |
| runtime-panel.e2e.test.ts | FLOW | Missed-run notice, decisions handled and panel open/shut state | - | no | no | yes (PEQ-13) | no |
| schedule-operation-recovery.test.ts | FLOW | Authorized recovery action, refusals and narrow UI cancel/skip | - | no | no | yes (REC-01) | no |
| schedule-reminder-recovery.test.ts | FLOW | Reminder recovery limits, consent recheck, refusals and rescheduling | - | no | no | yes (REC-01) | no |
| schedule-task-grants-area.e2e.test.ts | FLOW | Schedule keeps task grants and shows localized feedback | - | no | no | yes (P3-1) | no |
| scroll-follow-cancel.e2e.test.ts | FLOW | Scroll following released on cancel; click runs once on pressed control | - | no | no | yes (VUX-26) | no |
| scroll-follow.e2e.test.ts | FLOW | Detach, pin and back-to-latest scroll-follow behaviour | - | no | no | yes (B58-02) | no |
| security-invariants-connection-card.e2e.test.ts | FLOW | Security: fake messages ignored, only real press writes once | - | S-plugin-connection-card | no | yes (ASC-65) | no |
| security-invariants-package-install-sheet.e2e.test.ts | FLOW | Security: install only on real press; cancel writes nothing; notes kept or discarded | - | S-package-install-sheet | no | yes (PBU-47) | no |
| security-invariants-plugin-pages.e2e.test.ts | FLOW | Security: opaque pages cannot read credentials or navigate owner | - | S-14,S-47,S-extension-host-isolation,S-ui-text-page | no | yes (BLIND-07) | no |
| security-invariants-plugin-terminals.e2e.test.ts | FLOW | Terminal output, input, reattachment and file copy through shell | - | S-47 | no | yes (CHR-1) | no |
| security-invariants-signed-surface-slots.e2e.test.ts | FLOW | Signed stages mount references only in trusted slot | - | S-surface-slots | no | yes (IUI-02) | no |
| security-invariants-task-grants-area.e2e.test.ts | FLOW | Security: scripted clicks change nothing; real press writes grants | - | S-task-grants-area | no | yes (TGA-02) | no |
| select-menu-interaction.e2e.test.ts | FLOW | Select keyboard/mouse choice, validation focus; narrow test also asserts End+Enter selects value | - | no | no | yes (LABEL-01) | no |
| sessions-workbench.e2e.test.ts | FLOW | Session paging, scope saves, late search refusal and recovery | - | no | no | yes (QEA-109) | no |
| settings-viewport.e2e.test.ts | FLOW | Settings cancel, failed retry, pending save and rule persistence | - | no | no | yes (POLISH-29) | no |
| shelf-plugin.e2e.test.ts | FLOW | Shelf opens, extracts PDF and keeps tokens | - | no | no | yes (AC-22) | no |
| side-panel-browser.e2e.test.ts | FLOW | Browser input refusal, crash recovery, tokens, cookies and screencast frame sizes | - | S-16 | no | yes (BROWERR-01) | no |
| side-panel-narrow-stage.e2e.test.ts | FLOW | Mostly width checks but also clicks open/close side and status protocol paints ring | - | no | no | yes (RING-07) | no |
| side-shelf-in-hand.e2e.test.ts | FLOW | Selection in hand follows panel; hover asks flash events and writes nothing | - | S-30 | no | no | no |
| skill-authoring.e2e.test.ts | FLOW | Skill authorship flows on the capability page | - | no | no | yes (PWA-103) | no |
| skill-picks.e2e.test.ts | FLOW | Skill panel changes settings, undo, failure in place, redo hand-back; Skill line shown or absent | - | no | no | yes (POLISH-19) | no |
| split-divider.e2e.test.ts | FLOW | Divider drag, Escape cancel, keyboard keys change ratio, saved to localStorage, failure toast | - | no | no | yes (QEA-179) | no |
| status-ring.e2e.test.ts | FLOW | Mostly visual ring states, but checks animation pause on hide and pending-navigation indicator clearing | - | no | no | yes (RING-01) | no |
| stream-text.e2e.test.ts | FLOW | Streaming updates keep DOM nodes and user selection, reopen does not replay, HTML preserved | - | no | no | yes (SYS-04) | no |
| subtask-conversation-board.e2e.test.ts | FLOW | Has layout checks but also IME no-submit, history reread, stop actions, disabled input after denial | - | no | no | yes (B58-02) | no |
| subtask-conversation.e2e.test.ts | FLOW | Child conversation ownership, receipts and read lifetimes | - | S-content-html | no | yes (B58-01) | no |
| subtask-questions.e2e.test.ts | FLOW | Question form validation error, focus, submitted answers and cancel on switch | - | no | no | yes (SAI-06) | no |
| subtask-reviews.e2e.test.ts | FLOW | Review approval submits correct version and path, abort on switch, no late refresh | - | no | no | yes (SAI-06) | no |
| subtask-unavailable.e2e.test.ts | FLOW | Localized placeholder text and retained replies are shown (screenshot is only saved, not compared) | - | no | no | yes (SAI-03) | no |
| surface-cross-positions.e2e.test.ts | FLOW | Inbox and attention actions execute, save, restore, refuse re-execution; keyboard and menus | - | S-im-discussion-objects,S-surface-slots,S-protected-position-commands | no | yes (IUI-02) | no |
| surface-home-workbench.e2e.test.ts | FLOW | Create Goal form writes once, navigation, refresh source, focus, language reload | - | no | no | yes (AC-23) | no |
| sync-consent.e2e.test.ts | FLOW | Consent dialog keeps errors and saves only an explicit choice | - | no | no | yes (PCSYNC-02) | no |
| tab-reorder-preview.e2e.test.ts | FLOW | Drag reorder result order and guard cleanup after drag are asserted | - | no | no | yes (PTG-03) | no |
| tab-split-drop-preview.e2e.test.ts | FLOW | Drops split or do not split panes; pane counts after drop asserted alongside preview sizes | - | no | no | no | no |
| tab-strip-scheme-a.e2e.test.ts | FLOW | All-tabs menu opens and lists tabs by group, failed-plugin and gone-tab states with actions | - | no | no | yes (PFG-22) | no |
| task-grants-page.e2e.test.ts | FLOW | Grants page revokes categories and tasks, rereads only when changed | - | no | no | no | no |
| todo-draft-recovery.e2e.test.ts | FLOW | Failed save keeps fields, retry and discard, two-tab merge conflict | - | no | no | yes (DRAFT-01) | no |
| todo.e2e.test.ts | FLOW | Reminders act, organize results ticked and added; selecting a batch by id scrolls it into view | - | no | no | no | no |
| touch-targets-dark.e2e.test.ts [V] | FLOW | Borderline: mostly 44px target sizes, but the shared fixture also checks phone arrow keys move focus in the side list (ISSUE-30, POLISH-05) | - | no | no | no | no |
| touch-targets.e2e.test.ts [V] | FLOW | Borderline: mostly 44px target sizes, but the shared fixture also checks phone arrow keys move focus in the side list (ISSUE-30, POLISH-05) | - | no | no | no | no |
| truncation-tip-desktop.e2e.test.ts [V] | FLOW | Borderline: truncation crawl at 1280px that hovers each cut text and checks the tooltip shows it whole | - | no | no | no | no |
| truncation-tip-mobile.e2e.test.ts [V] | FLOW | Borderline: truncation crawl at 390px that hovers each cut text and checks the tooltip shows it whole | - | no | no | no | no |
| truncation-tip.e2e.test.ts [V] | FLOW | Tooltip appears on hover, keyboard focus and touch press-and-hold, and a held-back title comes back | - | no | no | yes (VUX-05) | no |
| ui-audit-browser.e2e.test.ts | FLOW | Pane surfaces after close, search hits, menu focus return plus some layout checks | - | no | no | yes (WLN-16) | no |
| ui-request-client.e2e.test.ts | FLOW | Request helper reads/writes/fails, copy diagnostic ID, withdraw directory grant | - | no | no | no | no |
| visual-surfaces.e2e.test.ts | FLOW | Screenshot-harness readiness test; also checks files list loading state and loaded material (unsure, kept) | - | no | no | yes (QEA-144) | no |
| work-brief-page.e2e.test.ts | FLOW | Security: untrusted markup in titles builds no element and runs nothing | - | no | no | yes (POLISH-82) | no |
| work-line-acceptance.e2e.test.ts | FLOW | Accept, return with reason, change requirement; API reads and review references asserted | - | no | no | yes (APR-15) | no |
| work-records-settings.e2e.test.ts | FLOW | Drives real pause, retention, clean-up; search locate records ui.locate | - | no | no | yes (EC-13) | no |
| workbench-browser-targets.e2e.test.ts | FLOW | Upload isolation, site grant decisions, Host rejection, focus return, alerts | - | no | no | yes (BBA-01) | no |
| workbench-current-tabs.e2e.test.ts | FLOW | Tabs and splits restore, stale tabs discarded, navigation entries and dialogs | - | no | no | yes (FORMAT-01) | no |
| workbench-deferred-clients.e2e.test.ts | FLOW | Client mounting, late dialogs blocked, reload and retry behaviour | - | no | no | yes (PG-070) | no |
| workbench-frame-container.e2e.test.ts | FLOW | Drag handles add blocks, child messages refused, references and state isolation | - | S-30 | no | yes (CURSOR-01) | no |
| workbench-pane-feed.e2e.test.ts | FLOW | Pane navigation, form preserved on merge, titlebar tabs hidden/shown state after refresh | - | no | no | yes (RAC-2687) | no |
| workbench-tab-workspace.e2e.test.ts | FLOW | Adding tabs keeps existing ones; placement card opens Goal view | - | no | no | yes (PTG-01) | no |
| workflows-action-steps.e2e.test.ts | FLOW | Creates workflow, writes material, undo step, keeps original words | - | no | no | yes (FSS-36) | no |
| workflows-handoff-ownership.e2e.test.ts | FLOW | Handoff previews, drafts kept on refusal, retries reach target once | - | no | no | yes (QEA-60) | no |
