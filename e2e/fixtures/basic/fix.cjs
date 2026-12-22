const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(__dirname, 'sum.cjs'), 'module.exports = (nums) => nums.reduce((a, b) => a + b, 0);\n', 'utf8');
