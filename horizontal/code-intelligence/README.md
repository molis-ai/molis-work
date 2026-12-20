# Code intelligence

Language servers for one folder. This package starts the server a file type needs, asks it for a symbol's definition and references, formats and checks a proposed write before the person reviews it, and says which languages a folder uses and whether each one's program is here.

Package name: `@molis-ai/molis-work-service-code-intelligence`. It is an internal workspace package. The Agent Host gives a round its lookups and write checks (`horizontal/agent-host/src/adapters/prologue-round-extension.ts`); the Host reads one file's symbols for Coding's `@` picker (`apps/local-host/src/workspace-languages.ts`).

## A typical call

`createCodeIntelligence({ servers, rootPath, findProgram, say, protectedPath })` returns one owner's servers. Nothing starts until the first lookup or check, and `close()` ends every server it started. `say` gives the words a lookup answers with: they are the caller's registered prompts, so this package holds no text written for a model. `protectedPath` is the caller's floor (C-03): credentials, `.git` and installed packages are never opened or shown to a server.

## Where to read the code

| File | Purpose |
| --- | --- |
| [src/code-intelligence.ts](src/code-intelligence.ts) | `createCodeIntelligence`, the built-in servers, and reading `language-servers.json` |
| [src/lsp-client.ts](src/lsp-client.ts) | One server over stdio: framing, handshake, deadlines, shutdown |
| [src/write-check.ts](src/write-check.ts) | Formats a proposed text and reports only the errors it brings |
| [src/symbol-page.ts](src/symbol-page.ts), [src/symbol-words.ts](src/symbol-words.ts) | A lookup's pages, and the sentences the caller supplies |
| [src/readiness.ts](src/readiness.ts) | Which languages a folder uses and which programs are installed |
| [src/tool-fetcher.ts](src/tool-fetcher.ts) | The isolated download of a server the person allowed |
| [src/document-symbols.ts](src/document-symbols.ts) | The symbols of one open document |

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures.

```bash
pnpm --filter @molis-ai/molis-work-service-code-intelligence typecheck
pnpm --filter @molis-ai/molis-work-service-code-intelligence build
```

## Development requirements

- Owns: language server processes for one folder, symbol lookups, the check of a proposed write, what is installed, and the isolated download of a missing server.
- Does not own: which tool a model sees and its words (Agent Host), the person's `language-servers.json` file, finding a program on this machine, and the operating-system sandbox of a one-off server (all `apps/local-host`), the review card (Coding).
- Public entry: `@molis-ai/molis-work-service-code-intelligence` (`src/index.ts`, exported through `dist`); `./testing` is for tests only.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`. Direction: it does not depend on the Agent Host, the Prologue SDK, the Host, Modules or plugins ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants: (security invariant [S-code-intelligence](../../docs/system/security-invariants/S-code-intelligence.md))
  - Only real files inside the folder are read: both sides go through `realpath` first, and links that point outside, absolute paths and `..` are refused.
  - A path the caller protects is refused as written and again by its real location, for a lookup and for a write check.
  - Nothing is downloaded unless the person set `downloads` to `"allow"` and named a registry; a download never runs package scripts and never writes into the project.
  - A server never receives the platform's own `MOLIS_WORK_*` environment.
  - A check that could not run says "not checked" with its reason, never "no errors".
- Run after a change: `node scripts/run-tests.mjs tests/code-intelligence.test.ts tests/code-intelligence-download.test.ts tests/code-intelligence-readiness.test.ts tests/code-intelligence-write-check.test.ts tests/security-invariants-code-intelligence.test.ts`
- Related handbooks: [docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md) section 13; for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
