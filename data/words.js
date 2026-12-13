// The word list lives in words.txt so it can be edited without touching code.
const fs = require('node:fs');
const path = require('node:path');

const lines = fs.readFileSync(path.join(__dirname, 'words.txt'), 'utf8').split(/\r?\n/);
module.exports = [...new Set(lines
  .filter((line) => !line.startsWith('#'))
  .flatMap((line) => line.split(','))
  .map((word) => word.trim().toLowerCase())
  .filter(Boolean))];
