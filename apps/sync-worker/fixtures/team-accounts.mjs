import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMolisWorkWebServer } from '../../desktop/launchers/web/server.ts';
import { personalStorageSpace, teamStorageSpace } from '@molis-ai/molis-work-storage';
import { accountPeer } from '../../../tests/fixtures/account-peer.ts';
import { completeInstallationLogin } from '../../../tests/fixtures/installation-login.ts';
import { discussionAuthority } from './team-im.mjs';
import { localManagedAI } from './team-managed-ai.mjs';
import { teamHintListener } from './team-hint-listener.mjs';
import { cloudFixture } from '../testing.mjs';
import { close, listen, requestHost } from './desktop-http.mjs';

export async function teamAccounts(t, root, inspectWire) {
  const syncOrigin = 'http://127.0.0.1:8788';
  let signingIn;
  const peer = accountPeer(() => signingIn);
  const authOrigin = await listen(peer.server);
  const servers = [];
  const origins = new Set([authOrigin]);
  const credentials = new Map();
  const offline = new Set(), withdrawnSeats = new Set();
  const transport = globalThis.fetch;
  const settings = ['MOLIS_WORK_ACCOUNT_CONFIG', 'MOLIS_WORK_SYNC_ORIGIN', 'MOLIS_WORK_SYNC_LOCAL'];
  const saved = settings.map(key => process.env[key]);
  process.env.MOLIS_WORK_ACCOUNT_CONFIG = '';
  delete process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_LOCAL = '1';
  t.after(async () => {
    try { await Promise.all(servers.map(close)); await close(peer.server); }
    finally {
      settings.forEach((key, i) => {
        if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i];
      });
    }
  });
  const {state, teamAuth} = discussionAuthority();
  const who = async req => {
    const identity = await transport(authOrigin + '/api/v1/users/me', {headers:req.headers});
    if (!identity.ok) return null;
    const {data} = await identity.json();
    credentials.set(data.user.userId, req.headers.get('Authorization'));
    return data.user.userId;
  };
  const {charged, managedAI} = localManagedAI();
  const cloud = await cloudFixture(t, {mode:'local', authOrigin, managedAI,
    imAuth:async (req, R) => {
      const response = await transport(req.url, {headers:req.headers});
      return R.json(await response.json(), {status:response.status});
    },
    teamAuth:{...teamAuth,
      async member(req, R) {
        const user = await who(req);
        return teamAuth.member(new Request(req.url, {headers:{Authorization:'Bearer ' + user}}), R);
      },
      async billing(req, R) {
        if (new URL(req.url).pathname === '/api/v1/credits/balance') {
          return R.json({data:{available:100, granted:100, reserved:0, consumed:0}});
        }
        if (withdrawnSeats.has(req.headers.get('Authorization'))) {
          return R.json({data:{active:true, seatAssigned:false, mySeatAssigned:false, entitlements:null}});
        }
        return teamAuth.billing(req, R);
      },
    },
  });
  const events = [];
  await teamHintListener(t, cloud, events, syncOrigin);
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const req = new Request(input, init);
    if (new URL(req.url).origin === syncOrigin) {
      if (offline.has(req.headers.get('Authorization'))) throw new TypeError('test device offline');
      if (req.headers.has('X-Molis-Team-Id')) await inspectWire(req.clone());
      return cloud.transport(req.url, init);
    }
    assert.ok(origins.has(new URL(req.url).origin), 'only the local Auth and desktop listeners may receive HTTP');
    return transport(input, init);
  });

  const team = teamStorageSpace(authOrigin, 'work', 'team1');
  async function login(user) {
    const home = join(root, user);
    const rootToken = randomUUID();
    const server = createMolisWorkWebServer({homeDirectory:home, controlToken:rootToken});
    servers.push(server);
    const origin = await listen(server);
    origins.add(origin);
    signingIn = user;
    process.env.MOLIS_WORK_ACCOUNT_CONFIG = peer.configure(origin);
    const http = requestHost(origin, rootToken);
    assert.equal((await http.json('/api/personal/status')).identity, null);
    const login = await http.json('/api/personal/login', {});
    const result = await completeInstallationLogin(http.request, login.loginUrl, user + '@example.test');
    assert.equal(result.status, 200, await result.text());
    await http.json('/api/personal/space?kind=personal', {});
    const personal = personalStorageSpace(authOrigin, 'work', user);
    const personalHome = join(home, 'spaces', personal.spaceId);
    const teamHome = join(home, 'teams', personal.spaceId, team.spaceId);
    const useToken = directory => http.setToken(readFileSync(join(directory, 'config/web-control-token'), 'utf8').trim());
    useToken(personalHome);
    assert.equal((await http.json('/api/personal/status')).identity.userId, user);
    async function enterTeam() {
      const page = 'team-switch-' + user;
      await http.json('/api/personal/status?page=' + page);
      const {id} = await http.json('/api/personal/prepare?action=start&intent=switch&page=' + page, {});
      const params = '&page=' + page + '&id=' + id;
      assert.ok((await http.json('/api/personal/prepare?action=ack' + params, {})).ready);
      await http.json('/api/personal/space?kind=team&teamId=team1&page=' + page + '&preparation=' + id, {});
      useToken(teamHome);
      assert.equal((await http.json('/api/personal/status')).teamSpace, true);
    }
    return {http, personalHome, teamHome, enterTeam};
  }
  return {team, authOrigin, cloud, charged, state, credentials, events, offline, withdrawnSeats, login};
}
