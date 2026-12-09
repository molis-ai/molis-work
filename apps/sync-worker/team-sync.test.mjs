import test from 'node:test';
import {cloudFixture} from './testing.mjs';
import {teamSyncContract} from './team-sync-contract.mjs';

test('T2 live membership and seat cut off every route, downgrade still pulls and purges', t => teamSyncContract(t, cloudFixture));
