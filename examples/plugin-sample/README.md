# Molis Work local plugin sample

This directory is not in the production workspace and does not enter the product release chain. It is a plugin sample with no version number. It imports only the public SDK, and it does not read repository internals, the person's files or Runtime configuration. It does not request the network or share anything to a Team automatically.

One Manifest declares the local service `sample-notes` with `connection_services` and the `sample-results` source with `integrations`. `start` returns `sources["sample-results"]` together with the action handlers. Polling reads the saved counter and needs no account.

The sample's Manifest registers four core actions. `health` offers a public health query. `results.read` reads the local person's private counter and the latest personal Artifact. `results.publish` saves the next version with `services.fixedVersions.fix` (the plugin stores that version itself; the Artifacts library records only a reference). `results.preview` turns a saved version into readable text, which is the preview that a produced artifact type must have. The handlers use the same contract as the Manifest directly, and every call goes through the shared service and the install permission checks before and after.

It also declares what a built-in plugin can declare, using the same SDK and contracts. `notes.create` is a blank create that takes no materials and has a starting point (`start`). The five `attach.*` actions are the platform-shaped "attach to…" relation (`definePlacementRelationAction`; each declares its own role in the linked `note` with `placement_relation`), so other objects can be attached to the sample notes. `resume.summary` is read by an external Agent when it resumes a session. `notes.clear` runs only after the person confirms in the platform's trusted decision, and `notes.clear.review` supplies the original object to look at when confirming. `settings_entries` declares one settings section, read and written through `settings.read` and `settings.write`. The sample also exports `onDue` to demonstrate the `services.due` due callback. `helper.run` has the note helper write one note, using the person's own words as the `goal`. `helper.write` is the action through which it hands in the result. `helper.check` is the goal check declared by `agent.conversation_board`: the goal counts as met only when the note was really saved. If the model only says it has written the note but did not write it, it keeps working. Each role of the same relation is held by only one action, and the relation must have a list that says what the other end is. The Manifest checks all of this as a whole when it is parsed, and the handlers are bound to the declarations with `bindActionHandler`.

A saved version is an artifact in the Artifacts library. So the Manifest's `artifacts.produces` gives this type a display name (`title`) and a `preview` that points to `results.preview` ([artifact type declaration](../../docs/platform/PLUGIN-DEVELOPMENT.md#artifact-type-declarations)). The check runs when the Manifest is parsed. If either is missing, `pack`, install and local development runs all refuse.

The UI reads separate language packs from the Manifest's `ui.locales` (`locales/{en,zh,ja}.json`). `plugin dev` lists three pages (main area, review table and detail) and checks the languages. When the workbench is visible, it calls the default export of [client.mjs](client.mjs) in an isolated frame. The main area takes the first batch of notes declared by the Manifest from `host.view.initial.data`. It declares a `cursor` for paging in `stage_data.read_input`, and later pages use the same query identity through `host.view.readData({ input: { cursor }, signal })`. A refresh starts again from empty input. The two side views use `host.mount.surface` to pick their own entry and query. Packing includes the whole `locales/`, which `molis-work plugin pack` checks. After a crash the original counter is restored. Uninstall withdraws the actions and the UI, and Artifacts that were already exchanged are not deleted.

The health query can be granted separately to MCP and workflows. The two personal-result actions allow only the local person's entry and check the real caller through `bindOwnerPluginAction`. An external client identity cannot borrow the personal data of the person who started it. The sample does not claim to have solved the ownership of personal Artifacts across callers.

## Try the two side views

Build at the repository root, then use the test project that already exists in the [isolated development Home](../../docs/cli-and-development.md). In the same environment run `molis-work plugin pack examples/plugin-sample sample.bundle.json`, then install it with `molis-work plugin install sample.bundle.json <project ID>`. Open "Local Plugin Sample" in the project.

1. Click "Note checklist", then click "New sample note" in the main area. The side panel uses `host.scope.whenVisible` to read `notes.list` while it is shown and to subscribe to `host.onRefresh`, and unsubscribes while it is hidden. `notes.create` notifies only the main area and the list.
2. Check the first note. `data-dimmed` on the row fades its text, and no style declaration is needed. Check "Show pending only", then create another note. After a refresh, reopen the list: it still shows only the second note. The filter preference is saved locally by `host.placeKey`, and the handled mark is saved by note ID.
3. Open "Current note" from the side panel. Whichever note the main area selects, the side panel reads that note's title and number. Select A, B, A in turn: `mountDetail` uses the object, `context_epoch` and the request sequence number to discard a late receipt. Then click the second note from the workbench directory. The main area locates the radio button by `ui.record_row`, and the side panel should also switch to the second note. After the person leaves this plugin's object, the workbench hides this entry.
4. Split the main area to the right and select a different note in each of the two main pages. Move one of them to the side panel and back, and check that the selection follows the original tab while the other stays put. What moves is the main page of the note. The list and "Current note" are still separate tools.
5. Disable the plugin in the project, and the two views are taken down with it. The workbench may keep a "Removed" placeholder where they were open. After enabling it again, open the list, confirm the notes are still there, then uninstall.

Compare with `ui.views` in the [Manifest](manifest.json), the `views` returned by the [service entry](index.mjs), and the [side view integration notes](../../docs/platform/PLUGIN-DEVELOPMENT.md#side-views).

## Verified ways to run

For the direct way to run it, see the [plugin development guide](../../docs/platform/PLUGIN-DEVELOPMENT.md). `molis-work plugin dev` accepts a source directory and a separate development state directory.

The SDK version is currently the repository development version 0.0.0 and is not claimed to be published to npm. Install the local tarball from the same build, and do not rely on a release with the same name existing in a registry.

## Module split

- Plugin SDK: the author API and Manifest definitions.
- Plugin Runtime: install identity, permissions, lifecycle and private storage.
- Official Artifacts Plugin: binds the current person and project, then produces and consumes concrete versions. The Artifacts Module still maintains the content rules.
- UI Host: registration and mounting. Local Host takes the UI down on stop or failure.

The result machine is declared in `manifest.json`. Its initial `empty` state and subsequent `saved` state both come from the persisted private counter. The publish action checks the transition with the SDK before writing. `molis-work plugin pack` reports advisories for declared machines and manifest fields.

## In this repository

- The [installed-package test](../../tests/plugin-sample.e2e.test.ts) checks refresh, split, move to the side panel, and disable and enable, and uses a controlled receipt to reproduce out-of-order replies. The [placement test](../../tests/plugin-place-key.e2e.test.ts) separately checks moving the object back and the embedded lifecycle.
- After a build, run `node scripts/run-tests.mjs --jobs 1 tests/plugin-sample.e2e.test.ts`. The test packs the installed package in an isolated Home and operates the workbench. It actually runs the CLI `create` and `pack`, pnpm pack and an offline install of the SDK/Contracts tarballs. It runs through the app CLI in a separate process, restores the counter, and checks permission refusals and protection of ordinary directories. Another real Host call chain checks crash, recover and uninstall.
- `tests/plugin-sample-equal-standing.test.ts` runs this sample in a project of a test Home, checks that the person can use these declarations, and reads its resumption summary through MCP.
- This sample is not a substitute for a user-level E2E of the whole product.
