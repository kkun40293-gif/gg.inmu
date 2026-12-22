import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createChecker} from './roblox.js';
import {CheckError} from './pacing.js';
import {isName, isCursor} from './public/patterns.js';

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
  let scanning = false, checking = false, nextScan = 0, nextCheck = 0;
  return createServer({requestTimeout:15000, headersTimeout:10000},async(req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('Cache-Control','no-store');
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
      if (!(auto ? isCursor(input) : isName(input.name))) throw new CheckError('input');
      // Bound all outgoing traffic across the entire public service.
      const wait = (auto ? nextScan : nextCheck) - Date.now();
      if ((auto ? scanning : checking) || wait > 0) throw new CheckError('busy', Math.max(1, Math.ceil(wait/1000)));
      if (auto) { scanning = true; nextScan = input.automatic === true ? 0 : Date.now()+1000; }
      else { checking = true; nextCheck = Date.now()+1300; }
      try {
        const result = auto ? await checker.scan(input,abort.signal)
          : {name:input.name, status:await checker.validate(input.name,abort.signal)};
        json(200, {...result, at:Date.now()});
      } finally {
        if (auto) scanning = false;
        else checking = false;
      }
    } catch (e) {
      const {message:error, retry} = e instanceof CheckError ? e : new CheckError('upstream');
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
