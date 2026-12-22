import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pattern, isCursor, isName, MODES, gcd} from './public/patterns.js';
import {createChecker} from './roblox.js';
import {makeServer} from './server.js';

const cursor={mode:'5l',adjacent:5,index:0,step:1,remaining:26,size:2};
const signal = new AbortController().signal;
const json = body => Response.json(body);
const row = requestedUsername => ({requestedUsername,id:42});

test('Every mode respects width, alphabet, and longest run', ()=>{
  for(const mode of MODES) {
    const width=Number(mode[0]), radix=mode[1]==='l' ? 26 : 36;
    const all=pattern(mode,0);
    assert.equal(all.total,radix**width);
    let sum=radix*(radix-1)**(width-1);
    for (const adj of [0,2,3,4,5]) {
      const p=pattern(mode,adj);
      if (adj>width) { assert.equal(p,null); continue; }
      if (adj) sum+=p.total;
      const unique=new Set();
      const n=Math.min(2000,p.total);
      for(let i=0;i<n;i++){
        const name=p.nameAt(Math.floor(i*(p.total-1)/(n-1)));
        assert.equal(name.length,width);
        assert.match(name,radix===26 ? /^[a-z]+$/ : /^[a-z0-9]+$/);
        const runs=name.match(/(.)\1*/g).map(s=>s.length);
        if(adj) assert.equal(Math.max(...runs),adj);
        unique.add(name);
      }
      assert.equal(unique.size,n);
    }
    assert.equal(sum,all.total);
    assert.equal(pattern(mode,width).total,radix);
  }
});
test('5L two adjacent includes aampg. Non-coprime steps and invalid settings are rejected',()=>{
  const p=pattern('5l',2);
  assert.equal(p.nameAt(11*(26*26-1)+15*26-1+6),'aampg');
  assert.equal(gcd(25,26),1);
  for(const bad of [{step:2},{size:51},{size:0},{mode:'4c'},{mode:'9z'},{remaining:27},{index:26},{adjacent:1}])
    assert.equal(isCursor({...cursor,...bad}),false);
  assert.ok(isCursor(cursor));
  assert.ok(isName('a00b'));
  for(const n of ['gg','aaaaaa', 'あいうえ', 'test_','aaaa\n',['test']]) assert.ok(!isName(n));
});
test('Only confirmed free names count. Filtering never exposes profile fields',async()=>{
  const c=createChecker(async(url,init)=>{
    if(init.method==='POST'){
      assert.deepEqual(JSON.parse(init.body),{usernames:['aaaaa','bbbbb'],excludeBannedUsers:false});
      return json({data:[row('AAAAA')]});
    }
    assert.equal(url.hostname,'auth.roblox.com');
    assert.equal(url.searchParams.get('request.username'),'bbbbb');
    return json({code:0});
  });
  assert.deepEqual(await c.scan(cursor,signal),{checked:2,taken:1,invalid:0,hits:['bbbbb'],last:'bbbbb'});
});
test('Reserved or moderated names never count as available. Unknown codes fail closed',async()=>{
  for (const [code,status] of [[0,'available'],[1,'taken'],[2,'invalid']]) {
    assert.equal(await createChecker(async()=>json({code})).validate('abcd',signal),status);
  }
  for (const payload of [{code:'0'},{},{code:123},{errors:[{}],code:0}])
    await assert.rejects(createChecker(async()=>json(payload)).validate('abcd',signal));
});
test('A partial result advances only through verified names and honors Retry-After',async()=>{
  let count=0;
  const c=createChecker(async()=>++count===1 ? json({data:[row('aaaaa')]}) : new Response('',{status:429,headers:{'retry-after':'20'}}));
  const r=await c.scan(cursor,signal);
  assert.equal(r.checked,1);
  assert.equal(r.retry,20);
  assert.equal(r.warning,'limited');
  assert.equal(r.hits.length,0);
  await assert.rejects(c.validate('bbbb',signal),/limited/);
  assert.equal(count,2);
});
test('Failed lookup falls back to direct validation. A final short batch never wraps',async()=>{
  const c=createChecker(async(u,init)=>init.method==='POST'?new Response('',{status:503}):json({code:2}));
  assert.equal((await c.scan(cursor,signal)).invalid,1);
  const d=createChecker(async()=>json({data:[row('zzzzz')]}));
  assert.equal((await d.scan({...cursor,index:25,remaining:1},signal)).checked,1);
});
test('Routes limit input and do not forward arbitrary requests', async t=>{
  const server=makeServer(createChecker(async()=>json({code:1})));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const post=(name,extra={})=>fetch(base+'/api/check',{method:'POST',headers:{'content-type':'application/json',...extra},body:JSON.stringify({name})});
  assert.equal((await fetch(base+'/healthz')).status,200);
  assert.equal((await fetch(base+'/server.js')).status,404);
  assert.equal((await post('foo')).status,400);
  assert.equal((await post('demo',{'sec-fetch-site':'cross-site'})).status,400);
  assert.equal((await (await post('demo')).json()).status,'taken');
  assert.equal((await post('demo')).status,429);
});
