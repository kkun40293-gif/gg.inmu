import {setTimeout as delay} from 'node:timers/promises';

import {isName, isCursor, pattern} from './public/patterns.js';

export class CheckError extends Error {
  constructor(kind, retry = 0) {
    super(kind);
    this.retry = retry;
  }
}

function retrySeconds(headers) {
  const h = headers.get('retry-after');
  const when = h && !/^\d+$/.test(h) ? Math.ceil((Date.parse(h) - Date.now())/1000) : Number(h);
  return Math.max(1, when || Number(headers.get('x-ratelimit-reset')) || 60);
}

export function createChecker(request = fetch) {
  let cooldown = 0;
  let singleUntil = 0;

  async function call(url, init, signal) {
    if (Date.now() < cooldown) throw new CheckError('limited', Math.ceil((cooldown-Date.now())/1000));
    try {
      const res = await request(url, {
        ...init, redirect:'error', credentials:'omit',
        headers:{accept:'application/json', ...init.headers},
        signal:AbortSignal.any([signal, AbortSignal.timeout(9000)])
      });
      if (res.status === 429 || res.headers.get('x-ratelimit-remaining') === '0') {
        const retry = retrySeconds(res.headers);
        cooldown = Date.now() + retry*1000;
        if (res.status === 429) throw new CheckError('limited', retry);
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
    const data = await call(url, {}, signal);
    if (data?.errors) throw new CheckError('upstream');
    if (data?.code === 0) return 'available';
    if (data?.code === 1) return 'taken';
    if (data?.code === 2) return 'invalid';
    throw new CheckError('unknown');
  }

  async function takenNames(names, signal) {
    const data = await call('https://users.roblox.com/v1/usernames/users', {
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
    const {index, step, remaining, mode, adjacent, size} = cursor;
    const {nameAt, total} = pattern(mode, adjacent);
    const names = Array.from({length:Math.min(size, remaining)}, (_, i) => nameAt((index + i*step) % total));
    let taken;
    if (Date.now() >= singleUntil) {
      try { taken = await takenNames(names, signal); }
      catch (e) {
        if (signal.aborted || e.message === 'limited') throw e;
        singleUntil = Date.now() + 60000;
      }
    }
    // Absence in the lookup is never evidence of availability. If lookup
    // fails, fall back to a single actual validation rather than guess.
    const result = {checked:0, taken:0, invalid:0, hits:[], last:null};
    let validations = 0;
    for (const name of names) {
      let status = 'taken';
      if (!taken?.has(name)) {
        if (validations >= (taken ? 3 : 1)) break;
        if (validations++ > 0) await delay(600, undefined, {signal});
        try { status = await validate(name, signal); }
        catch (e) {
          if (!result.checked || signal.aborted) throw e;
          // Commit the confirmed prefix only. Resume at the unverified name.
          result.warning = e.message;
          result.retry = e.retry || 0;
          break;
        }
      }
      if (status === 'available') result.hits.push(name);
      else result[status]++;
      result.last = name;
      result.checked++;
    }
    return result;
  }
  return {validate, scan};
}
