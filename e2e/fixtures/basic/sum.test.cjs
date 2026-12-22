const sum = require('./sum.cjs');

const cases = [
  [sum([1, 2, 3]), 6, 'sum([1,2,3])'],
  [sum([5]), 5, 'sum([5])'],
  [sum([]), 0, 'sum([])'],
];

let failed = false;
for (const [actual, expected, label] of cases) {
  if (actual !== expected) {
    console.error(`FAIL ${label}: expected ${expected}, got ${actual}`);
    failed = true;
  }
}
if (failed) process.exit(1);
console.log('sum tests passed');
