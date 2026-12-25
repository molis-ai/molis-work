# Knowledge

**In plain words:** any Agent in a project uses the same set of actions to find material and read the original by section. The material still belongs to the plugins; this service only points the way and reads on the Agent's behalf.

**Category:** a platform product service ([System Architecture §3](../system/ARCHITECTURE.md)). The material catalog is composed from the search sources that plugins have declared, and the body is always read from the owning plugin. The location is `horizontal/knowledge`.

**Provides:** the system actions below. The provider is `system.knowledge` and the permission is `knowledge:read`. The audiences are `user`, `agent`, `workflow`, `mcp` and `plugin`.

- `knowledge.list`: lists cards by source; may carry `related_to` to rank by relevance. The next page starts at `next_cursor`, until it is null. A page can be short or empty before that, because pieces their owner no longer has active are left out of it. `more: true` on the last page says that a source is still being listed for the first time, so this is not all of it yet.
- `knowledge.search`: searches cards. When results that contain every word are not enough, it adds those that contain only some of the words and marks them `related`.
- `knowledge.outline`: the section tree with a one-sentence summary for each section.
- `knowledge.read`: one stretch of the original, by section together with its subsections, by line or by position.
- `knowledge.grep`: searches line by line for literal text and alternative words. The range is the named material, a path pattern in the working folder, or the whole project; it may report only which files have a match. When only one file is named, `from_line` continues from the last `next_line`.
- `knowledge.glob`: finds files in the project's working folder by path pattern. It reads through the Host's working folder, under the caller's authorization.
- `knowledge.locate`: the project's text model reads the section tree of the material the caller named, and picks sections by title and summary. The caller may use `max_data_chars` to set this call's material budget, and `omitted` reports the number of whole sections beyond the budget. If the budget is left out, the full section tree is given.

A plugin that wants to call these goes directly through `services.actions.invoke` (whether it may call is decided only by the Unified Permission Service) and declares `knowledge:read` in `permissions` (sample: `plugins/native/coding/src/manifest.ts`). What the plugin reads this way is within the project owner's authorization, and the receipt is still recorded under the plugin's own call. For the person's own management there are `knowledge.cards`, `knowledge.card.edit`, `knowledge.card.exclude` and `knowledge.organize` (`user` only, permission `knowledge:manage`). In the background, the project's text model organizes cards and outlines per version of each material (prompt `knowledge.organize`), and each project has a daily quota.

**Kept from AI:** once the person sets a piece aside (`knowledge.card.exclude`), no call that answers a model is given it, whichever action it uses. The action gateway asks one check (`aiReadingAuthority`, wired in `project-host.ts`): a query that names the piece is refused with `knowledge.excluded`, and a list or a search comes back without it. A call answers a model when an Agent or an MCP client makes it, when a plugin makes it inside such a call, or when the Host reads as the person for a round (`for_model` on the call: what is open beside the Assistant, what was picked with @, a handover to an executor). The bar of suggested actions sends the judgment no word of it either. The person's own reading, export and editing are unchanged, and so is a workflow's or a plugin's own work that answers no model.

**Technical state:** the Home's `home/home.db` (three `knowledge_*` tables): one card per material (fields written by the model and fields edited by the person are recorded apart), the daily organizing usage, and the usage record for reading originals (`knowledge.receipts`, 30 days). The full-text index of the card's own words (title, description, keywords, section summaries) is in the rebuildable `search/search.db`, with the same tokenizing as system search, refilled from the cards in `home.db`. No body is stored. For a long material, the owner's `next_cursor` is passed back page by page under the original caller's permissions, up to the end of the text of the same revision. In one Agent turn (the `call_id` the Host gives), at most 60,000 characters of original text can be taken. When they are used up, the call returns `round_chars_left: 0` with the remaining amount.

**Does not own:** a plugin's tables and body; the search index (`horizontal/search`); granting of permission; model calls.

**Current source and Goal:** `horizontal/knowledge`; the Host wires it in `apps/local-host/src/knowledge-actions.ts`. See `specs/archive/project-knowledge/spec.md`.
