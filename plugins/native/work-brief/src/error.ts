import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";

/** Work Brief's own error codes, every one `work_brief.<reason>`; the kind decides the status at the Host's edge (SDK `actionHttpStatus`). */
export const workBriefErrors = defineErrorCodes("work_brief", {
  /** The brief or version is not there, or not in the caller's scope. */
  not_found: "not_found",
  /** The brief changed since the caller read it. */
  conflict: "conflict",
  /** The input's shape is wrong: a sentence told by the person that carries cites, an unknown choice. */
  invalid: "invalid",
  /** The object of a next step moved on, or its action is no longer offered: the old card does not run. */
  option_stale: "conflict",
  /** The service this needs (the Home library, the artifact store, the action directory) is not given here. */
  unavailable: "unavailable",
});
