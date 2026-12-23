# Listener Host

> Physical location: the storage code for this part is in `plugins/native/feed/src/store/`, and the tables are declared by Feed's separate WAL partition database (`databases.partition`, at `<partition>/libraries/<plugin_uuid>.db`). The contract and behavior described here are unchanged. The contract types are in Feed's own public entry `@molis-ai/molis-work-plugin-feed/contract` (`plugins/native/feed/src/contract/`) and are no longer in the platform contracts package. The `RawEventAdapter` that an integration plugin hands over, and the `RssFetchReceipt` receipt for a public feed pull, belong to the platform, in `@molis-ai/molis-work-contracts/platform/plugin-source-pull`.

**Provides:** starts and stops listeners according to Source intent; keeps cursor/checkpoint/lease/retry/quarantine; calls the Integration Adapter to turn a Raw Event into a Signal Draft; advances the cursor after a Signals Receipt arrives.

**Technical state:** listener instance, cursor, durable raw delivery, attempt, backoff, health and crash recovery.

**Does not own:** Source configuration, formal Signals, decisions of Feed/Attention/Goal/Automation, Provider credentials or External Actions.

**Recovery rules:** the cursor cannot advance before Signals has accepted the Draft. Repeated delivery must be de-duplicable. Pause, process restart, out-of-order delivery and adapter upgrade must each have a clear recovery result.

**Current source and Goal:** the `ListenerHost` inside the Feed plugin (`plugins/native/feed/src/store/listener.ts`) manages the technical state. The Native Feed SourceScheduler and ConnectorSync orchestrate polling. The Local Host Web timer manages the runtime lifecycle. FD1/Cutover has completed the exit of the old path.

**FD1 current implementation:** `ListenerHost` already stores an independent cursor, lease, durable delivery, attempt, retry, quarantine and Run. A Raw Event is written to disk first and then handed to the Adapter to form a Draft. Only after a Signals Receipt arrives are the delivery confirmed and the cursor advanced. The same operation can resume after a restart, and a terminal replay no longer calls the Provider.

An async call may carry `signal` and `beforeEffect`. The Listener checks again after the Provider returns and before writing a failure record. When the receipt callback is asynchronous, the Listener checks again after it returns and before confirming delivery. With a shared commit, the callback must run synchronously inside that commit. After a refusal it accepts no new Signal, advances no cursor and writes no failure state afterwards; it only releases the active lease so that recovery can follow. The Feed Host also checks again against the source configuration snapshot, and shares an in-process lease per database, project and source, so that different factory instances do not pull twice.
