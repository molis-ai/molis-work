import http from 'node:http';
import { listen } from './desktop-http.mjs';
import { WebSocketServer } from 'ws';

export async function teamHintListener(t, cloud, events, syncOrigin) {
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const sockets = new WebSocketServer({noServer:true});
  server.on('upgrade', async (req, socket, head) => {
    try {
      const response = await cloud.transport('http://sync.example.test' + req.url, {headers:{
        Authorization:req.headers.authorization, 'X-Molis-Team-Id':req.headers['x-molis-team-id'], Upgrade:'websocket',
      }});
      if (response.status !== 101) { socket.end('HTTP/1.1 ' + response.status + ' Refused\r\nConnection: close\r\n\r\n'); return; }
      sockets.handleUpgrade(req, socket, head, client => {
        const worker = response.webSocket;
        worker.addEventListener('message', msg => {
          events.push({credential:req.headers.authorization, type:JSON.parse(msg.data).type});
          client.send(msg.data);
        });
        worker.addEventListener('close', () => client.close());
        client.on('message', bytes => worker.send(bytes.toString()));
        client.on('error', () => client.terminate());
        client.on('close', () => worker.close());
        worker.accept();
      });
    } catch { socket.destroy(); }
  });
  const listener = new URL(await listen(server));
  const endpoint = new URL(syncOrigin);
  const request = http.request;
  // ws delegates its Upgrade to node:http. Route only the test client's sync handshake.
  t.mock.method(http, 'request', function (options, ...rest) {
    if (options.host === endpoint.hostname && String(options.port) === endpoint.port) {
      if (options.headers?.Upgrade !== 'websocket' || !options.path?.startsWith('/v1/realtime?')) {
        throw new Error('Unexpected HTTP transport to the local sync endpoint');
      }
      return request.call(this, {...options, host:listener.hostname, port:listener.port}, ...rest);
    }
    return request.call(this, options, ...rest);
  });
  t.after(async () => {
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    await new Promise(resolve => server.close(resolve));
  });
}
