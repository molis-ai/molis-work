import { homeBinding } from "@molis-ai/molis-work-host-base";
import type { HostObservation } from "./observation-host.js";

/** The running observation layer of each Home in this process: what happens to a Home's data reaches it through its Home, not the Host object. */
const running = homeBinding<HostObservation>("observation");

export const liveObservation = (home: string): HostObservation | undefined => running.get(home);

/** Make `host` the Home's running layer; answers how to step down, which leaves a later layer of the same Home in place. */
export const setLiveObservation = (home: string, host: HostObservation): (() => void) => running.bind(home, host);
