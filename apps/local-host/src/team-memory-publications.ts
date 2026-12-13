import { readStorageSpace, withHomeDatabase, type HomeTables } from '@molis-ai/molis-work-storage';
import type { PersonalAccountLease } from './personal-auth.js';
import { accountSpace } from './team-spaces.js';

/** Device-local, inside the selected member's team replica. No personal-memory read or sync registration. */
export const TEAM_PUBLICATION_TABLES: HomeTables = {
  block: 'home', owner: 'apps/local-host',
  schema: `CREATE TABLE IF NOT EXISTS team_publications_pending (
    team TEXT NOT NULL, publisher TEXT NOT NULL, client TEXT NOT NULL, text TEXT NOT NULL,
    PRIMARY KEY(team,publisher,client)
  );`,
};

export function publications(home: string, lease: PersonalAccountLease, teamId: string) {
  const scope = [teamId,lease.userId];
  const check = () => {
    lease.assertCurrent();
    if (readStorageSpace(home)?.spaceId !== accountSpace(lease,teamId).spaceId) throw new Error('SPACE_OWNERSHIP_MISMATCH');
  };
  return {
    pending() {
      check();
      return withHomeDatabase(home,TEAM_PUBLICATION_TABLES,({reader}) =>
        reader.prepare('SELECT client AS clientId,text FROM team_publications_pending WHERE team=? AND publisher=? ORDER BY rowid').all(...scope));
    },
    /** A retry is lookup-only. It cannot replace the confirmed text or create another intent. */
    prepare(clientId: string, text?: string) {
      check();
      return withHomeDatabase(home,TEAM_PUBLICATION_TABLES,({writer}) => {
        if (text !== undefined) writer.prepare(`INSERT INTO team_publications_pending VALUES(?,?,?,?)
          ON CONFLICT(team,publisher,client) DO NOTHING`).run(...scope,clientId,text);
        const saved = writer.prepare('SELECT text FROM team_publications_pending WHERE team=? AND publisher=? AND client=?')
          .get(...scope,clientId)?.text;
        if (typeof saved !== 'string' || text !== undefined && text !== saved) return null;
        return {teamId,clientId,confirmed:true,text:saved};
      });
    },
    settle(clientId: string, text: string) {
      check();
      withHomeDatabase(home,TEAM_PUBLICATION_TABLES,({writer}) => {
        writer.prepare('DELETE FROM team_publications_pending WHERE team=? AND publisher=? AND client=? AND text=?')
          .run(...scope,clientId,text);
      });
    },
  };
}
