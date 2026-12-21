import {createServer} from 'node:http';

const cache = new Map();
const active = new Map();
async function read(url) {
  const r = await fetch(url, {signal: AbortSignal.timeout(9000), redirect:'error'});
  if (!r.ok) throw r.status;
  return r.json();
}
async function lookup(id) {
  const [user, stats] = await Promise.all([
    read('https://users.roblox.com/v1/users/'+id),
    read('https://friends.roblox.com/v1/users/'+id+'/followers/count').catch(()=>null)
  ]);
  if (String(user.id)!==id || !user.name) throw 502;
  const data = {name:user.name, displayName:user.displayName,
    followers:Number.isSafeInteger(stats?.count) ? stats.count : null};
  if(cache.size>=500) cache.delete(cache.keys().next().value);
  cache.set(id,{data,expires:Date.now()+60000});
  return data;
}

createServer(async (req,res)=>{
  function send(status,body){
    res.writeHead(status,{'Content-Type':'application/json',
      'Access-Control-Allow-Origin':'https://follow-simulator.onrender.com',
      'Cache-Control':'no-store'});
    res.end(JSON.stringify(body));
  }
  if(req.method!=='GET') return send(405,{});
  if(req.url==='/') return send(200,{ok:true});
  const id = req.url.match(/^\/profile\/([1-9][0-9]{0,15})$/)?.[1];
  if(!id || !Number.isSafeInteger(Number(id))) return send(400,{});
  const hit=cache.get(id);
  if(hit?.expires>Date.now()) return send(200,hit.data);
  if(active.size>=10) return send(429,{});
  if(!active.has(id)) active.set(id,lookup(id).finally(()=>active.delete(id)));
  try { send(200,await active.get(id)); }
  catch(e){ send([400,404,429].includes(e)?e:502,{}); }
}).listen(process.env.PORT||3000,'0.0.0.0');
