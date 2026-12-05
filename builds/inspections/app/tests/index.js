'use strict';
// Lets `node --test tests/` work: Node resolves the folder to this file,
// which loads every *.test.js file in it.
const fs = require('node:fs');
const path = require('node:path');

for (const f of fs.readdirSync(__dirname).filter((n) => n.endsWith('.test.js')).sort()) {
  require(path.join(__dirname, f));
}
