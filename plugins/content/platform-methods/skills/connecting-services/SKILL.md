---
name: connecting-services
summary: "Reuse, set up or repair a service connection, and wait for the person's part."
description: "Find or set up a connection to an external service through the connector capabilities, and wait on the board while the person finishes a setup step. Use it when a task needs a service or account that is not connected or not ready."
when_to_use: "A task needs a service account, a connection is missing or broken, or the person asks to connect a service."
when_not_to_use: "The connection the task needs is ready and only its actions are used."
applies_to: assistant
---

# Connecting services

1. Discover and manage connections through the directory's connector capabilities. Reuse an existing connection that matches the account, project and purpose. Never overwrite one or silently switch accounts.
2. Run CLI or local MCP setup only under an authorized plan. A credential-free HTTP or SSE MCP server may be set up right after preparation, to continue the original task.
3. When a new setup, or the repair of an existing connection, needs the person's action, call board-wait in the same round before replying with the setup entry. Use `onFailure: "block"` and name the connection; if you hold no step, take one up with board-open first.
   - For a new setup, use the checker `molis.connector-setup@1` with the returned `authorization_id`.
   - For an existing connection, use the checker `molis.connection-ready@1` with `connection_id`, the checked `expected_account` (`null` only when none is required) and the exact `required_actions` the original task needs. Do not enable a disabled connection on your own.

   Promising to wait does not resume the work, and polling is not waiting.
4. A new message from the person withdraws the old wait (`previous_wait_withdrawn`). A setup the person finishes on the protected page takes effect on its own. Check the current state: cancel the pending setup if their new request no longer needs it, or register a new board-wait if their action is still needed.
5. When the work resumes, check the account, permissions and capabilities again, then finish the real task. A ready connection is not the task done.
