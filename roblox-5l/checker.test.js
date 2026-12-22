import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pattern, isCursor, isName, validInterval, MODES, gcd} from './public/patterns.js';
import {createChecker} from './roblox.js';
import {makeServer} from './server.js';

const cursor={mode:'5l',adjacent:5,index:0,step:1,remaining:26,intervalMs:10};
const signal = new AbortController().signal;
const json = body => Response.json(body);

test('Every mode respects width, alphabet, and longest run', ()=>{
  for(const mode of MODES) {
    const width=Number(mode[0]), radix={l:26,c:36,n:10}[mode[1]];
    const all=pattern(mode,0);
    assert.equal(all.total,radix**width);
    let sum=radix*(radix-1)**(width-1);
    for (const adj of [0,2,3,4,5,6]) {
      const p=pattern(mode,adj);
      if (adj>width) { assert.equal(p,null); continue; }
      if (adj) sum+=p.total;
      const unique=new Set();
      const n=Math.min(2000,p.total);
      for(let i=0;i<n;i++){
        const name=p.nameAt(Math.floor(i*(p.total-1)/(n-1)));
        assert.equal(name.length,width);
        assert.match(name,{l:/^[a-z]+$/,c:/^[a-z0-9]+$/,n:/^[0-9]+$/}[mode[1]]);
        assert.ok(isName(name));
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
  for(const bad of [{step:2},{mode:'4c'},{mode:'9z'},{remaining:27},{index:26},{adjacent:1}])
    assert.equal(isCursor({...cursor,...bad}),false);
  assert.ok(isCursor(cursor));
  for(const time of [10,100,5000]) assert.ok(validInterval(time));
  for(const time of [0,1,9,15,5010,"10",NaN]) assert.ok(!validInterval(time));
  assert.ok(isName('a00b'));
  for(const n of ['gg','aaaaaaa','a12345', 'あいうえ', 'test_','aaaa\n',['test']]) assert.ok(!isName(n));
});
test('One name per GET, with no advance or prefetch before the next result is requested',async()=>{
  const seen=[];
  const c=createChecker(async(url,init)=>{
    assert.equal(init.method,'GET');
    assert.equal(init.body,undefined);
    assert.equal(url.hostname,'auth.roblox.com');
    assert.equal(url.pathname,'/v1/usernames/validate');
    const names=url.searchParams.getAll('request.username');
    assert.equal(names.length,1);
    seen.push(names[0]);
    return Response.json({code:seen.length===1?1:0},{headers:{'x-ratelimit-limit':'1000, 1000;w=60'}});
  });
  const it=c.scan({...cursor,remaining:2},signal);
  const a=await it.next();
  assert.deepEqual(seen,['aaaaa']);
  assert.equal(a.value.status,'taken');
  assert.equal(a.value.minimumMs,64);
  const b=await it.next();
  assert.equal(b.value.status,'available');
  assert.deepEqual(seen,['aaaaa','bbbbb']);
  assert.ok(b.value.startedAt-a.value.startedAt>=64);
  assert.ok((await it.next()).done);
});
test('Reserved or moderated names never count as available. Unknown codes fail closed',async()=>{
  for (const [code,status] of [[0,'available'],[1,'taken'],[2,'invalid']]) {
    assert.equal(await createChecker(async()=>json({code})).validate('abcd',signal),status);
  }
  for (const payload of [{code:'0'},{},{code:123},{errors:[{}],code:0}])
    await assert.rejects(createChecker(async()=>json(payload)).validate('abcd',signal));
});
test('A rejected name is not committed, Retry-After also applies to manual checks',async()=>{
  let count=0;
  const c=createChecker(async()=>++count===1 ? Response.json({code:1},{headers:{'x-ratelimit-limit':'1000, 1000;w=60'}}) : new Response('',{status:429,headers:{'retry-after':'20'}}));
  const it=c.scan(cursor,signal);
  assert.equal((await it.next()).value.name,'aaaaa');
  await assert.rejects(it.next(),e=>e.message==='limited' && e.retry===20);
  await assert.rejects(c.validate('bbbb',signal),/limited/);
  assert.equal(count,2);
});
test('A failed validation never falls back to a bulk lookup', async()=>{
  const c=createChecker(async()=>new Response('',{status:503}));
  await assert.rejects(c.scan(cursor,signal).next(),/upstream/);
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
test('HTTP streams each result before the next name, then reports 429 without a false hit',async t=>{
  let calls=0;
  const server=makeServer(createChecker(async()=>{
    if (++calls===1) return Response.json({code:0},{headers:{'x-ratelimit-limit':'1000, 1000;w=60'}});
    return new Response('',{status:429,headers:{'retry-after':'10'}});
  }));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const request=input=>fetch('http://127.0.0.1:'+server.address().port+'/api/scan',{
    method:'POST',headers:{'content-type':'application/json',accept:'text/event-stream'},body:JSON.stringify(input)});
  assert.equal((await request({...cursor,intervalMs:1})).status,400);
  const stream=await request({...cursor,intervalMs:250});
  assert.ok(stream.headers.get('content-type').startsWith('text/event-stream'));
  const reader=stream.body.getReader();
  const read=async()=>JSON.parse(Buffer.from((await reader.read()).value).toString().slice(6));
  const first=await read();
  assert.equal(first.name,'aaaaa');
  assert.equal(first.status,'available');
  assert.equal(calls,1);
  assert.deepEqual(await read(),{error:'limited',retry:10});
  assert.equal(calls,2);
  assert.ok((await reader.read()).done);
});
test('A legacy request also checks exactly one name',async t=>{
  let calls=0;
  const server=makeServer(createChecker(async()=>{calls++;return json({code:2});}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/scan',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...cursor,size:50,automatic:true})});
  const result=await r.json();
  assert.equal(calls,1);
  assert.equal(result.checked,1);
  assert.equal(result.invalid,1);
  assert.equal(result.last,'aaaaa');
});

test('6L spans all six-letter strings and rejects mixed six-character names',async()=>{
  const space=pattern('6l',0);
  assert.equal(space.total,308915776);
  assert.equal(space.nameAt(0),'aaaaaa');
  assert.equal(space.nameAt(space.total-1),'zzzzzz');
  assert.equal(pattern('6l',6).nameAt(25),'zzzzzz');
  assert.ok(isName('abcdef'));
  assert.equal(pattern('6c',0),null);
  assert.equal(pattern('5l',6),null);
  const c=createChecker(async url=>{
    assert.equal(url.searchParams.get('request.username'),'zzzzzz');
    return json({code:0});
  });
  await assert.rejects(c.validate('abc123',signal),/input/);
  const it=c.scan({...cursor,mode:'6l',adjacent:0,index:space.total-1,remaining:1},signal);
  const result=await it.next();
  assert.equal(result.value.name,'zzzzzz');
  assert.equal(result.value.status,'available');
  assert.ok((await it.next()).done);
});

test('Numeric modes cover all fixed-width names with separate cursors and exact runs',()=>{
  for (const width of [4,5,6]) {
    const mode=width+'n';
    const space=pattern(mode,0);
    assert.equal(space.total,10**width);
    assert.equal(space.nameAt(0),'0'.repeat(width));
    assert.equal(space.nameAt(42),'42'.padStart(width,'0'));
    assert.equal(space.nameAt(space.total-1),'9'.repeat(width));
    assert.equal(pattern(mode,width).nameAt(8),'8'.repeat(width));
    assert.equal(pattern(mode,2).nameAt(0),width===4?'0010':width===5?'00100':'001001');
    assert.notEqual(space.key,pattern(width+'l',0).key);
    assert.ok(isCursor({mode,adjacent:0,index:1,step:7,remaining:space.total}));
    assert.ok(!isCursor({mode,adjacent:0,index:1,step:5,remaining:space.total}));
  }
});
test('Numeric scans and rechecks preserve leading zeros through the Roblox query',async()=>{
  for (const name of ['0012','00123','001234','000000']) {
    const checker=createChecker(async url=>{
      assert.equal(url.searchParams.get('request.username'),name);
      return json({code:0});
    });
    const it=checker.scan({...cursor,mode:name.length+'n',adjacent:0,index:Number(name),remaining:1},signal);
    const {value}=await it.next();
    assert.equal(value.name,name);
    assert.equal(value.status,'available');
    assert.ok((await it.next()).done);
    assert.equal(await createChecker(async()=>json({code:1})).validate(name,signal),'taken');
  }
  assert.ok(!isName(123456));
  assert.ok(!isName('１２３４５６'));
  assert.ok(!isName('01234x'));
});
