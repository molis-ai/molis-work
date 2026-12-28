# @molis-ai/molis-work-plugin-probe

This notes plugin is a test fixture for comparing a plugin's lifecycle under two distribution methods. It is not shipped with the app and is not part of the daily development workspace.

## In this repository

The [lifecycle comparison test](../../tests/probe-plugin.test.ts) uses this plugin.

The test copies this directory into a repository copy as `plugins/native/probe`. The workspace packer reads `src/registration.ts` directly. When packing, `prepare-package.mjs` writes the same declaration, methods and Agent prompts into the files the packer reads, and `molis-work-plugin pack` compiles `src/index.ts` and `src/client.ts`. The original app installs the package with `molis-work plugin install`. Each side uses its own temporary Home.

### What the probe covers

- Under both distribution methods, the isolated frame runs the same `src/client.ts`. The [browser test](../../tests/probe-plugin.e2e.test.ts) covers the first read, opening the side panel, refreshing the two frames separately, and withdrawal after disable. The client keeps the note's original runs of spaces and line breaks, and after a refresh the focus stays on the action button. Both installs load the shared stylesheet and their own packaged `client.css`. The packer writes the stylesheet from `src/styles.ts` through `prepare-package.mjs`. The default notebook can be set at two levels, personal and project, and a project that clears its override inherits the personal value.
- Create a note and undo its creation with the single-use receipt. Search for and share another note, and check the action, route, file, event, port, artifact preview, notification and due registrations. The plugin declares a background job, methods, Agent prompts, a marketplace category and three languages (en, zh, ja). After a project is closed, the note sync collection can still be discovered.
- The note source that needs no account offers a typed-in address and presets in the same form, and continues with ETag.
- The plugin's own service binds the note source, pulls once and does a web search. Its document reader expects a JSON object with the original `title` and `content`. Neither the document reader nor the mail reader imports a failed response. The probe answers with fixed data and checks that the source knows only whether an account exists and cannot get a connection id or credential reference.
- Only in the test copy, `src/personal.ts` builds a personal-scope plugin with no page. A source can be bound before any project is opened. Both a project and the personal space can call the same action, and after it is disabled in the project, the personal space can still call it and sync.
- Rebuild the plugin with a changed manifest name and restart the Host; disable, enable, revoke permission, recover, uninstall with data kept, reinstall and try export. Both sources run through [the same script](../../tests/fixtures/probe-lifecycle.mjs).

### Verify after a change

`node scripts/machine-slot.mjs run browser --label "probe" -- node scripts/run-tests.mjs --jobs 1 tests/probe-plugin.test.ts tests/probe-plugin.e2e.test.ts`

The test compares both runs, then checks each step against the expected behavior. That second check catches a regression even if it affects both distributions in the same way.
