import test from 'node:test';
import {openWorker} from '../../scripts/bench-personal-sync/worker.mjs';
import {teamSyncContract} from '../../apps/sync-worker/team-sync-contract.mjs';

test('tenant replication contract against compiled WASM and isolated SQLite', t => teamSyncContract(t, async (t,{teamAuth}) => {
  const origin = 'https://auth.example.test';
  const worker = await openWorker((input,init) => {
    const req = new Request(input,init);
    if (new URL(req.url).pathname === '/api/v1/users/me') {
      const userId = req.headers.get('Authorization').slice(7);
      return Response.json({data:{user:{userId,issuer:origin},session:{applicationId:'work'}}});
    }
    return teamAuth.member(req,Response);
  },origin,'work',{teamAuth});
  t.after(worker.close);
  return {transport:worker.request};
}));
