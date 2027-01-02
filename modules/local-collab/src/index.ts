import { openServerDatabase, transaction } from "./database.js";
import { Identity } from "./identity.js";
import { ServerEvents } from "./events.js";
import { ContinuityService, type ActionFactory } from "./continuity/service.js";
import type { ServerOptions } from "./http.js";
import { createImDomain, type ImDomain } from "./im/index.js";

export { SERVER_DATABASE_BASELINE } from "./database.js";
export type { ServerDatabase } from "./database.js";
export { Identity, memberClientId } from "./identity.js";
export type { Session, Member, Role } from "./identity.js";
export { ServerEvents } from "./events.js";
export { ContinuityService, progressInput, CONTINUITY_BASE_ACTIONS } from "./continuity/service.js";
export type { ActionFactory, ProjectScope, ProgressCommand } from "./continuity/service.js";
export { ImError } from "./errors.js";
export { forgetProjectDiscussion } from "./forget-project.js";
export type { ContinuityLocales } from "./continuity/page.js";
export type { ServerOptions } from "./http.js";
export { startServer, createServerRequestHandler } from "./http.js";

export { createImDomain, type ImUnread } from "./im/index.js";
export type { DiscussionMessagePart, ImCarried, ImDomain, ImDomainOptions, ImIdentity, ImEvents, ImRequest, ImSession } from "./im/index.js";

export interface LocalCollabServiceOptions {
  readonly directory: string;
  readonly actions?: ActionFactory;
  readonly now?: () => number;
}

export interface LocalCollabService {
  readonly identity: Identity;
  readonly events: ServerEvents;
  readonly continuity: ContinuityService;
  readonly im: ImDomain;
  transaction<T>(operation: () => T): T;
  serverOptions(): Pick<ServerOptions, "identity" | "events" | "continuity"> & { im: ImDomain };
  close(): void;
}

const unconfiguredActions: ActionFactory = () => {
  throw new Error("Local collaboration continuity action factory was not configured");
};

/** Encapsulated local collaboration service owning its SQLite server database lifecycle. */
export function createLocalCollabService(options: LocalCollabServiceOptions): LocalCollabService {
  const storage = openServerDatabase(options.directory);
  try {
    const identity = new Identity(storage.db, options.now);
    const events = new ServerEvents(storage.db);
    const continuity = new ContinuityService(storage.db, identity, events, options.actions ?? unconfiguredActions);
    const im = createImDomain({ db: storage.db, identity, events });
    im.forgetDeleted();
    let closed = false;
    return {
      identity,
      events,
      continuity,
      im,
      transaction: <T>(operation: () => T): T => transaction(storage.db, operation),
      serverOptions: () => ({ identity, events, continuity, im }),
      close() {
        if (closed) return;
        closed = true;
        events.close();
        storage.close();
      },
    };
  } catch (error) {
    storage.close();
    throw error;
  }
}
