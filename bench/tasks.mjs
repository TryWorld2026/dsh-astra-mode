// External benchmark tasks: 20 self-contained CommonJS tasks with a visible test
// (initially failing) and a runner-side hidden acceptance test (never placed in the
// model workspace). `fixFiles` is only used by the mock model to apply the reference
// solution through the same command-based flow a real model uses.
const raw = String.raw;

export function writeFixScript(fixFiles, workspace) {
  const entries = Object.entries(fixFiles).map(([rel, content]) => `${JSON.stringify(rel)}: ${JSON.stringify(content)}`).join(',\n  ');
  return raw`const fs = require('node:fs');
const path = require('node:path');
const files = {
  ${entries}
};
const root = process.argv[2];
if (!root) {
  console.error('missing workspace root');
  process.exit(2);
}
for (const [rel, content] of Object.entries(files)) {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}
console.log('applied fix to ' + Object.keys(files).length + ' file(s) in ' + root);
`;
}

export const TASKS = [
  // ───────────────────────────── bugfix (10) ─────────────────────────────
  {
    id: 'range-sum-inclusive',
    category: 'bugfix',
    objective: 'rangeSum(start, end) in range.cjs must sum every integer from start through end, inclusive, and return 0 when start > end. Make node visible.test.cjs pass without editing visible.test.cjs.',
    files: {
      'range.cjs': raw`module.exports = function rangeSum(start, end) {
  let total = 0;
  for (let i = start; i < end; i += 1) total += i;
  return total;
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const rangeSum = require('./range.cjs');
assert.equal(rangeSum(1, 3), 6);
assert.equal(rangeSum(-2, 2), 0);
assert.equal(rangeSum(2, 2), 2);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const rangeSum = require(path.join(process.argv[2], 'range.cjs'));
assert.equal(rangeSum(1, 3), 6);
assert.equal(rangeSum(-2, 2), 0);
assert.equal(rangeSum(2, 2), 2);
assert.equal(rangeSum(5, 4), 0);
assert.equal(rangeSum(0, 0), 0);
assert.equal(rangeSum(1, 100), 5050);
console.log('hidden ok');
`,
    fixFiles: {
      'range.cjs': raw`module.exports = function rangeSum(start, end) {
  if (start > end) return 0;
  let total = 0;
  for (let i = start; i <= end; i += 1) total += i;
  return total;
};
`,
    },
  },
  {
    id: 'slugify-collapse',
    category: 'bugfix',
    objective: "slugify(input) in slug.cjs must lowercase the text, replace every run of characters outside a-z0-9 with a single '-', and strip leading/trailing '-'. Empty or punctuation-only input returns ''. Make node visible.test.cjs pass.",
    files: {
      'slug.cjs': raw`module.exports = function slugify(input) {
  return String(input).toLowerCase().trim().replace(/\s+/g, '-');
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const slugify = require('./slug.cjs');
assert.equal(slugify('Hello World'), 'hello-world');
assert.equal(slugify('  Hello   World  '), 'hello-world');
assert.equal(slugify('Version 2.0!'), 'version-2-0');
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const slugify = require(path.join(process.argv[2], 'slug.cjs'));
assert.equal(slugify('Hello World'), 'hello-world');
assert.equal(slugify('Version 2.0!'), 'version-2-0');
assert.equal(slugify('---A---B---'), 'a-b');
assert.equal(slugify('!!!'), '');
assert.equal(slugify('Foo_Bar Baz'), 'foo-bar-baz');
assert.equal(slugify('A  B'), 'a-b');
console.log('hidden ok');
`,
    fixFiles: {
      'slug.cjs': raw`module.exports = function slugify(input) {
  return String(input).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
};
`,
    },
  },
  {
    id: 'parse-csv-quotes',
    category: 'bugfix',
    objective: 'parseCsvLine(line) in csv.cjs must split one CSV line into fields: double-quoted fields may contain commas and doubled quotes ("" becomes one "); unquoted fields keep surrounding spaces; an empty line yields one empty field. Make node visible.test.cjs pass.',
    files: {
      'csv.cjs': raw`module.exports = function parseCsvLine(line) {
  return String(line).split(',');
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const parseCsvLine = require('./csv.cjs');
assert.deepEqual(parseCsvLine('a,b,c'), ['a', 'b', 'c']);
assert.deepEqual(parseCsvLine('"a,b",c'), ['a,b', 'c']);
assert.deepEqual(parseCsvLine('"He said ""hi""",x'), ['He said "hi"', 'x']);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const parseCsvLine = require(path.join(process.argv[2], 'csv.cjs'));
assert.deepEqual(parseCsvLine('a,b,c'), ['a', 'b', 'c']);
assert.deepEqual(parseCsvLine('"a,b",c'), ['a,b', 'c']);
assert.deepEqual(parseCsvLine('"He said ""hi""",x'), ['He said "hi"', 'x']);
assert.deepEqual(parseCsvLine(''), ['']);
assert.deepEqual(parseCsvLine('a,,b'), ['a', '', 'b']);
assert.deepEqual(parseCsvLine('"",tail'), ['', 'tail']);
assert.deepEqual(parseCsvLine('"a,b","c,d"'), ['a,b', 'c,d']);
assert.deepEqual(parseCsvLine(' a , b '), [' a ', ' b ']);
console.log('hidden ok');
`,
    fixFiles: {
      'csv.cjs': raw`module.exports = function parseCsvLine(line) {
  const text = String(line);
  const fields = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(field);
      field = '';
    } else {
      field += ch;
    }
  }
  fields.push(field);
  return fields;
};
`,
    },
  },
  {
    id: 'debounce-latest-args',
    category: 'bugfix',
    objective: 'debounce(fn, wait) in debounce.cjs must call fn once after a quiet wait period, with the arguments of the most recent call in that burst. Separate bursts call fn once each. Make node visible.test.cjs pass.',
    files: {
      'debounce.cjs': raw`module.exports = function debounce(fn, wait) {
  let timer = null;
  let savedArgs = null;
  return function debounced(...args) {
    if (timer === null) savedArgs = args;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...savedArgs);
    }, wait);
  };
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const debounce = require('./debounce.cjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  const calls = [];
  const debounced = debounce((value) => calls.push(value), 20);
  debounced(1);
  await sleep(5);
  debounced(2);
  debounced(3);
  await sleep(60);
  assert.deepEqual(calls, [3]);
  console.log('visible ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const debounce = require(path.join(process.argv[2], 'debounce.cjs'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  const first = [];
  const d1 = debounce((value) => first.push(value), 15);
  d1('a');
  d1('b');
  d1('c');
  await sleep(50);
  assert.deepEqual(first, ['c']);
  const second = [];
  const d2 = debounce((value) => second.push(value), 15);
  d2('one');
  d2('uno');
  await sleep(45);
  d2('two');
  d2('dos');
  await sleep(45);
  assert.deepEqual(second, ['uno', 'dos']);
  const third = [];
  const d3 = debounce((value) => third.push(value), 40);
  d3('x');
  await sleep(10);
  assert.deepEqual(third, []);
  d3('y');
  await sleep(20);
  assert.deepEqual(third, []);
  await sleep(40);
  assert.deepEqual(third, ['y']);
  console.log('hidden ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
`,
    fixFiles: {
      'debounce.cjs': raw`module.exports = function debounce(fn, wait) {
  let timer = null;
  let savedArgs = null;
  return function debounced(...args) {
    savedArgs = args;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...savedArgs);
    }, wait);
  };
};
`,
    },
  },
  {
    id: 'deep-merge-arrays',
    category: 'bugfix',
    objective: 'deepMerge(target, source) in merge.cjs must merge nested plain objects recursively, replace arrays wholesale (no concatenation), never mutate target or source, and ignore __proto__/constructor/prototype keys so no prototype is polluted. Make node visible.test.cjs pass.',
    files: {
      'merge.cjs': raw`module.exports = function deepMerge(target, source) {
  const out = { ...(target ?? {}) };
  for (const key of Object.keys(source ?? {})) {
    const next = source[key];
    const current = out[key];
    if (Array.isArray(next) && Array.isArray(current)) {
      out[key] = current.concat(next);
    } else if (next && typeof next === 'object' && !Array.isArray(next) && current && typeof current === 'object' && !Array.isArray(current)) {
      out[key] = deepMerge(current, next);
    } else {
      out[key] = next;
    }
  }
  return out;
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const deepMerge = require('./merge.cjs');
assert.deepEqual(deepMerge({ a: { b: 1 } }, { a: { c: 2 } }), { a: { b: 1, c: 2 } });
assert.deepEqual(deepMerge({ list: [1] }, { list: [2, 3] }), { list: [2, 3] });
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const deepMerge = require(path.join(process.argv[2], 'merge.cjs'));
assert.deepEqual(deepMerge({ a: { b: 1 } }, { a: { c: 2 } }), { a: { b: 1, c: 2 } });
assert.deepEqual(deepMerge({ list: [1] }, { list: [2, 3] }), { list: [2, 3] });
const proto = deepMerge({}, JSON.parse('{"__proto__":{"polluted":true},"safe":1}'));
assert.equal(proto.polluted, undefined);
assert.equal(Object.getPrototypeOf(proto), Object.prototype);
assert.equal(proto.safe, 1);
assert.equal(Object.prototype.hasOwnProperty.call(proto, '__proto__'), false);
const ctor = deepMerge({}, JSON.parse('{"constructor":{"prototype":{"hacked":true}}}'));
assert.equal({}.hacked, undefined);
assert.equal(Object.prototype.hasOwnProperty.call(ctor, 'constructor'), false);
const target = { nested: { keep: true }, items: [1] };
const source = { nested: { added: 2 }, items: [3, 4] };
const merged = deepMerge(target, source);
assert.deepEqual(merged, { nested: { keep: true, added: 2 }, items: [3, 4] });
assert.deepEqual(target, { nested: { keep: true }, items: [1] });
assert.deepEqual(source, { nested: { added: 2 }, items: [3, 4] });
console.log('hidden ok');
`,
    fixFiles: {
      'merge.cjs': raw`const BLOCKED = new Set(['__proto__', 'constructor', 'prototype']);
module.exports = function deepMerge(target, source) {
  const out = { ...(target ?? {}) };
  for (const key of Object.keys(source ?? {})) {
    if (BLOCKED.has(key)) continue;
    const next = source[key];
    const current = out[key];
    if (next && typeof next === 'object' && !Array.isArray(next) && current && typeof current === 'object' && !Array.isArray(current)) {
      out[key] = deepMerge(current, next);
    } else if (Array.isArray(next)) {
      out[key] = next.slice();
    } else {
      out[key] = next;
    }
  }
  return out;
};
`,
    },
  },
  {
    id: 'pagination-offset',
    category: 'bugfix',
    objective: 'paginate(items, page, pageSize) in pagination.cjs uses 1-based pages: page 1 returns the first pageSize items, pages past the end or invalid arguments (page < 1, non-integer page or pageSize, pageSize < 1) return []. Make node visible.test.cjs pass.',
    files: {
      'pagination.cjs': raw`module.exports = function paginate(items, page, pageSize) {
  const start = page * pageSize;
  return items.slice(start, start + pageSize);
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const paginate = require('./pagination.cjs');
const items = [1, 2, 3, 4, 5];
assert.deepEqual(paginate(items, 1, 2), [1, 2]);
assert.deepEqual(paginate(items, 2, 2), [3, 4]);
assert.deepEqual(paginate(items, 3, 2), [5]);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const paginate = require(path.join(process.argv[2], 'pagination.cjs'));
const items = [1, 2, 3, 4, 5];
assert.deepEqual(paginate(items, 1, 2), [1, 2]);
assert.deepEqual(paginate(items, 2, 2), [3, 4]);
assert.deepEqual(paginate(items, 3, 2), [5]);
assert.deepEqual(paginate(items, 99, 2), []);
assert.deepEqual(paginate(items, 0, 2), []);
assert.deepEqual(paginate(items, -1, 2), []);
assert.deepEqual(paginate(items, 1.5, 2), []);
assert.deepEqual(paginate(items, 1, 0), []);
assert.deepEqual(paginate([], 1, 10), []);
console.log('hidden ok');
`,
    fixFiles: {
      'pagination.cjs': raw`module.exports = function paginate(items, page, pageSize) {
  if (!Number.isInteger(page) || page < 1) return [];
  if (!Number.isInteger(pageSize) || pageSize < 1) return [];
  const start = (page - 1) * pageSize;
  return items.slice(start, start + pageSize);
};
`,
    },
  },
  {
    id: 'semver-compare-prerelease',
    category: 'bugfix',
    objective: "compareVersions(a, b) in semver.cjs returns -1, 0 or 1 using semver precedence: compare major/minor/patch numerically, a release is greater than any prerelease, and prerelease identifiers are compared dot by dot (numeric identifiers numerically, alphanumeric lexically, numeric < alphanumeric, shorter prefix < longer). Make node visible.test.cjs pass.",
    files: {
      'semver.cjs': raw`module.exports = function compareVersions(a, b) {
  const [ac, ap = ''] = String(a).split('-');
  const [bc, bp = ''] = String(b).split('-');
  const an = ac.split('.').map(Number);
  const bn = bc.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((an[i] ?? 0) !== (bn[i] ?? 0)) return (an[i] ?? 0) > (bn[i] ?? 0) ? 1 : -1;
  }
  if (ap === bp) return 0;
  if (ap === '') return 1;
  if (bp === '') return -1;
  return ap > bp ? 1 : -1;
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const compareVersions = require('./semver.cjs');
assert.equal(compareVersions('1.2.3', '1.2.4'), -1);
assert.equal(compareVersions('1.0.0-alpha', '1.0.0'), -1);
assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
assert.equal(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.1'), 0);
assert.equal(compareVersions('1.0.0-alpha.10', '1.0.0-alpha.2'), 1);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const compareVersions = require(path.join(process.argv[2], 'semver.cjs'));
assert.equal(compareVersions('1.2.3', '1.2.4'), -1);
assert.equal(compareVersions('1.0.0-alpha', '1.0.0'), -1);
assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
assert.equal(compareVersions('1.0.0-alpha.10', '1.0.0-alpha.2'), 1);
assert.equal(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1);
assert.equal(compareVersions('2.0.0-beta.2', '2.0.0-beta.11'), -1);
assert.equal(compareVersions('1.0.0-beta', '1.0.0-alpha'), 1);
assert.equal(compareVersions('1.0.0-alpha.beta', '1.0.0-beta'), -1);
console.log('hidden ok');
`,
    fixFiles: {
      'semver.cjs': raw`function compareIdentifiers(a, b) {
  const an = /^\d+$/.test(a);
  const bn = /^\d+$/.test(b);
  if (an && bn) {
    const diff = Number(a) - Number(b);
    return diff === 0 ? 0 : diff > 0 ? 1 : -1;
  }
  if (an) return -1;
  if (bn) return 1;
  return a === b ? 0 : a > b ? 1 : -1;
}
module.exports = function compareVersions(a, b) {
  const [ac, ...apParts] = String(a).split('-');
  const [bc, ...bpParts] = String(b).split('-');
  const an = ac.split('.').map(Number);
  const bn = bc.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((an[i] ?? 0) !== (bn[i] ?? 0)) return (an[i] ?? 0) > (bn[i] ?? 0) ? 1 : -1;
  }
  const ap = apParts.join('-');
  const bp = bpParts.join('-');
  if (ap === bp) return 0;
  if (ap === '') return 1;
  if (bp === '') return -1;
  const aIds = ap.split('.');
  const bIds = bp.split('.');
  const length = Math.max(aIds.length, bIds.length);
  for (let i = 0; i < length; i += 1) {
    if (aIds[i] === undefined) return -1;
    if (bIds[i] === undefined) return 1;
    const cmp = compareIdentifiers(aIds[i], bIds[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
};
`,
    },
  },
  {
    id: 'retry-backoff-jitter',
    category: 'bugfix',
    objective: 'backoffDelay(attempt, baseMs, capMs, jitterRatio, rand) in backoff.cjs: attempt starts at 1 (non-positive attempts behave like 1); exponential = min(capMs, baseMs * 2^(attempt-1)); the jitter factor is 1 + (rand() * 2 - 1) * jitterRatio; the rounded result is clamped to [0, capMs]. Make node visible.test.cjs pass.',
    files: {
      'backoff.cjs': raw`module.exports = function backoffDelay(attempt, baseMs, capMs, jitterRatio = 0.2, rand = Math.random) {
  const exponential = baseMs * 2 ** (attempt - 1);
  const jitter = exponential * jitterRatio * (rand() * 2 - 1);
  return Math.round(exponential + jitter);
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const backoffDelay = require('./backoff.cjs');
assert.equal(backoffDelay(1, 100, 1000, 0.2, () => 0), 80);
assert.equal(backoffDelay(10, 100, 1000, 0.2, () => 1), 1000);
assert.equal(backoffDelay(2, 100, 1000, 0, () => 0.5), 200);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const backoffDelay = require(path.join(process.argv[2], 'backoff.cjs'));
assert.equal(backoffDelay(1, 100, 1000, 0.2, () => 0), 80);
assert.equal(backoffDelay(10, 100, 1000, 0.2, () => 1), 1000);
assert.equal(backoffDelay(2, 100, 1000, 0, () => 0.5), 200);
assert.equal(backoffDelay(3, 100, 1000, 0.5, () => 1), 600);
assert.equal(backoffDelay(2, 100, 1000, 0, () => 0), 200);
assert.equal(backoffDelay(6, 100, 1000, 0, () => 0.5), 1000);
assert.equal(backoffDelay(6, 100, 1000, 0.2, () => 0), 800);
assert.equal(backoffDelay(6, 100, 1000, 0.2, () => 1), 1000);
assert.equal(backoffDelay(0, 100, 1000, 0, () => 0.5), 100);
console.log('hidden ok');
`,
    fixFiles: {
      'backoff.cjs': raw`module.exports = function backoffDelay(attempt, baseMs, capMs, jitterRatio = 0.2, rand = Math.random) {
  const step = Math.max(1, Math.floor(attempt));
  const exponential = Math.min(capMs, baseMs * 2 ** (step - 1));
  const factor = 1 + (rand() * 2 - 1) * jitterRatio;
  return Math.max(0, Math.min(capMs, Math.round(exponential * factor)));
};
`,
    },
  },
  {
    id: 'event-emitter-once',
    category: 'bugfix',
    objective: 'Emitter in emitter.cjs: emit must iterate a snapshot so a once listener removing itself does not skip the listeners that follow it (and removals/additions during emit do not change the current emit); once listeners fire exactly once; emit returns true when the event had listeners. Make node visible.test.cjs pass.',
    files: {
      'emitter.cjs': raw`class Emitter {
  constructor() {
    this.listeners = new Map();
  }
  on(name, fn) {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
    return this;
  }
  once(name, fn) {
    const wrapper = (...args) => {
      this.off(name, wrapper);
      fn(...args);
    };
    return this.on(name, wrapper);
  }
  off(name, fn) {
    const list = this.listeners.get(name);
    if (!list) return this;
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
    return this;
  }
  emit(name, ...args) {
    const list = this.listeners.get(name);
    if (!list || list.length === 0) return false;
    for (const fn of list) fn(...args);
    return true;
  }
}
module.exports = Emitter;
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const Emitter = require('./emitter.cjs');
const emitter = new Emitter();
const seen = [];
emitter.on('x', (value) => seen.push('on1:' + value));
emitter.once('x', (value) => seen.push('once:' + value));
emitter.on('x', (value) => seen.push('on2:' + value));
assert.equal(emitter.emit('x', 1), true);
assert.deepEqual(seen, ['on1:1', 'once:1', 'on2:1']);
assert.equal(emitter.emit('x', 2), true);
assert.deepEqual(seen, ['on1:1', 'once:1', 'on2:1', 'on1:2', 'on2:2']);
assert.equal(emitter.emit('nope'), false);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const Emitter = require(path.join(process.argv[2], 'emitter.cjs'));
const a = new Emitter();
const order = [];
a.once('e', () => order.push('once'));
a.on('e', () => order.push('after'));
a.on('e', () => order.push('tail'));
assert.equal(a.emit('e'), true);
assert.deepEqual(order, ['once', 'after', 'tail']);
assert.equal(a.emit('e'), true);
assert.deepEqual(order, ['once', 'after', 'tail', 'after', 'tail']);
const b = new Emitter();
let hits = 0;
b.once('m', () => { hits += 1; });
b.once('m', () => { hits += 1; });
b.on('m', () => { hits += 10; });
assert.equal(b.emit('m'), true);
assert.equal(hits, 12);
assert.equal(b.emit('m'), true);
assert.equal(hits, 22);
const c = new Emitter();
const log = [];
const second = () => log.push('second');
c.on('z', () => { log.push('first'); c.off('z', second); });
c.on('z', second);
c.on('z', () => log.push('third'));
c.emit('z');
assert.deepEqual(log, ['first', 'second', 'third']);
const d = new Emitter();
const late = [];
d.on('q', () => { late.push('first'); d.on('q', () => late.push('late')); });
d.emit('q');
assert.deepEqual(late, ['first']);
d.emit('q');
assert.deepEqual(late, ['first', 'first', 'late']);
console.log('hidden ok');
`,
    fixFiles: {
      'emitter.cjs': raw`class Emitter {
  constructor() {
    this.listeners = new Map();
  }
  on(name, fn) {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
    return this;
  }
  once(name, fn) {
    const wrapper = (...args) => {
      this.off(name, wrapper);
      fn(...args);
    };
    return this.on(name, wrapper);
  }
  off(name, fn) {
    const list = this.listeners.get(name);
    if (!list) return this;
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
    return this;
  }
  emit(name, ...args) {
    const list = this.listeners.get(name);
    if (!list || list.length === 0) return false;
    for (const fn of [...list]) fn(...args);
    return true;
  }
}
module.exports = Emitter;
`,
    },
  },
  {
    id: 'cache-lru-get',
    category: 'bugfix',
    objective: 'LRU(capacity) in lru.cjs: get(key) returns the value (or undefined) and refreshes that key as most recently used; set(key, value) updates or inserts, evicting the least recently used key only when adding a new key beyond capacity; a capacity of 0 stores nothing. Make node visible.test.cjs pass.',
    files: {
      'lru.cjs': raw`class LRU {
  constructor(capacity) {
    this.capacity = Math.max(0, capacity);
    this.map = new Map();
  }
  get(key) {
    return this.map.has(key) ? this.map.get(key) : undefined;
  }
  set(key, value) {
    if (this.capacity === 0) return this;
    if (!this.map.has(key) && this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, value);
    return this;
  }
  get size() {
    return this.map.size;
  }
}
module.exports = LRU;
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const LRU = require('./lru.cjs');
const cache = new LRU(2);
cache.set('a', 1).set('b', 2);
assert.equal(cache.get('a'), 1);
cache.set('c', 3);
assert.equal(cache.get('b'), undefined);
assert.equal(cache.get('a'), 1);
assert.equal(cache.get('c'), 3);
assert.equal(cache.size, 2);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const LRU = require(path.join(process.argv[2], 'lru.cjs'));
const a = new LRU(2);
a.set('a', 1).set('b', 2);
a.set('a', 10);
a.set('c', 3);
assert.equal(a.get('b'), undefined);
assert.equal(a.get('a'), 10);
assert.equal(a.get('c'), 3);
assert.equal(a.size, 2);
const zero = new LRU(0);
zero.set('x', 1);
assert.equal(zero.size, 0);
assert.equal(zero.get('x'), undefined);
const b = new LRU(2);
b.set('a', 1).set('b', 2);
assert.equal(b.get('missing'), undefined);
b.set('c', 3);
assert.equal(b.get('a'), undefined);
assert.equal(b.get('b'), 2);
assert.equal(b.get('c'), 3);
const c = new LRU(2);
c.set('a', 1).set('b', 2);
c.set('a', 9);
assert.equal(c.size, 2);
assert.equal(c.get('a'), 9);
assert.equal(c.get('b'), 2);
c.get('a');
c.get('b');
c.set('d', 4);
assert.equal(c.get('a'), undefined);
assert.equal(c.get('b'), 2);
assert.equal(c.get('d'), 4);
console.log('hidden ok');
`,
    fixFiles: {
      'lru.cjs': raw`class LRU {
  constructor(capacity) {
    this.capacity = Math.max(0, capacity);
    this.map = new Map();
  }
  get(key) {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }
  set(key, value) {
    if (this.capacity === 0) return this;
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, value);
    return this;
  }
  get size() {
    return this.map.size;
  }
}
module.exports = LRU;
`,
    },
  },

  // ───────────────────────────── feature (7) ─────────────────────────────
  {
    id: 'todo-store-persist',
    category: 'feature',
    objective: "TodoStore in todo.cjs persists items to a JSON file. add(text) assigns the next id (1 + the highest existing id, stable across reloads), complete(id) marks the item done and moves it to the end of the list (returns false when unknown), list() returns clones, and TodoStore.open(file) reloads persisted items with their ids and order. Make node visible.test.cjs pass.",
    files: {
      'todo.cjs': raw`const fs = require('node:fs');
class TodoStore {
  constructor(file, items = []) {
    this.file = file;
    this.items = items;
  }
  add(text) {
    const item = { id: this.items.length + 1, text: String(text), done: false };
    this.items.push(item);
    this.save();
    return { ...item };
  }
  complete(id) {
    const item = this.items.find((entry) => entry.id === id);
    if (!item) return false;
    item.done = true;
    this.save();
    return true;
  }
  list() {
    return this.items.map((item) => ({ ...item }));
  }
  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.items));
  }
  static open(file) {
    if (!fs.existsSync(file)) return new TodoStore(file);
    return new TodoStore(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  }
}
module.exports = TodoStore;
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const TodoStore = require('./todo.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-visible-'));
const file = path.join(dir, 'todos.json');
try {
  const store = TodoStore.open(file);
  const first = store.add('write tests');
  const second = store.add('ship fix');
  assert.deepEqual(first, { id: 1, text: 'write tests', done: false });
  assert.equal(second.id, 2);
  assert.equal(store.complete(first.id), true);
  assert.deepEqual(store.list().map((item) => [item.id, item.done]), [[2, false], [1, true]]);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const TodoStore = require(path.join(process.argv[2], 'todo.cjs'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-hidden-'));
const file = path.join(dir, 'todos.json');
try {
  const store = TodoStore.open(file);
  const a = store.add('a');
  const b = store.add('b');
  const c = store.add('c');
  assert.equal(store.complete(b.id), true);
  assert.deepEqual(store.list().map((item) => item.id), [a.id, c.id, b.id]);
  const reloaded = TodoStore.open(file);
  assert.deepEqual(reloaded.list(), store.list());
  const d = reloaded.add('d');
  assert.equal(d.id, 4);
  assert.equal(reloaded.complete(999), false);
  assert.equal(reloaded.complete(b.id), true);
  assert.deepEqual(reloaded.list().map((item) => item.id), [a.id, c.id, d.id, b.id]);
  fs.writeFileSync(file, JSON.stringify([{ id: 5, text: 'five', done: false }, { id: 2, text: 'two', done: true }]));
  const sparse = TodoStore.open(file);
  const next = sparse.add('six');
  assert.equal(next.id, 6);
  assert.deepEqual(sparse.list().map((item) => item.id), [5, 2, 6]);
  assert.equal(new Set(sparse.list().map((item) => item.id)).size, 3);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('hidden ok');
`,
    fixFiles: {
      'todo.cjs': raw`const fs = require('node:fs');
class TodoStore {
  constructor(file, items = []) {
    this.file = file;
    this.items = items.map((item) => ({ id: item.id, text: item.text, done: item.done === true }));
  }
  nextId() {
    return this.items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  }
  add(text) {
    const item = { id: this.nextId(), text: String(text), done: false };
    this.items.push(item);
    this.save();
    return { ...item };
  }
  complete(id) {
    const index = this.items.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    const [item] = this.items.splice(index, 1);
    item.done = true;
    this.items.push(item);
    this.save();
    return true;
  }
  list() {
    return this.items.map((item) => ({ ...item }));
  }
  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.items));
  }
  static open(file) {
    if (!fs.existsSync(file)) return new TodoStore(file);
    return new TodoStore(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  }
}
module.exports = TodoStore;
`,
    },
  },
  {
    id: 'url-query-merge',
    category: 'feature',
    objective: "mergeQuery(url, params) in query.cjs merges params into the URL query: existing keys stay unless overridden, null/undefined params are skipped, other values are stringified and encoded (including keys), a #fragment is preserved after the query, and no '?' is added when the query is empty. Make node visible.test.cjs pass.",
    files: {
      'query.cjs': raw`module.exports = function mergeQuery(url, params) {
  const [base, query = ''] = String(url).split('?');
  const search = new URLSearchParams(query);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined) continue;
    search.set(key, value === null ? 'null' : String(value));
  }
  const encoded = search.toString();
  return encoded ? base + '?' + encoded : base;
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const mergeQuery = require('./query.cjs');
assert.equal(mergeQuery('/api?a=1', { b: 2 }), '/api?a=1&b=2');
assert.equal(mergeQuery('/api?a=1', { a: 3 }), '/api?a=3');
assert.equal(mergeQuery('/api?x=1', { b: null }), '/api?x=1');
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const mergeQuery = require(path.join(process.argv[2], 'query.cjs'));
assert.equal(mergeQuery('/api?a=1', { b: 2 }), '/api?a=1&b=2');
assert.equal(mergeQuery('/api?a=1', { a: 3 }), '/api?a=3');
assert.equal(mergeQuery('/p?x=1', { b: undefined, c: null, d: 0, e: '' }), '/p?x=1&d=0&e=');
assert.equal(mergeQuery('/p?x=1#top', { y: 'a b' }), '/p?x=1&y=a+b#top');
assert.equal(mergeQuery('/p', { 'a&b': 'c=d' }), '/p?a%26b=c%3Dd');
assert.equal(mergeQuery('/p', {}), '/p');
assert.equal(mergeQuery('/p?', {}), '/p');
assert.equal(mergeQuery('/p#frag', { q: 'x' }), '/p?q=x#frag');
console.log('hidden ok');
`,
    fixFiles: {
      'query.cjs': raw`module.exports = function mergeQuery(url, params) {
  const text = String(url);
  const hashIndex = text.indexOf('#');
  const beforeHash = hashIndex >= 0 ? text.slice(0, hashIndex) : text;
  const hash = hashIndex >= 0 ? text.slice(hashIndex) : '';
  const queryIndex = beforeHash.indexOf('?');
  const base = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const query = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : '';
  const search = new URLSearchParams(query);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === null || value === undefined) continue;
    search.set(key, String(value));
  }
  const encoded = search.toString();
  return (encoded ? base + '?' + encoded : base) + hash;
};
`,
    },
  },
  {
    id: 'inventory-reserve',
    category: 'feature',
    objective: 'Inventory in inventory.cjs: reserve(orderId, sku, qty) succeeds only for a positive integer qty with enough available stock (stock minus other reservations), is idempotent for the same orderId+sku+qty (returns true without reserving twice), and returns false for the same orderId with different sku/qty; release(orderId) frees a reservation; available(sku) reports unreserved stock. Make node visible.test.cjs pass.',
    files: {
      'inventory.cjs': raw`class Inventory {
  constructor(stock = {}) {
    this.stock = { ...stock };
    this.reservations = new Map();
  }
  available(sku) {
    let reserved = 0;
    for (const entry of this.reservations.values()) if (entry.sku === sku) reserved += entry.qty;
    return (this.stock[sku] ?? 0) - reserved;
  }
  reserve(orderId, sku, qty) {
    if (!this.stock[sku] || this.stock[sku] < qty) return false;
    this.reservations.set(orderId, { sku, qty });
    return true;
  }
  release(orderId) {
    return this.reservations.delete(orderId);
  }
}
module.exports = Inventory;
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const Inventory = require('./inventory.cjs');
const inv = new Inventory({ A: 5 });
assert.equal(inv.reserve('o1', 'A', 2), true);
assert.equal(inv.available('A'), 3);
assert.equal(inv.reserve('o2', 'A', 4), false);
assert.equal(inv.available('A'), 3);
assert.equal(inv.reserve('o3', 'A', 3), true);
assert.equal(inv.available('A'), 0);
assert.equal(inv.release('o1'), true);
assert.equal(inv.available('A'), 2);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const Inventory = require(path.join(process.argv[2], 'inventory.cjs'));
const inv = new Inventory({ A: 5 });
assert.equal(inv.reserve('o1', 'A', 2), true);
assert.equal(inv.reserve('o1', 'A', 2), true);
assert.equal(inv.available('A'), 3);
assert.equal(inv.reserve('o1', 'A', 3), false);
assert.equal(inv.reserve('o1', 'OTHER', 2), false);
assert.equal(inv.available('A'), 3);
assert.equal(inv.reserve('o2', 'A', 0), false);
assert.equal(inv.reserve('o2', 'A', -1), false);
assert.equal(inv.reserve('o2', 'A', 1.5), false);
assert.equal(inv.available('A'), 3);
assert.equal(inv.reserve('o3', 'Z', 1), false);
assert.equal(inv.available('Z'), 0);
assert.equal(inv.release('o1'), true);
assert.equal(inv.available('A'), 5);
assert.equal(inv.release('o1'), false);
assert.equal(inv.available('A'), 5);
assert.equal(inv.reserve('p1', 'A', 3), true);
assert.equal(inv.reserve('p2', 'A', 2), true);
assert.equal(inv.reserve('p3', 'A', 1), false);
assert.equal(inv.available('A'), 0);
assert.equal(inv.release('p1'), true);
assert.equal(inv.reserve('p3', 'A', 1), true);
assert.equal(inv.available('A'), 2);
console.log('hidden ok');
`,
    fixFiles: {
      'inventory.cjs': raw`class Inventory {
  constructor(stock = {}) {
    this.stock = { ...stock };
    this.reservations = new Map();
  }
  available(sku) {
    let reserved = 0;
    for (const entry of this.reservations.values()) if (entry.sku === sku) reserved += entry.qty;
    return (this.stock[sku] ?? 0) - reserved;
  }
  reserve(orderId, sku, qty) {
    if (!Number.isInteger(qty) || qty <= 0) return false;
    if (!(sku in this.stock)) return false;
    const existing = this.reservations.get(orderId);
    if (existing) return existing.sku === sku && existing.qty === qty;
    if (this.available(sku) < qty) return false;
    this.reservations.set(orderId, { sku, qty });
    return true;
  }
  release(orderId) {
    return this.reservations.delete(orderId);
  }
}
module.exports = Inventory;
`,
    },
  },
  {
    id: 'markdown-table-align',
    category: 'feature',
    objective: "formatTable(rows, aligns) in table.cjs renders a markdown table: every column is padded to max(3, longest cell) characters; the separator line honors aligns ('left' => ':--', 'right' => '--:', 'center' => ':-:', missing => '---') sized to the column width; rows may have fewer cells than columns (missing cells are empty). Make node visible.test.cjs pass.",
    files: {
      'table.cjs': raw`module.exports = function formatTable(rows, aligns = []) {
  const matrix = rows.map((row) => row.map((cell) => String(cell ?? '')));
  const columns = Math.max(...matrix.map((row) => row.length));
  const widths = [];
  for (let c = 0; c < columns; c += 1) {
    widths.push(Math.max(...matrix.map((row) => (row[c] ?? '').length)));
  }
  const line = (row) => '| ' + widths.map((width, c) => (row[c] ?? '').padEnd(width)).join(' | ') + ' |';
  const separator = '| ' + widths.map(() => '---').join(' | ') + ' |';
  return [line(matrix[0] ?? []), separator, ...matrix.slice(1).map(line)].join('\n');
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const formatTable = require('./table.cjs');
const table = formatTable([['Name', 'Qty'], ['A', '10']], ['left', 'right']);
assert.equal(table, ['| Name | Qty |', '| :--- | --: |', '| A    | 10  |'].join('\n'));
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const formatTable = require(path.join(process.argv[2], 'table.cjs'));
assert.equal(
  formatTable([['Name', 'Qty'], ['A', '10']], ['left', 'right']),
  ['| Name | Qty |', '| :--- | --: |', '| A    | 10  |'].join('\n'),
);
assert.equal(
  formatTable([['id', 'v'], ['1', 'x']], [null, 'center']),
  ['| id  | v   |', '| --- | :-: |', '| 1   | x   |'].join('\n'),
);
assert.equal(
  formatTable([['a', 'b'], ['longvalue'], ['x', 'y', 'z']], ['left', 'right', null]),
  [
    '| a         | b   |     |',
    '| :-------- | --: | --- |',
    '| longvalue |     |     |',
    '| x         | y   | z   |',
  ].join('\n'),
);
assert.equal(
  formatTable([['x'], ['y']]),
  ['| x   |', '| --- |', '| y   |'].join('\n'),
);
console.log('hidden ok');
`,
    fixFiles: {
      'table.cjs': raw`function separatorCell(width, align) {
  if (align === 'left') return ':' + '-'.repeat(width - 1);
  if (align === 'right') return '-'.repeat(width - 1) + ':';
  if (align === 'center') return ':' + '-'.repeat(width - 2) + ':';
  return '-'.repeat(width);
}
module.exports = function formatTable(rows, aligns = []) {
  const matrix = rows.map((row) => row.map((cell) => String(cell ?? '')));
  const columns = Math.max(aligns.length, ...matrix.map((row) => row.length));
  const widths = [];
  for (let c = 0; c < columns; c += 1) {
    const longest = Math.max(0, ...matrix.map((row) => (row[c] ?? '').length));
    widths.push(Math.max(3, longest));
  }
  const line = (row) => '| ' + widths.map((width, c) => (row[c] ?? '').padEnd(width)).join(' | ') + ' |';
  const separator = '| ' + widths.map((width, c) => separatorCell(width, aligns[c] ?? null)).join(' | ') + ' |';
  return [line(matrix[0] ?? []), separator, ...matrix.slice(1).map(line)].join('\n');
};
`,
    },
  },
  {
    id: 'rate-limiter-window',
    category: 'feature',
    objective: 'SlidingWindowLimiter(limit, windowMs, now) in limiter.cjs: allow() records the current time and returns true while fewer than limit timestamps are still inside the sliding window; a timestamp expires exactly when now - timestamp >= windowMs; rejected calls do not consume capacity; limit 0 always rejects. Make node visible.test.cjs pass.',
    files: {
      'limiter.cjs': raw`class SlidingWindowLimiter {
  constructor(limit, windowMs, now = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = [];
  }
  allow() {
    const now = this.now();
    if (this.hits.length < this.limit) {
      this.hits.push(now);
      return true;
    }
    if (now - this.hits[0] >= this.windowMs) {
      this.hits = [now];
      return true;
    }
    return false;
  }
}
module.exports = SlidingWindowLimiter;
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const SlidingWindowLimiter = require('./limiter.cjs');
let time = 0;
const limiter = new SlidingWindowLimiter(2, 1000, () => time);
assert.equal(limiter.allow(), true);
time = 100;
assert.equal(limiter.allow(), true);
time = 200;
assert.equal(limiter.allow(), false);
time = 1000;
assert.equal(limiter.allow(), true);
time = 1010;
assert.equal(limiter.allow(), false);
time = 1100;
assert.equal(limiter.allow(), true);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const SlidingWindowLimiter = require(path.join(process.argv[2], 'limiter.cjs'));
let t = 0;
const single = new SlidingWindowLimiter(1, 500, () => t);
assert.equal(single.allow(), true);
t = 499;
assert.equal(single.allow(), false);
t = 500;
assert.equal(single.allow(), true);
t = 999;
assert.equal(single.allow(), false);
t = 1000;
assert.equal(single.allow(), true);
const two = new SlidingWindowLimiter(2, 100, () => t);
t = 0;
assert.equal(two.allow(), true);
t = 10;
assert.equal(two.allow(), true);
t = 20;
assert.equal(two.allow(), false);
t = 30;
assert.equal(two.allow(), false);
t = 100;
assert.equal(two.allow(), true);
t = 105;
assert.equal(two.allow(), false);
t = 110;
assert.equal(two.allow(), true);
const burst = new SlidingWindowLimiter(2, 50, () => t);
t = 200;
assert.equal(burst.allow(), true);
t = 210;
assert.equal(burst.allow(), true);
t = 260;
assert.equal(burst.allow(), true);
t = 261;
assert.equal(burst.allow(), true);
t = 262;
assert.equal(burst.allow(), false);
const none = new SlidingWindowLimiter(0, 100, () => 0);
assert.equal(none.allow(), false);
console.log('hidden ok');
`,
    fixFiles: {
      'limiter.cjs': raw`class SlidingWindowLimiter {
  constructor(limit, windowMs, now = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = [];
  }
  allow() {
    const now = this.now();
    this.hits = this.hits.filter((at) => now - at < this.windowMs);
    if (this.hits.length >= this.limit) return false;
    this.hits.push(now);
    return true;
  }
}
module.exports = SlidingWindowLimiter;
`,
    },
  },
  {
    id: 'template-render-escape',
    category: 'feature',
    objective: "render(template, data) in template.cjs replaces {{path}} with the HTML-escaped value (& < > \" ' become &amp; &lt; &gt; &quot; &#39;) and {{{path}}} with the raw value; dotted paths read nested data; null/undefined/missing values become ''. Make node visible.test.cjs pass.",
    files: {
      'template.cjs': raw`module.exports = function render(template, data) {
  return String(template).replace(/\{\{\{?\s*([\w.]+)\s*\}?\}\}/g, (match, path) => {
    const value = path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), data);
    return value == null ? '' : String(value);
  });
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const render = require('./template.cjs');
assert.equal(render('Hi {{name}}', { name: '<b>Ann</b>' }), 'Hi &lt;b&gt;Ann&lt;/b&gt;');
assert.equal(render('Hi {{{name}}}', { name: '<b>Ann</b>' }), 'Hi <b>Ann</b>');
assert.equal(render('{{missing}}!', {}), '!');
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const render = require(path.join(process.argv[2], 'template.cjs'));
assert.equal(render('{{v}}', { v: 'a & b < c > d " e \' f' }), 'a &amp; b &lt; c &gt; d &quot; e &#39; f');
assert.equal(render('{{user.name}}', { user: { name: 'Bo & "C"' } }), 'Bo &amp; &quot;C&quot;');
assert.equal(render('{{{user.name}}}', { user: { name: 'A & B' } }), 'A & B');
assert.equal(render('{{n}}/{{flag}}', { n: 0, flag: false }), '0/false');
assert.equal(render('{{a}}-{{{a}}}-{{b}}', { a: '<x>', b: '&' }), '&lt;x&gt;-<x>-&amp;');
assert.equal(render('plain text', {}), 'plain text');
console.log('hidden ok');
`,
    fixFiles: {
      'template.cjs': raw`function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function lookup(data, path) {
  const value = path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), data);
  return value == null ? '' : String(value);
}
module.exports = function render(template, data) {
  return String(template).replace(/\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g, (match, rawPath, escapedPath) => {
    if (rawPath !== undefined) return lookup(data, rawPath);
    return escapeHtml(lookup(data, escapedPath));
  });
};
`,
    },
  },
  {
    id: 'config-validate-types',
    category: 'feature',
    objective: "validateConfig(schema, value) in validate.cjs collects every type error: schema is { type, optional?, fields? } with types string/number/boolean/object/array; nested object fields are validated recursively; error strings are '<path>: expected <type>, got <actual>' using dot paths and actual types array/null/undefined; optional fields with undefined value are skipped. Make node visible.test.cjs pass.",
    files: {
      'validate.cjs': raw`function actualType(value) {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  return typeof value;
}
module.exports = function validateConfig(schema, value) {
  const errors = [];
  for (const [key, rule] of Object.entries(schema.fields ?? {})) {
    const fieldValue = value == null ? undefined : value[key];
    if (rule.optional && fieldValue === undefined) continue;
    const type = actualType(fieldValue);
    if (type !== rule.type) {
      errors.push(key + ': expected ' + rule.type + ', got ' + type);
      return errors;
    }
  }
  return errors;
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const validateConfig = require('./validate.cjs');
const errors = validateConfig(
  { type: 'object', fields: { name: { type: 'string' }, age: { type: 'number' } } },
  { name: 1, age: 'x' },
);
assert.deepEqual(errors, ['name: expected string, got number', 'age: expected number, got string']);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const validateConfig = require(path.join(process.argv[2], 'validate.cjs'));
const schema = {
  type: 'object',
  fields: {
    user: { type: 'object', fields: { name: { type: 'string' }, age: { type: 'number' } } },
    tags: { type: 'array' },
    active: { type: 'boolean', optional: true },
  },
};
assert.deepEqual(
  validateConfig(schema, { user: { name: 5, age: 'old', extra: true }, tags: 'nope' }),
  ['user.name: expected string, got number', 'user.age: expected number, got string', 'tags: expected array, got string'],
);
assert.deepEqual(validateConfig(schema, { user: 'str', tags: [] }), ['user: expected object, got string']);
assert.deepEqual(
  validateConfig(schema, { user: null, tags: null, active: undefined }),
  ['user: expected object, got null', 'tags: expected array, got null'],
);
assert.deepEqual(
  validateConfig(schema, {}),
  ['user: expected object, got undefined', 'tags: expected array, got undefined'],
);
assert.deepEqual(validateConfig(schema, { user: { name: 'a', age: 1 }, tags: [], active: false }), []);
console.log('hidden ok');
`,
    fixFiles: {
      'validate.cjs': raw`function actualType(value) {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  return typeof value;
}
function validateNode(rule, value, path, errors) {
  if (rule.optional && value === undefined) return;
  const type = actualType(value);
  if (type !== rule.type) {
    errors.push(path + ': expected ' + rule.type + ', got ' + type);
    return;
  }
  if (rule.type === 'object' && rule.fields) {
    for (const [key, child] of Object.entries(rule.fields)) {
      validateNode(child, value[key], path ? path + '.' + key : key, errors);
    }
  }
}
module.exports = function validateConfig(schema, value) {
  const errors = [];
  validateNode(schema, value, '', errors);
  return errors;
};
`,
    },
  },

  // ───────────────────────── refactor/regression (3) ─────────────────────────
  {
    id: 'queue-scheduler-priority',
    category: 'refactor',
    objective: 'PriorityQueue in queue.cjs: dequeue and peek return the highest-priority task first (default priority 0), and tasks with equal priority are served in FIFO insertion order. Make node visible.test.cjs pass.',
    files: {
      'queue.cjs': raw`class PriorityQueue {
  constructor() {
    this.items = [];
  }
  enqueue(task, priority = 0) {
    const item = { task, priority };
    let index = 0;
    while (index < this.items.length && this.items[index].priority > priority) index += 1;
    this.items.splice(index, 0, item);
    return this;
  }
  dequeue() {
    const item = this.items.shift();
    return item === undefined ? undefined : item.task;
  }
  peek() {
    return this.items[0] === undefined ? undefined : this.items[0].task;
  }
  get size() {
    return this.items.length;
  }
}
module.exports = PriorityQueue;
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const PriorityQueue = require('./queue.cjs');
const queue = new PriorityQueue();
queue.enqueue('low', 1);
queue.enqueue('b', 2);
queue.enqueue('c', 2);
assert.equal(queue.peek(), 'b');
assert.deepEqual([queue.dequeue(), queue.dequeue(), queue.dequeue()], ['b', 'c', 'low']);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const PriorityQueue = require(path.join(process.argv[2], 'queue.cjs'));
const ties = new PriorityQueue();
ties.enqueue('t1', 5);
ties.enqueue('t2', 5);
ties.enqueue('t3', 5);
assert.deepEqual([ties.dequeue(), ties.dequeue(), ties.dequeue()], ['t1', 't2', 't3']);
const mixed = new PriorityQueue();
mixed.enqueue('a', 1);
mixed.enqueue('b', 2);
mixed.enqueue('c', 2);
mixed.enqueue('d', 0);
mixed.enqueue('e', 2);
mixed.enqueue('f');
assert.equal(mixed.size, 6);
assert.equal(mixed.peek(), 'b');
assert.deepEqual([mixed.dequeue(), mixed.dequeue(), mixed.dequeue(), mixed.dequeue(), mixed.dequeue(), mixed.dequeue()], ['b', 'c', 'e', 'a', 'd', 'f']);
assert.equal(mixed.size, 0);
assert.equal(mixed.peek(), undefined);
assert.equal(mixed.dequeue(), undefined);
const negatives = new PriorityQueue();
negatives.enqueue('x', -5);
negatives.enqueue('y', -1);
negatives.enqueue('z');
assert.deepEqual([negatives.dequeue(), negatives.dequeue(), negatives.dequeue()], ['z', 'y', 'x']);
console.log('hidden ok');
`,
    fixFiles: {
      'queue.cjs': raw`class PriorityQueue {
  constructor() {
    this.items = [];
  }
  enqueue(task, priority = 0) {
    const item = { task, priority };
    let index = 0;
    while (index < this.items.length && this.items[index].priority >= priority) index += 1;
    this.items.splice(index, 0, item);
    return this;
  }
  dequeue() {
    const item = this.items.shift();
    return item === undefined ? undefined : item.task;
  }
  peek() {
    return this.items[0] === undefined ? undefined : this.items[0].task;
  }
  get size() {
    return this.items.length;
  }
}
module.exports = PriorityQueue;
`,
    },
  },
  {
    id: 'diff-lines-lcs',
    category: 'refactor',
    objective: "diffLines(a, b) in diff.cjs returns line-level diff ops ({ op: 'equal'|'delete'|'insert', line }) forming a minimal longest-common-subsequence diff: applying the ops reconstructs a and b, equals are maximized, deletes come before inserts on ties, and repeated lines are handled stably. Make node visible.test.cjs pass.",
    files: {
      'diff.cjs': raw`module.exports = function diffLines(a, b) {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  const ops = [];
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    if (i >= right.length) {
      ops.push({ op: 'delete', line: left[i] });
    } else if (i >= left.length) {
      ops.push({ op: 'insert', line: right[i] });
    } else if (left[i] === right[i]) {
      ops.push({ op: 'equal', line: left[i] });
    } else {
      ops.push({ op: 'delete', line: left[i] });
      ops.push({ op: 'insert', line: right[i] });
    }
  }
  return ops;
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const diffLines = require('./diff.cjs');
assert.deepEqual(diffLines(['a', 'b', 'c'], ['a', 'c', 'd']), [
  { op: 'equal', line: 'a' },
  { op: 'delete', line: 'b' },
  { op: 'equal', line: 'c' },
  { op: 'insert', line: 'd' },
]);
assert.deepEqual(diffLines(['same'], ['same']), [{ op: 'equal', line: 'same' }]);
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const diffLines = require(path.join(process.argv[2], 'diff.cjs'));
function lcsLength(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[a.length][b.length];
}
function apply(ops) {
  const left = [];
  const right = [];
  for (const step of ops) {
    if (step.op === 'equal') {
      left.push(step.line);
      right.push(step.line);
    } else if (step.op === 'delete') {
      left.push(step.line);
    } else if (step.op === 'insert') {
      right.push(step.line);
    } else {
      throw new Error('unknown op ' + step.op);
    }
  }
  return [left, right];
}
function check(a, b) {
  const ops = diffLines(a, b);
  const [left, right] = apply(ops);
  assert.deepEqual(left, a);
  assert.deepEqual(right, b);
  assert.equal(ops.filter((step) => step.op === 'equal').length, lcsLength(a, b));
  return ops;
}
check(['a', 'b', 'c'], ['a', 'c', 'd']);
check([], ['a', 'b']);
check(['a'], []);
check(['x', 'y', 'x'], ['x', 'x']);
const repeated = check(['x', 'y', 'x'], ['x', 'x']);
assert.equal(repeated.filter((step) => step.op === 'delete').length, 1);
assert.equal(repeated.filter((step) => step.op === 'insert').length, 0);
assert.deepEqual(repeated, [
  { op: 'equal', line: 'x' },
  { op: 'delete', line: 'y' },
  { op: 'equal', line: 'x' },
]);
const inserted = check(['a', 'c'], ['a', 'b', 'c']);
assert.deepEqual(inserted, [
  { op: 'equal', line: 'a' },
  { op: 'insert', line: 'b' },
  { op: 'equal', line: 'c' },
]);
console.log('hidden ok');
`,
    fixFiles: {
      'diff.cjs': raw`module.exports = function diffLines(a, b) {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  const n = left.length;
  const m = right.length;
  const table = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = left[i] === right[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      ops.push({ op: 'equal', line: left[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push({ op: 'delete', line: left[i] });
      i += 1;
    } else {
      ops.push({ op: 'insert', line: right[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ op: 'delete', line: left[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ op: 'insert', line: right[j] });
    j += 1;
  }
  return ops;
};
`,
    },
  },
  {
    id: 'path-normalize-relative',
    category: 'refactor',
    objective: "normalizePath(input) in pathutil.cjs treats every input as rooted at '/': it collapses '.' and empty segments, applies '..' but never goes above the root, collapses repeated slashes, drops trailing slashes (root stays '/'), and always returns a '/'-prefixed path. Make node visible.test.cjs pass.",
    files: {
      'pathutil.cjs': raw`const { posix } = require('node:path');
module.exports = function normalizePath(input) {
  return posix.normalize(String(input));
};
`,
    },
    visibleTest: raw`const assert = require('node:assert/strict');
const normalizePath = require('./pathutil.cjs');
assert.equal(normalizePath('/a/./b/../c'), '/a/c');
assert.equal(normalizePath('/a/b/'), '/a/b');
assert.equal(normalizePath('/a//b'), '/a/b');
console.log('visible ok');
`,
    hiddenTest: raw`const assert = require('node:assert/strict');
const path = require('node:path');
const normalizePath = require(path.join(process.argv[2], 'pathutil.cjs'));
assert.equal(normalizePath('/a/./b/../c'), '/a/c');
assert.equal(normalizePath('/a/b/'), '/a/b');
assert.equal(normalizePath('/a//b'), '/a/b');
assert.equal(normalizePath('/../../x'), '/x');
assert.equal(normalizePath('a/../../b'), '/b');
assert.equal(normalizePath(''), '/');
assert.equal(normalizePath('.'), '/');
assert.equal(normalizePath('//a///b/'), '/a/b');
assert.equal(normalizePath('/a/..'), '/');
assert.equal(normalizePath('a/b/../../../c'), '/c');
assert.equal(normalizePath('/var/log/./app/../run'), '/var/log/run');
console.log('hidden ok');
`,
    fixFiles: {
      'pathutil.cjs': raw`module.exports = function normalizePath(input) {
  const parts = String(input ?? '').split('/');
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(part);
  }
  return '/' + out.join('/');
};
`,
    },
  },
];

export const TASK_IDS = TASKS.map(task => task.id);
