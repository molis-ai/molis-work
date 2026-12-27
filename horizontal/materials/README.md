# Materials

Reading what a person brings, for the Host, the Assistant and every plugin: a file, a page or a pasted link as text; the attachments of a conversation; the original files a plugin may read again; what a caller used recently, and where each material came from. The package is `@molis-ai/molis-work-service-materials`.

## Integration and boundaries

**Files** (`material-extraction.ts`). Text is decoded in the process by the SDK's `fileText`; HTML, PDF, Office files old (`.doc`, `.xls`, `.ppt`, `office-binary/`) and new, OpenDocument/RTF/EPUB and imported documents are parsed in a worker of this package with its own memory cap, ended at once on cancel. The macOS helper reads images and scanned PDFs (Vision). `officeparser` runs with `ocr: false`, so its Tesseract is never installed or loaded (`pnpm-workspace.yaml`).

**Pages** (`material-source-providers.ts`, `material-source-reader.ts`). A public page is fetched hop by hop: each address is checked against the shared public-address table and the connection pinned to it, following the system HTTP(S) proxy and `NO_PROXY` ([Network access](../../docs/platform/NETWORK.md)). A page on this machine is read by `readMaterialLocalPage`, which never reaches a port the Host serves.

**Kept data** (`material-attachments.ts`, `material-origins.ts`). Conversation attachments and registered original files live in `home/home.db`, one row per owner and partition; attachment bytes are kept once by hash in `conversation-attachments/blobs/`. "Recently used" references live in the project database. The Host registers these tables (`home-stores.ts`, `project-database-schema.ts`).

What the Host hands over:
- a file a plugin hands in, with its handle already asked for without holding the Host while the plugin's worker is busy (`pluginMaterialSource` in `apps/local-host/src/plugin-material-handle.ts`). The package reads every handle alike and stops at the size limit, whatever size the handle states;
- the installed reader of a site, through `MaterialSourceOptions.siteReader` (`homeSiteReaders` in `apps/local-host/src/material-site-readers.ts`). Whether it may still read, and when a permission is withdrawn, stay the Host's to say;
- the action catalog, the project's folders and the file checks an origin read needs, through `MaterialOriginPorts`;
- where the native helper lies, through `hostProcess().nativeDirectory()` of `@molis-ai/molis-work-host-base`. The helper's source and build stay in `apps/local-host/native/materials`.

What stays with the Host: the materials pane's actions (`system-materials-actions.ts`), which need the project's runtime; and what the Host's own entry vouches for, a link a live route opened and the original file an import request offers (`material-entry.ts`).

## Development requirements

- Owns: text extraction (`extractMaterial`, `extractHomeMaterial`, `readWholeMaterial`, `readMaterialUploads`, `readMaterialHtml`), the parser workers and their bounds (`runMaterialWorker`), Office archive limits; page reading (`readMaterialSource`, `readMaterialLocalPage`); conversation attachments (`attachConversationFile`, `readConversationAttachment`, `forgetOwnedAttachments` and the rest); registered original files (`registerOriginalFile`, `readOriginalFile`, `readOriginalRange`, `releaseOriginalFile`); recent uses (`createMaterialRecentUses`); origins (`readMaterialOrigins`).
- Does not own: the materials pane's actions, route evidence and installed site readers (`apps/local-host`); a plugin's grants and the per-call checks of `services.materials` (`packages/plugin-runtime/src/materials-service.ts`); the native helper (`apps/local-host/native/materials`); project folders and file checks (`modules/projects`, `apps/local-host/src/workspace-files.ts`).
- Public entry: `@molis-ai/molis-work-service-materials` (`src/index.ts`) and, for tests that check a single reader, address rule or bound, `@molis-ai/molis-work-service-materials/testing` (`src/testing.ts`), both exported through `dist`; contract `@molis-ai/molis-work-contracts/services/materials`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-plugin-runtime`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`; `pdfjs-dist`, `mammoth`, `officeparser` and `fflate` for documents. Direction: a Horizontal Service; `apps/local-host` depends on it, and it depends on no app, module or plugin ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - A public page is read only from a checked public address, at every hop and redirect (S-10, `C-04`); a local page only from a loopback name, never a port of the Host (S-09, S-44).
  - An attachment is read only by the installation and partition that hold it (S-conversation-attachments).
  - An original file is read only while its registered path still leads to the same file, and a plugin never names a path (S-45, S-65).
  - An origin is read fresh under the caller's own grants; to a plugin, what it may not read and what is gone look the same (S-material-origins).
  - A parser never runs in the Host's own thread, except for plain text. A conversation reads a workbook or a deck as plain rows and slides through this package's own reader (`ooxml-extract.ts`, `plain` in `material-office-worker.ts`): it keeps sheet names and holds sheets a Markdown table cannot within the worker's memory. A page takes the Markdown of `officeparser`.
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/material-extraction.test.ts tests/material-documents.test.ts tests/office-binary.test.ts tests/assistant-attachments-ooxml.test.ts tests/jelly-source-providers.test.ts tests/security-invariants-conversation-attachments.test.ts tests/security-invariants-material-origins.test.ts`, and when original files or local pages change `tests/security-invariants-plugin-original-file.test.ts tests/security-invariants-plugin-local-page.test.ts`.
- Related handbooks: [Local Host](../../docs/platform/LOCAL-HOST.md), [Network access](../../docs/platform/NETWORK.md), [Security invariants](../../docs/system/SECURITY-INVARIANTS.md).
