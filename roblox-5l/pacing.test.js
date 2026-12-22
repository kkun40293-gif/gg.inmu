import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Pacer,policy} from './pacing.js';
import {createChecker} from './roblox.js';

const signal=new AbortController().signal;
const budget=(remaining,reset,limit=500)=>({
  'x-ratelimit-limit':limit+', '+limit+';w=60',
  'x-ratelimit-remaining':String(remaining),
  'x-ratelimit-reset':String(reset)
});
const ok=(left,reset,limit)=>new Response(null,{headers:budget(left,reset,limit)});
test('Quota policies select the strictest window and conservatively handle missing headers',()=>{
  const multi=new Headers({'x-ratelimit-limit':'1000, 1000;w=60, 60;w=5'});
  assert.equal(policy(multi).interval,88);
  assert.equal(policy(ok(499,5).headers).interval,127);
  assert.equal(policy(ok(999,5,1000).headers).interval,64);
  assert.equal(policy(new Headers()).interval,1000);
});
test('Simulated full windows stay near 95% without crossing the target',async()=>{
  for (const limit of [500,1000]) {
    let now=0,sent=0;
    const clock=new Pacer(()=>now);
    while(now<60000){
      const id=await clock.acquire(signal);
      clock.observe(id,ok(limit-++sent,Math.ceil((60000-now)/1000),limit));
      assert.ok(clock.waitMs()>0);
      now+=clock.waitMs();
    }
    assert.ok(sent<=limit*0.95 && sent>=limit*0.93, String(sent));
  }
});
test('Low quota slows the shared clock. The last 5 percent are reserved until reset',async()=>{
  let now=100;
  const clock=new Pacer(()=>now);
  clock.observe(await clock.acquire(signal),ok(27,12));
  assert.equal(clock.waitMs(),6000);
  now+=6000;
  clock.observe(await clock.acquire(signal),ok(25,6));
  await assert.rejects(clock.acquire(signal),e=>e.message==='limited' && e.retry===6);
  now+=6000;
  clock.observe(await clock.acquire(signal),ok(499,60));
  assert.equal(clock.waitMs(),127);
});
test('429 uses Retry-After even when reset is missing, otherwise backs off',async()=>{
  let now=0;
  const clock=new Pacer(()=>now);
  for (const [headers,seconds] of [[{'retry-after':'20','x-ratelimit-remaining':'0'},20],[{},10],[{},20]]) {
    const id=await clock.acquire(signal);
    assert.throws(()=>clock.observe(id,new Response('',{status:429,headers})),e=>e.retry===seconds);
    assert.equal(clock.waitMs(),seconds*1000);
    now+=seconds*1000;
  }
});
test('A stale success cannot erase a newer 429. Cancellation prevents further dispatch',async()=>{
  let now=0;
  const clock=new Pacer(()=>now);
  const older=await clock.acquire(signal);
  now+=1000;
  const newer=await clock.acquire(signal);
  assert.throws(()=>clock.observe(newer,new Response(null,{status:429,headers:{'retry-after':'12'}})));
  clock.observe(older,ok(500,5));
  assert.equal(clock.waitMs(),12000);
  now+=12000;
  await assert.rejects(clock.acquire(AbortSignal.abort()),{name:'AbortError'});
});
test('Each single name respects the requested interval and never crosses the end of a pass', async()=>{
  const c=createChecker(async()=>Response.json({code:1},{headers:budget(999,40,1000)}));
  const results=[];
  for await(const r of c.scan({mode:'4l',adjacent:4,index:24,step:1,remaining:2,intervalMs:110},signal)) results.push(r);
  assert.deepEqual(results.map(row=>row.name),['yyyy','zzzz']);
  assert.ok(results[1].startedAt-results[0].startedAt>=110);
});
test('Slow responses never overlap or trigger catch-up requests',async()=>{
  let pending=0;
  const c=createChecker(async()=>{
    assert.equal(pending++,0);
    await new Promise(resolve=>setTimeout(resolve,90));
    pending--;
    return Response.json({code:1},{headers:budget(999,40,1000)});
  });
  const it=c.scan({mode:'4l',adjacent:4,index:0,step:1,remaining:4,intervalMs:10},signal);
  const [first,second]=await Promise.all([it.next(),it.next()]);
  assert.ok(second.value.startedAt>=first.value.at);
  assert.equal(second.value.name,'bbbb');
  await it.return();
});
test('Stopping while waiting cancels the next lookup',async()=>{
  const abort=new AbortController();
  let calls=0;
  const c=createChecker(async()=>{calls++; return Response.json({code:1},{headers:budget(999,40,1000)});});
  const it=c.scan({mode:'4l',adjacent:4,index:0,step:1,remaining:4,intervalMs:500},abort.signal);
  await it.next();
  const next=it.next();
  abort.abort();
  await assert.rejects(next);
  assert.equal(calls,1);
});
test('An unexpected 429 cuts the dispatch rate in half and recovers in steps after a clean minute',async()=>{
  let now=0;
  const clock=new Pacer(()=>now);
  const id=await clock.acquire(signal);
  assert.throws(()=>clock.observe(id,new Response(null,{status:429,headers:{...budget(450,54),'retry-after':'54'}})));
  assert.equal(clock.waitMs(),54000);
  now+=54000;
  clock.observe(await clock.acquire(signal),ok(499,60));
  assert.equal(clock.waitMs(),254);
  now+=60000;
  clock.observe(await clock.acquire(signal),ok(499,60));
  assert.equal(clock.waitMs(),212);
  for(let i=0;i<5;i++){
    now+=60000;
    clock.observe(await clock.acquire(signal),ok(499,60));
  }
  assert.equal(clock.waitMs(),127);
});
