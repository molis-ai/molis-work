import assert from 'node:assert/strict';

export function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve('http://127.0.0.1:' + server.address().port);
    });
  });
}

export function close(server) {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

export function requestHost(origin, initialToken) {
  let cookie = '', token = initialToken, sequence = 0;
  const request = async (path, { method = 'GET', headers, body } = {}) => {
    const response = await fetch(origin + path, {
      method, body, redirect: 'manual',
      headers: {
        Cookie: cookie, Origin: origin, 'content-type': 'application/json',
        'x-molis-work-control-token': token, 'x-molis-work-idempotency-key': 'sync-t03-http-' + (++sequence),
        ...Object.fromEntries(new Headers(headers)),
      },
    });
    if (response.headers.get('set-cookie')?.startsWith('molis-work-session=')) {
      cookie = response.headers.get('set-cookie').split(';')[0];
    }
    return response;
  };
  const json = async (path, body, expectedStatus = 200) => {
    const response = await request(path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
    const text = await response.text();
    assert.equal(response.status, expectedStatus, path + ' returned ' + text);
    return JSON.parse(text);
  };
  return { request, json, cookie: () => cookie, setToken(value) { token = value; } };
}
