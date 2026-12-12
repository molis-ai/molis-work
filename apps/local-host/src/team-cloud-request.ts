import type { PersonalAccountLease } from './personal-auth.js';

export async function requestTeamJson(
  lease: PersonalAccountLease,
  signal: AbortSignal,
  send: (token: string) => Promise<Response>,
  assertScope?: () => void,
) {
  const check = () => {
    lease.assertCurrent();
    assertScope?.();
    signal.throwIfAborted();
  };
  const initial = await request();
  let response = initial.response;
  if (response.status === 401) {
    await response.body?.cancel();
    response = (await request(initial.token)).response;
  }
  const value: unknown = await response.json().catch(() => undefined);
  check();
  const data = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
  return {status: response.status, ok: response.ok, data};

  async function request(rejected?: string) {
    check();
    const token = await lease.accessToken(rejected);
    check();
    return {token, response: await send(token)};
  }
}
