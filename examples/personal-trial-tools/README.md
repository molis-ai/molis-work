# Local personal-edition trial tools

Status: only for local trials with a simulated person who has explicitly authorized them. The product's account code keeps using its existing PKCE login chain. The stand-in here is not a real account or cloud service, and it must not be deployed or used to protect a real identity.

`mock-auth.mjs` listens only on a loopback service created by the caller. It accepts the agreed trial client, the exact callback address and a single-use PKCE proof. The stable simulated person uses `displayName` equal to the user ID (default `local-personal-trial-user`). The trial token is stored only in a state file with mode 0600 inside the isolated Home.

`run.mjs --home <isolated trial Home>` requires the install marker and the content digest to match. It starts the loopback account stand-in (43218) and the installed Web (43217), removes any inherited sync endpoint setting, and does not connect to a real cloud. On stop it closes only the child processes it started. Content and attachments go through the product's existing owner, SQLite and file-writing paths.

After an ordinary browser restarts the service, the person must click login again and pick the personal space. This opens the same space of the original simulated person. The local identity the client keeps lets the person pick the personal space again offline. Not included yet: copying existing local projects in a batch, real cloud and two-device acceptance, and permanent cleanup.

## In this repository

Verification: `tests/personal-trial.test.ts` covers real HTTP login → new project → full body and binary attachment → restart → continue offline. `tests/security-invariants-personal-trial.test.ts` covers refusing to permanently delete the original.
