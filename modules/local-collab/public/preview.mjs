import {createServer} from 'node:http';
import { readContinuityAsset, renderContinuityPage } from '../dist/continuity/page.js';
const files = { '/continuity/style.css': 'style.css', '/continuity/client.js': 'client.js' };
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/continuity') {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(await renderContinuityPage(undefined, req.headers['accept-language']));
    return;
  }
  const file = files[path];
  if (!file) { res.writeHead(404).end(); return; }
  res.setHeader('content-type', file.endsWith('.css') ? 'text/css' : 'text/javascript');
  res.end(await readContinuityAsset(file));
}).listen(4188, '127.0.0.1', () => console.log('Preview: http://127.0.0.1:4188/continuity?preview=1'));
