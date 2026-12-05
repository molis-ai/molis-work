# #2604: the Inbox's cross-owner key — coordinator chose A (12-04)

Not the user's own words. The coordinator decided under "identity is plugin_uuid only" and decision 94 (same-name plugins coexist). B would let two owners' equal ids collide on subjects, scene events and work events.
Lands in #2604 before it is marked ready. Order stays: UUID-library cut → sync unknown-fields PR → #2604 ready.

Conditions:
1. One function to build the key and one to split it, both in the Inbox's own public contract; nowhere else builds or splits it by hand.
   - Split strictly: what precedes the first ':' must be UUID-shaped, else refuse.
   - No fallback to a bare entry_id. Old bare ids simply don't read; no migration.
2. The owner in the key is only for addressing, never a trusted identity. Who can read or handle an entry still comes from the call context and grants.
   - A plugin using another owner's key for setStatus / pages / judgment is refused; add a refusal test.
3. Dispositions and the incarnation comparison (the B1 change must follow) store and read by the composite key.
   - entry_id may itself contain ':' (split on the first only); add a test with ':' in entry_id.
   - Add a test with two owners holding the same entry_id side by side without overwriting each other.
4. Page data attributes, route params and the open surface id all use the same key; nothing shown to people exposes it.
PR body: state the scope (~100 sites, 15 files) and the impact on callers; update the actions/api snapshots in the same batch. After ready, the coordinator asks C to co-review this part and starts a full round.
