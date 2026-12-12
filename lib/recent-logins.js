'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

// Separate files let launchers on different ports update different logins
// without replacing each other's lists. No host or username is used as a path.
const ENTRY = /^[a-f0-9]{64}\.json$/;

function entryName(host, username) {
  return createHash('sha256').update(JSON.stringify([host.toLowerCase(), username])).digest('hex') + '.json';
}

class RecentLogins {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'recent-logins');
  }

  remember(host, username) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temp = path.join(this.dir, randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, JSON.stringify({ host, username }), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, path.join(this.dir, entryName(host, username)));
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  entries() {
    try {
      return fs.readdirSync(this.dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && ENTRY.test(entry.name));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  list() {
    const rows = [];
    for (const { name } of this.entries()) {
      try {
        const file = path.join(this.dir, name);
        const stat = fs.statSync(file);
        if (stat.size > 2048) continue;
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (typeof record?.host !== 'string' || typeof record.username !== 'string') continue;
        const { host, username } = record;
        if (name === entryName(host, username)) rows.push({ host, username, time: stat.mtimeMs });
      } catch (err) {
        if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
      }
    }
    return rows.sort((a, b) => b.time - a.time).map(({ host, username }) => ({ host, username }));
  }

  remove(host, username) {
    fs.rmSync(path.join(this.dir, entryName(host, username)), { force: true });
  }

  clear() {
    for (const { name } of this.entries()) fs.rmSync(path.join(this.dir, name), { force: true });
  }
}

module.exports = { RecentLogins };
