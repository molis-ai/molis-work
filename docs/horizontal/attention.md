# Attention (what waits on the person)

**In plain words:** a message to answer, a goal that needs a decision, a plan to look at. The plugin the thing belongs to says that it waits; the platform shows all of them as one list and remembers what the person did with each.

**Authoritative package description:** [`horizontal/attention/README.md`](../../horizontal/attention/README.md) (package name `@molis-ai/molis-work-service-attention`). What an entry is, and who writes it: [Attention & Resumption](../modules/attention-resumption.md).

## Provides

- `attentionReader`: the one reading of a partition's entries, over every owner, with the person's handling laid over each. Plugins reach it through `services.attention`; the Inbox, the home page and the overview use the same one.
- `handleAttentionEntry`: what the person did (done, put aside, opened again), kept in `attention_dispositions` in the partition's main database ([HOME-DATA.md](../system/HOME-DATA.md)).
- `attentionChanged`, `onAttentionChange`: that something may have changed, said once; pages read again when they hear it.
- The sync of both: `attentionCollection` for an owner's entries, `attentionContentReplicationDefinition` for the handling.

## Does not own

The entries, which are in each plugin's own library. Which plugins are owners now, their permission and their files: the Host finds them ([`attention-owners.ts`](../../apps/local-host/src/attention-owners.ts)) and passes them in. The service plugins call and the page's route are the Host's too.

## Current source and requirements

What must be refused: [S-68](../system/security-invariants/S-68.md), [S-attention-handling](../system/security-invariants/S-attention-handling.md), [S-132](../system/security-invariants/S-132.md).
