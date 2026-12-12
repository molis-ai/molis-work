export async function openTeamSocket(t, cloud, credential, tenant, params) {
  const response = await cloud.transport('https://sync.example.test/v1/realtime?' + new URLSearchParams(params), {
    headers:{Authorization:credential, 'X-Molis-Team-Id':tenant, Upgrade:'websocket'},
  });
  if (response.status !== 101) return {response};
  const socket = response.webSocket;
  const events = [];
  let wake;
  socket.addEventListener('message', e => {events.push(JSON.parse(e.data)); wake?.();});
  socket.addEventListener('close', e => {events.push({type:'close',code:e.code}); wake?.();});
  socket.accept();
  t.after(() => {try {socket.close();} catch { /* already disconnected */ }});
  async function take(type) {
    const signal = AbortSignal.timeout(8000);
    for (;;) {
      const index = events.findIndex(event => event.type === type);
      if (index !== -1) return events.splice(index, 1)[0];
      signal.throwIfAborted();
      await new Promise(resolve => {
        wake = resolve;
        signal.addEventListener('abort', resolve, {once:true});
      });
    }
  }
  return {socket,take,events,send:msg => socket.send(JSON.stringify(msg))};
}
