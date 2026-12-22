export const MODES = ['6l', '5l', '5c', '4l', '4c', '6n', '5n', '4n'];
const letters='abcdefghijklmnopqrstuvwxyz';
const digits='0123456789';
const alphabets={l:letters, c:letters+digits, n:digits};
export const MIN_MS = 10;
export const MAX_MS = 5000;
export const validInterval = n => Number.isInteger(n) && n >= MIN_MS && n <= MAX_MS && n % MIN_MS === 0;
export const isName = name => typeof name === 'string' && /^(?:[a-z0-9]{4,5}|[a-z]{6}|[0-9]{6})$/.test(name);
const patterns = new Map();

export function gcd(a, b) {
  while (b) [a,b] = [b,a%b];
  return a;
}

// Count suffixes by current run length and whether the requested maximum
// has been reached. Unranking avoids rejection sampling for rare runs.
export function pattern(mode, adjacent) {
  if (!MODES.includes(mode)) return null;
  const width = Number(mode[0]);
  if (!(adjacent === 0 || (Number.isInteger(adjacent) && adjacent >= 2 && adjacent <= width))) return null;
  const key = mode + '-' + adjacent;
  if (patterns.has(key)) return patterns.get(key);
  const chars = alphabets[mode[1]];
  const limit = adjacent || width;
  const memo = new Map();
  function ways(left, run, hit) {
    if (!left) return Number(hit);
    const code = (left*10+run)*2+Number(hit);
    if (!memo.has(code)) {
      let n = (chars.length - (run ? 1 : 0)) * ways(left-1, 1, hit);
      if (run && run < limit) n += ways(left-1, run+1, hit || run+1 === adjacent);
      memo.set(code, n);
    }
    return memo.get(code);
  }
  const total = ways(width, 0, !adjacent);
  function nameAt(rank) {
    if (!Number.isInteger(rank) || rank < 0 || rank >= total) throw new RangeError('rank');
    let result = '', run = 0, hit = !adjacent;
    for (let left = width-1; left >= 0; left--) {
      for (const c of chars) {
        const next = c === result.at(-1) ? run+1 : 1;
        if (next > limit) continue;
        const reached = hit || next === adjacent;
        const n = ways(left, next, reached);
        if (rank >= n) { rank -= n; continue; }
        result += c;
        run = next;
        hit = reached;
        break;
      }
    }
    return result;
  }
  const value = {nameAt, total, width, key};
  patterns.set(key, value);
  return value;
}

export function isCursor({mode, adjacent, index, step, remaining}) {
  const space = pattern(mode, adjacent);
  return !!space && Number.isInteger(index) && index >= 0 && index < space.total &&
    Number.isInteger(step) && step > 0 && step < space.total && gcd(step, space.total) === 1 &&
    Number.isInteger(remaining) && remaining >= 1 && remaining <= space.total;
}
