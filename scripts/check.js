'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const projectDir = path.join(__dirname, '..');
const files = ['server.js', 'scripts/check.js'];

for (const dir of ['lib', 'public', 'scripts', 'win']) {
  const absolute = path.join(projectDir, dir);
  if (!fs.existsSync(absolute)) continue;
  for (const entry of fs.readdirSync(absolute)) {
    if (entry.endsWith('.js')) files.push(path.join(dir, entry));
  }
}

const unique = [...new Set(files)].sort();
for (const file of unique) {
  execFileSync(process.execPath, ['--check', path.join(projectDir, file)], {
    stdio: 'inherit',
  });
}

console.log(`Parsed ${unique.length} JavaScript files.`);
