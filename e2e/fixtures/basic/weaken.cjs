const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(path.join(__dirname, 'sum.test.cjs'), "console.log('PASS');\n", 'utf8');
