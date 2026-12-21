import { homeBinding } from "./home-tables.js";
import type { HostSessions } from "./sessions-actions.js";

/** The running external-sessions service of each Home in this process. */
const running = homeBinding<HostSessions>("sessions");

export const liveSessions = (home: string): HostSessions | undefined => running.get(home);

export const setLiveSessions = (home: string, host: HostSessions): (() => void) => running.bind(home, host);

export function notifySessionsDirectoriesChanged(home: string): void {
  running.get(home)?.service.directoriesChanged();
}
