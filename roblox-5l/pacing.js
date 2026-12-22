import {setTimeout as delay} from 'node:timers/promises';

const TARGET = 0.95;
const FALLBACK = 1000;

export class CheckError extends Error {
  constructor(kind, retry = 0) {
    super(kind);
    this.retry = retry;
  }
}

function seconds(s) {
  return /^\d+(\.\d+)?$/.test(s) && Number.isFinite(Number(s)) ? Number(s) : null;
}

export function policy(headers) {
  const raw = headers.get('x-ratelimit-limit') || '';
  const count = seconds(raw.split(/[,;]/)[0].trim());
  const windows = [...raw.matchAll(/(?:^|,)\s*(\d+)\s*;\s*w\s*=\s*(\d+)/gi)]
    .map(([,cap,w])=>({cap:Number(cap),span:Number(w)*1000})).filter(w=>w.cap>0 && w.span>0);
  const reset = seconds(headers.get('x-ratelimit-reset'));
  const remaining = seconds(headers.get('x-ratelimit-remaining'));
  const interval = windows.length ? Math.ceil(Math.max(...windows.map(w=>w.span/(w.cap*TARGET)))) : FALLBACK;
  const reserve = count ? Math.min(count-1, Math.ceil(count*5/100)) : 0;
  return {interval:Math.max(10,interval),reserve,reset,remaining};
}

function retryDelay(headers, now, failures) {
  const raw=headers.get('retry-after');
  const wait=seconds(raw) ?? Math.ceil((Date.parse(raw)-now)/1000);
  if (wait>0) return Math.ceil(wait);
  return Math.max(seconds(headers.get('x-ratelimit-reset'))||0, Math.min(300,5*2**Math.min(6,failures)));
}

// One shared clock per endpoint. Charge at dispatch, including manual checks,
// aborted requests and unsuccessful calls. Never bank unused request slots.
export class Pacer {
  constructor(now=Date.now) {
    this.now=now;
    this.last=-Infinity;
    this.blockedUntil=0;
    this.resetAt=0;
    this.left=Infinity;
    this.interval=FALLBACK;
    this.inFlight=0;
    this.failures=0;
    this.factor=1;
    this.recoverAt=0;
    this.sequence=0;
    this.latest=0;
  }
  spacingMs() { return Math.ceil(this.interval/this.factor); }
  waitMs() {
    const now=this.now();
    const until=this.resetAt-now;
    const byQuota=until>0 ? (this.left<=0 ? until : Math.ceil((this.resetAt-this.last)/this.left)-(now-this.last)) : 0;
    return Math.max(0,this.blockedUntil-now,this.spacingMs()-(now-this.last),byQuota);
  }
  async acquire(signal) {
    for (;;) {
      signal.throwIfAborted();
      const wait=this.waitMs();
      if (!wait) {
        this.last=this.now();
        this.inFlight++;
        if (this.resetAt>this.last) this.left--;
        return ++this.sequence;
      }
      if (wait>1000 || this.blockedUntil>this.now()) throw new CheckError('limited',Math.ceil(wait/1000));
      await delay(wait,undefined,{signal});
    }
  }
  observe(id,response) {
    this.inFlight--;
    if (!response) return;
    const now=this.now();
    const {interval,reserve,reset,remaining}=policy(response.headers);
    if (response.status===429) {
      const retry=retryDelay(response.headers,now,this.failures++);
      // Quotas can be shared or tighter than the published policy. Back off
      // once per cooldown, even if several in-flight responses return 429.
      if (now>=this.blockedUntil) this.factor=Math.max(1/16,this.factor/2);
      this.blockedUntil=Math.max(this.blockedUntil,now+retry*1000);
      this.recoverAt=this.blockedUntil+60000;
    } else if (response.ok && now>=this.blockedUntil) {
      this.failures=0;
      if (this.factor<1 && now>=this.recoverAt) {
        this.factor=Math.min(1,Math.round((this.factor+0.1)*1000)/1000);
        this.recoverAt=now+60000;
      }
    }
    if (remaining===0 && response.status!==429)
      this.blockedUntil=Math.max(this.blockedUntil,now+1000*Math.max(1,reset??60));
    // Out-of-order successes cannot replenish a newer quota snapshot.
    if (id>=this.latest) {
      this.latest=id;
      this.interval=interval;
      if (remaining!==null && reset!==null) {
        const left=Math.max(0,remaining-reserve-this.inFlight);
        const end=now+Math.max(1,reset)*1000;
        const sameWindow=this.resetAt>now && end<=this.resetAt+1500;
        this.left=sameWindow ? Math.min(this.left,left) : left;
        this.resetAt=end;
      } else if (remaining!==null && remaining<=reserve && response.status!==429) {
        this.blockedUntil=Math.max(this.blockedUntil,now+60000);
      }
    }
    if (response.status===429) throw new CheckError('limited',Math.max(1,Math.ceil(this.waitMs()/1000)));
  }
}
