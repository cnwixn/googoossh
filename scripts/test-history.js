'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { RecentLogins } = require('../lib/recent-logins');
const { SshSession } = require('../lib/ssh-session');

function temporaryDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('history survives a restart and only stores host and username', (t) => {
  const dir = temporaryDirectory(t);
  const store = new RecentLogins(dir);
  const knownHosts = path.join(dir, 'known_hosts');
  fs.writeFileSync(knownHosts, 'untouched');
  assert.deepEqual(store.list(), []);
  store.remember('host.example', 'alex');
  store.remember('HOST.example', 'alex');
  store.remember('host.example', 'Alex');
  store.remember('::1', 'alex');
  const reopened = new RecentLogins(dir);
  assert.equal(reopened.list().length, 3);
  for (const file of fs.readdirSync(store.dir)) {
    const data = JSON.parse(fs.readFileSync(path.join(store.dir, file)));
    assert.deepEqual(Object.keys(data), ['host', 'username']);
  }
  reopened.remove('host.example', 'alex');
  assert.equal(store.list().length, 2);
  assert.ok(store.list().some((item) => item.username === 'Alex'));
  store.clear();
  assert.deepEqual(reopened.list(), []);
  assert.equal(fs.readFileSync(knownHosts, 'utf8'), 'untouched');
});

test('OpenSSH only records authentication once, independent of terminal output', (t) => {
  const cfg = { host: 'host.example', username: 'alex', port: 22 };
  const store = new RecentLogins(temporaryDirectory(t));
  const session = new SshSession(cfg, {
    knownHosts: 'known_hosts',
    onAuthenticated: (host, user) => store.remember(host, user),
  });
  session.tmpDir = temporaryDirectory(t);
  assert.ok(session.sshArgs().includes('LocalCommand=echo ok > signed-in'));
  session.emitData('Password: ');
  session.checkLogin();
  assert.deepEqual(store.list(), []);
  fs.writeFileSync(path.join(session.tmpDir, 'signed-in'), 'ok\n');
  session.checkLogin();
  assert.deepEqual(store.list(), [{ host: cfg.host, username: cfg.username }]);
  store.clear();
  session.dispose();
  assert.deepEqual(store.list(), []);
  const privateSession = new SshSession(cfg, { knownHosts: 'known_hosts' });
  assert.ok(!privateSession.sshArgs().some((arg) => arg.includes('LocalCommand')));
});

test('Plink recognises the post-authentication prompt across chunks', () => {
  let count = 0;
  const session = new SshSession({}, { onAuthenticated: () => count++ });
  session.plinkMode = true;
  session.emitData('Press Return to');
  assert.equal(count, 0);
  session.emitData(' begin session');
  session.emitData('Press Return to begin session');
  session.dispose();
  assert.equal(count, 1);
});
