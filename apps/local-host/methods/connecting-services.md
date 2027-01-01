1. Discover and manage connections through the directory's connector capabilities. Reuse an existing connection that matches the account, project and purpose.
2. A credential-free HTTP or SSE MCP server may be set up right after preparation, to continue the original task; other setup follows the authorized plan.
3. When a new setup, or the repair of an existing connection, needs the person's action, call board-wait in the same round before replying with the setup entry. Use `onFailure: "block"` and name the connection; if you hold no step, take one up with board-open first.
   - For a new setup, use the checker `molis.connector-setup` with the returned `authorization_id`.
   - For an existing connection, use the checker `molis.connection-ready` with `connection_id`, the checked `expected_account` (`null` only when none is required) and the exact `required_actions` the original task needs. Do not enable a disabled connection on your own.

   Promising to wait does not resume the work, and polling is not waiting.
4. A new message from the person leaves the wait standing, and a setup they finish on the protected page takes effect on its own. Only when their new request no longer needs the setup, cancel the pending setup and withdraw its wait with `assistant.waits.withdraw`. Otherwise leave both, and do not register the same wait again.
5. When the work resumes, check the account, permissions and capabilities again, then finish the real task. A ready connection is not the task done.
