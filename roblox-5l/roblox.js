import {setTimeout as delay} from 'node:timers/promises';
import {isName, isCursor, pattern, MIN_MS, validInterval} from './public/patterns.js';
import {Pacer, CheckError} from './pacing.js';

export function createChecker(request = fetch) {
  // All checks share the same upstream budget, including individual lookups.
  const clock = new Pacer();

  async function probe(name, signal) {
    if (!isName(name)) throw new CheckError('input');
    const url = new URL('https://auth.roblox.com/v1/usernames/validate');
    url.search = new URLSearchParams({
      'request.username': name, 'request.context': 'Signup', 'request.birthday': '2000-01-01'
    });
    const ticket = await clock.acquire(signal);
    const startedAt = Date.now();
    try {
      let response;
      try {
        response = await request(url, {
          method:'GET', redirect:'error', credentials:'omit',
          headers:{accept:'application/json'},
          signal:AbortSignal.any([signal, AbortSignal.timeout(9000)])
        });
      } finally {
        clock.observe(ticket, response);
      }
      if (!response.ok) throw new CheckError('upstream');
      const data = await response.json();
      if (data?.errors) throw new CheckError('upstream');
      const status = data?.code===0 ? 'available' : data?.code===1 ? 'taken' : data?.code===2 ? 'invalid' : null;
      if (!status) throw new CheckError('unknown');
      return {name, status, startedAt, at:Date.now(), minimumMs:clock.spacingMs()};
    } catch (error) {
      if (error instanceof CheckError) throw error;
      throw new CheckError('upstream');
    }
  }

  async function validate(name, signal) {
    return (await probe(name, signal)).status;
  }

  async function* scan(cursor, signal) {
    const {mode, adjacent, index, step, remaining, intervalMs=MIN_MS} = cursor;
    if (!isCursor(cursor) || !validInterval(intervalMs)) throw new CheckError('input');
    const {nameAt, total}=pattern(mode, adjacent);
    // A stream is a transport for individual responses. Only generate the next
    // name after the previous result has been sent. Never catch up with bursts.
    const deadline=Date.now()+15000;
    let earliest=0;
    for (let i=0; i<remaining; i++) {
      signal.throwIfAborted();
      if (Math.max(Date.now(),earliest)>=deadline) return;
      const wait=earliest-Date.now();
      if (wait>0) await delay(wait,undefined,{signal});
      const name=nameAt((index+i*step)%total);
      const result=await probe(name,signal);
      signal.throwIfAborted();
      earliest=result.startedAt+intervalMs;
      yield result;
    }
  }
  return {validate,scan};
}
