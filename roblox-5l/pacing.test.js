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
test('Automatic scans combine batches in order and stop precisely at the end of a pass',async()=>{
  const seen=[];
  const c=createChecker(async(_,init)=>{
    const names=JSON.parse(init.body).usernames;
    seen.push(...names);
    return Response.json({data:names.map(requestedUsername=>({requestedUsername,id:1}))},{headers:budget(499,10)});
  });
  const result=await c.scan({mode:'4l',adjacent:4,index:0,step:1,remaining:7,size:3,automatic:true},signal);
  assert.equal(result.checked,7);
  assert.deepEqual(seen,['aaaa','bbbb','cccc','dddd','eeee','ffff','gggg']);
});
test('Rate-limited validation commits a confirmed prefix only; no extra batch after 429',async()=>{
  let calls=0;
  const c=createChecker(async(_,init)=>{
    if (init.method==='POST') return Response.json({data:[{requestedUsername:'aaaa',id:1}]});
    if (++calls===1) return Response.json({code:0},{headers:budget(999,40,1000)});
    return new Response(null,{status:429,headers:{'retry-after':'18'}});
  });
  const r=await c.scan({mode:'4l',adjacent:4,index:0,step:1,remaining:4,size:4,automatic:true},signal);
  assert.equal(r.checked,2);
  assert.equal(r.warning,'limited');
  assert.deepEqual(r.hits,['bbbb']);
  assert.equal(calls,2);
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
