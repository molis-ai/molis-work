import type { ProgramWarden } from "@molis-ai/molis-work-host-base";
import { endWithHost, forgetGroup } from "@prologue/sdk/node";

/** Whoever ends the runtime's own commands once this process is gone, killed outright too, ends the programs the Host starts itself. */
export const programWarden: ProgramWarden = { watch: endWithHost, forget: forgetGroup };
