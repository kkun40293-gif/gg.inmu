import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createChecker} from './roblox.js';
import {CheckError} from './pacing.js';
import {isName, isCursor, validInterval} from './public/patterns.js';

const assets = new Map([
  ['/', 'index.html', 'text/html'],
  ['/patterns.js', 'patterns.js', 'text/javascript'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/style.css', 'style.css', 'text/css'],
  ['/icon.svg', 'icon.svg', 'image/svg+xml']
].map(([path, file, type])=>[path, {type, body:readFileSync(new URL('./public/'+file,import.meta.url))}]));

async function readInput(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json' ||
    ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) throw new CheckError('input');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 512) throw new CheckError('input');
  }
  try {
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch {}
  throw new CheckError('input');
}

export function makeServer(checker = createChecker()) {
  let streams = 0, checking = false, nextCheck = 0;
  return createServer({requestTimeout:15000, headersTimeout:10000},async(req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('Cache-Control','no-store, no-transform');
    const path = req.url.split('?')[0];
    const json = (code, data) => {
      if (!res.destroyed) res.writeHead(code,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
    };
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (path === '/healthz') return json(200, {ok:true});
      const asset = assets.get(path);
      if (asset) return res.writeHead(200,{'content-type':asset.type+'; charset=utf-8'}).end(asset.body);
    }
    const auto = path === '/api/scan';
    if (req.method !== 'POST' || (!auto && path !== '/api/check')) return json(404,{error:'not_found'});
    const abort = new AbortController();
    res.on('close',()=>abort.abort());
    try {
      const input = await readInput(req);
      if (!auto) {
        if (!isName(input.name)) throw new CheckError('input');
        if (checking || nextCheck>Date.now()) throw new CheckError('busy',Math.max(1, Math.ceil((nextCheck-Date.now())/1000)));
        checking=true;
        nextCheck=Date.now()+1300;
        try {
          const status=await checker.validate(input.name,abort.signal);
          return json(200,{name:input.name,status,at:Date.now()});
        } finally { checking=false; }
      }

      const streaming=req.headers.accept==='text/event-stream';
      if (!isCursor(input) || ((streaming || input.intervalMs!==undefined) && !validInterval(input.intervalMs))) {
        throw new CheckError('input');
      }
      if (streams>=4) throw new CheckError('busy',1);
      streams++;
      try {
        for await (const result of checker.scan(input,abort.signal)) {
          if (res.destroyed) return;
          if (!streaming) {
            // Keep already open tabs working. A legacy call gets one name only.
            const {name,status,at}=result;
            return json(200,{checked:1,taken:Number(status==='taken'),invalid:Number(status==='invalid'),
              hits:status==='available'?[name]:[],last:name,at});
          }
          if (!res.headersSent) {
            res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','x-accel-buffering':'no'});
          }
          if (!res.write('data: '+JSON.stringify(result)+'\n\n')) {
            await once(res,'drain',{signal:abort.signal});
          }
        }
        if (!res.destroyed) res.end();
      } finally { streams--; }
    } catch (e) {
      if (res.destroyed || abort.signal.aborted) return;
      const {message:error, retry} = e instanceof CheckError ? e : new CheckError('upstream');
      if (res.headersSent) return res.end('data: '+JSON.stringify({error,retry})+'\n\n');
      if (retry) res.setHeader('Retry-After',String(retry));
      json(retry ? 429 : error === 'input' ? 400 : 502,{error,retry});
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  const server = makeServer();
  server.listen(port, '0.0.0.0',()=>console.log('FiveScan listening on port',port));
  process.once('SIGTERM',()=>server.close());
}
