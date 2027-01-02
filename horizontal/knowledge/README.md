# Project knowledge

The catalog of materials that every Agent in a project shares, and how it is read: find materials through system search, read the original from the plugin that owns it, read piece by piece by section or position, and search line by line across several materials. Agents and MCP clients use their own grants. Plugins with `knowledge:read` use the project owner’s grants for catalog sources. Workspace files always require the caller’s own access. This service does not store the body text; cards only point the way.

Package name: `@molis-ai/molis-work-service-knowledge`. A workspace-internal package, used through the repository build and Host assembly.

## A typical call

The Agent looks step by step, the way it looks for things in a codebase (spec §6.2). `knowledge.list` shows what the project has. `knowledge.search` takes words and returns cards. `knowledge.grep` finds exact lines (without naming materials it searches the whole project, and it can also return only which materials have a match and how many lines each). `knowledge.outline` shows the section tree. `knowledge.read` reads the original by section (with its subsections) or from a given line. `knowledge.locate` lets the project's text model look at the section trees of several materials and pick sections for a question (`src/index.ts`). `knowledge.glob` finds files in the working folder. The Host ([apps/local-host/src/knowledge-actions.ts](../../apps/local-host/src/knowledge-actions.ts)) registers these actions as the provider `system.knowledge`, assembled in the same place as system search.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | `KnowledgeService`, workspace glob/read helpers, source-state reader helpers, and `knowledge.locate` (`locateSections`, `knowledgeLocateData`) |
| [src/context.ts](src/context.ts) | Shared call access (`KnowledgeAccess`, `knowledgeReader`), project/abort/subject guards, `knowledgeErrors`, piece refs (`knowledgeRef`, `namedSubjects`), and `RoundBudget` |
| [src/ai-reading.ts](src/ai-reading.ts) | `aiReadingAuthority`: what a call that answers a model may be given of the pieces the person keeps from AI, for any owner's action; the action gateway asks it |
| [src/text.ts](src/text.ts) | Pure sectioning (Markdown headings; else Chinese, English or digit-numbered titles; by paragraph when there are none), read ranges, line-by-line search, and loose reciprocal-rank recall (`relatedCards`, `relatedFirst`) |
| [src/glob.ts](src/glob.ts) | Path-pattern matching for `knowledge.glob` and `knowledge.grep` (`pathPattern`, `nameMatches`) |
| [src/organize.ts](src/organize.ts) | `KnowledgeOrganizer` (catalog reconciliation, draft generation, daily quota) and `KnowledgeCards` (person-facing card management) |
| [src/cards-store.ts](src/cards-store.ts) | The card database: `knowledge_cards` in `home.db` and the card words in `search/search.db` (`KNOWLEDGE_HOME_TABLES`, `openKnowledgeCards`) |

## Local development

Run these commands from the **repository root**, with Node.js 24+ and the pnpm the repository configures.

```bash
pnpm --filter @molis-ai/molis-work-service-knowledge typecheck
pnpm --filter @molis-ai/molis-work-service-knowledge build
```

## Development requirements

After a source that uses the object state protocol is archived, both kinds of card stay as missing; the cards are cleared only when the current owner states deleted explicitly. A missing state, an unavailable source, a revoked grant or a temporarily absent source never pretends to be a deletion. When an old opaque curated version cannot be proven the same as the new material, the card and its original version are kept and shown as failed, until the person makes the original explicit "re-curate" request; nothing is migrated automatically and no model is called. A state marker is not a grant and not a fact of a historical install generation.

read, outline, grep, locate, an explicit subject, an old ref, and this turn's bounded list, search and Agent opening catalog all pass through the current source-state gate. The owner resolves each read under the appropriate grants described above. `total` and `sources` describe the authorized catalog snapshot. Each result on this page is checked again before delivery. After filtering, it does not say "all listed". The service rechecks local AI exclusions synchronously after asynchronous owner checks and at model dispatch for section selection. This does not establish an atomic snapshot of all remote source states. Reading the original still checks the source again. Direct regressions: `tests/knowledge-source-retention.test.ts`, `tests/knowledge-cards.test.ts`.

- Owns: the lookup results for materials (cards), sectioning by the body the owning plugin has now, reading the original by section or position, and line-by-line search in the materials named; only inside the caller's own project.
- Does not own: plugin tables and body text (each plugin's object reader), the index (`horizontal/search`), granting permissions (the action service and each entry), model calls (later curation goes through `horizontal/agent-host`).
- Public entry: `@molis-ai/molis-work-service-knowledge` (`src/index.ts`, exported through `dist`; do not deep-import into `src/`); contract `@molis-ai/molis-work-contracts/services/knowledge`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (subject resolution, pagination, error handling, localization and whole-character truncation), `@molis-ai/molis-work-storage` (the SQLite, search tokenizer and FTS statements used by the card database [src/cards-store.ts](src/cards-store.ts)). The full-text and overview index and the SEL adapter belong to `horizontal/search`. The tokenizer and FTS statements that search and knowledge share (`packages/storage/src/search-store.ts`) deliberately stay in storage. The Host passes system search in as a port; this package does not import the search package ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - Each catalog read uses the authorized subject reader (`retainActionAuthority`). An explicit refusal by the owner keeps its error code.
  - It reads only materials in the caller's own project; a caller with no project is refused (`knowledge.scope`), and a lookup result carries nothing from the personal space or another project.
  - A search card includes the source, title, matching hint (up to 160 UTF-16 units), and any available brief and keywords. For the original text use `knowledge.read`, which returns `layer: "original"` and the version actually read.
  - Line-by-line search matches literal text only and takes no regex. It goes page by page through the materials the caller can read, showing up to 400 UTF-16 units per line plus ellipses where the excerpt is clipped.
  - It stores no body text or read results.
- The catalog supports a "no longer there" conclusion only for sources it has listed completely. For sources that Search's `unsettled()` lists (the index is empty after a Home restore, the first pass is unfinished, or sync failed), the cards are kept as they are: not deleted, not marked missing, not re-curated. When there is no catalog to rely on (no owner grant, or shutting down), the whole turn makes no judgment. When the listing was complete and the entry is really gone, the existing cleanup runs as before. Both entries, opening a card and background curation, go through `reconcile`; for the regression see BL-knowledge-restore-partial-catalog in `tests/knowledge-cards.test.ts` and `tests/knowledge-fresh-catalog.test.ts`.
- The trusted catalog for background curation is injected by the Host through Search's public indexedCatalog; Knowledge does not read Search's implementation. Each material keeps its original source sync check. After the model returns, it rereads the current catalog and revision and rechecks the original check; after a revoke, a disable or a re-registration, it commits neither the old draft nor a business-failure ledger entry.
- Background curation reads each current source and its exclusion state one by one. Project deletion first cancels curation, then storage clears the records; a late catalog or model result writes nothing back. Within one turn, read and grep allocate the quota synchronously after the grant recheck and save the receipt; a refused call spends no quota. For the interleaving regressions see `tests/knowledge-cards.test.ts`, `tests/knowledge-reads.test.ts` and `tests/security-invariants-knowledge-lifecycle.test.ts`.
- Run after a change: `node scripts/run-tests.mjs tests/knowledge-service.test.ts tests/security-invariants-knowledge.test.ts tests/knowledge-locate-budget.test.ts`
- Related handbooks: [docs/horizontal/knowledge.md](../../docs/horizontal/knowledge.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and wiring](../../docs/SSOT-MATRIX.md)


The status above tracks the architecture implementation scope; the current behavior is defined by this package's public entry, its callers and the matching tests.

The listing caller sets the page size and offset. Named card lookups pass one JSON parameter to SQLite and match the full set of subject keys, including collections larger than SQLite’s expression-depth limit.

Knowledge cards keep the full title, brief, distinct keywords and section notes. Read receipts stay with the project until the project is deleted. They are not pruned by age or count.

`knowledge.locate` sends every named, readable outline. When supplied, `max_data_chars` measures the fenced question and complete sections in code points. `omitted` counts the unread sections in those outlines.
