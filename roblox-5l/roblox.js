import {isName, isCursor, pattern} from './public/patterns.js';
import {Pacer, CheckError} from './pacing.js';

export function createChecker(request = fetch) {
  const lookup=new Pacer(), validation=new Pacer();
  let singleUntil = 0;

  async function call(pacer, url, init, signal) {
    try {
      const ticket=await pacer.acquire(signal);
      let res;
      try {
        res=await request(url,{
          ...init, redirect:'error',credentials:'omit',
          headers:{accept:'application/json', ...init.headers},
          signal:AbortSignal.any([signal,AbortSignal.timeout(9000)])
        });
      } finally {
        pacer.observe(ticket,res);
      }
      if (!res.ok) throw new CheckError('upstream');
      return await res.json();
    } catch (error) {
      if (error instanceof CheckError) throw error;
      throw new CheckError('upstream');
    }
  }

  // Signup validation only. No account, actual birthday or Roblox cookie is used.
  async function validate(name, signal) {
    if (!isName(name)) throw new CheckError('input');
    const url = new URL('https://auth.roblox.com/v1/usernames/validate');
    url.search = new URLSearchParams({
      'request.username':name, 'request.context':'Signup', 'request.birthday':'2000-01-01'
    });
    const data = await call(validation, url, {}, signal);
    if (data?.errors) throw new CheckError('upstream');
    if (data?.code === 0) return 'available';
    if (data?.code === 1) return 'taken';
    if (data?.code === 2) return 'invalid';
    throw new CheckError('unknown');
  }

  async function takenNames(names, signal) {
    const data = await call(lookup, 'https://users.roblox.com/v1/usernames/users', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({usernames:names, excludeBannedUsers:false})
    }, signal);
    if (!Array.isArray(data?.data) || data.errors) throw new CheckError('upstream');
    const found = new Set();
    for (const row of data.data) {
      const name = typeof row?.requestedUsername === 'string' && row.requestedUsername.toLowerCase();
      if (names.includes(name) && row.id > 0) found.add(name);
    }
    return found;
  }

  async function scan(cursor, signal) {
    if (!isCursor(cursor)) throw new CheckError('input');
    const {index, step, remaining, mode, adjacent, size}=cursor;
    const {nameAt, total}=pattern(mode,adjacent);
    const automatic=cursor.automatic===true;
    const deadline=Date.now()+1200;
    const result={checked:0,taken:0,invalid:0,hits:[],last:null};
    const limit=Math.min(remaining,automatic ? size*10 : size);
    const record=(name,status)=>{
      if (status==='available') result.hits.push(name);
      else result[status]++;
      result.checked++;
      result.last=name;
    };
    try {
      // Return a bounded slice on each HTTP request. Never cross a cycle
      // boundary or start a new lookup after the browser disconnects.
      while (result.checked<limit) {
        signal.throwIfAborted();
        const n=Math.min(size,limit-result.checked);
        const names=Array.from({length:n},(_,i)=>nameAt((index+(result.checked+i)*step)%total));
        let taken;
        if (Date.now()>=singleUntil) {
          try { taken=await takenNames(names,signal); }
          catch (e) {
            if (signal.aborted || e.message==='limited') throw e;
            singleUntil=Date.now()+60000;
          }
        }
        if (!taken) {
          record(names[0],await validate(names[0],signal));
          break;
        }

        // Only validation can confirm availability. Limit outstanding work,
        // pace every dispatch, and commit the contiguous verified prefix.
        let i=0;
        while (i<n) {
          while (i<n && taken.has(names[i])) record(names[i++],'taken');
          if (i===n) break;
          const group=[];
          let end=i;
          while (end<n && group.length<4) {
            if (!taken.has(names[end])) group.push(names[end]);
            end++;
          }
          const answers=await Promise.allSettled(group.map(name=>validate(name,signal)));
          let j=0;
          while (i<end) {
            const name=names[i++];
            if (taken.has(name)) record(name,'taken');
            else {
              const reply=answers[j++];
              if (reply.status==='rejected') throw reply.reason;
              record(name,reply.value);
            }
          }
          if (Date.now()>=deadline) return result;
        }
        if (!automatic || Date.now()+lookup.waitMs()>=deadline) break;
      }
    } catch (e) {
      if (!result.checked || signal.aborted) throw e;
      result.warning=e instanceof CheckError ? e.message : 'upstream';
      result.retry=e.retry || 0;
    }
    return result;
  }
  return {validate,scan};
}
