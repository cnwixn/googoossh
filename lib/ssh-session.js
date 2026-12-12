'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { NativeDisplay } = require('./native-display');

let nodePty = null;
if (process.env.DISABLE_NODE_PTY !== '1') {
  try {
    // Optional dependency: when present, SSH gets a real local PTY (and ConPTY on Windows).
    nodePty = require('node-pty');
  } catch {
    nodePty = null;
  }
}

const HOST_RE = /^[A-Za-z0-9._:-]{1,253}$/;
const USER_RE = /^[A-Za-z0-9._-]{1,64}$/;
const DISPLAY_RE = /^(?:[A-Za-z0-9._-]+)?:[0-9]{1,2}(?:\.[0-9]{1,2})?$/;
let windowsUserSid;

class SshSession {
  constructor(cfg, opts) {
    this.cfg = cfg;
    this.opts = opts;
    this.proc = null;
    this.tmpDir = null;
    this.usingPty = false;
    this.finished = false;
    this.plinkMode = false;
    this.plinkBanner = false;
    this.plinkTail = '';
    this.authTimer = null;
  }

  async start() {
    if (this.opts.demo) {
      this.startDemo();
      return;
    }

    this.validate();
    if (this.opts.nativeWindows) {
      this.nativeDisplay = new NativeDisplay(this.opts.vcxsrvDir);
      this.opts.display = await this.nativeDisplay.start();
      if (this.finished) return;
    }

    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'googoossh-' + process.pid + '-'));
    if (process.platform === 'win32' && (this.cfg.privateKey || this.cfg.password)) {
      this.restrictWindowsDirectory();
    }

    if (
      process.platform === 'win32' &&
      this.opts.plinkPath &&
      this.cfg.password &&
      !this.cfg.privateKey
    ) {
      this.startPlink();
      return;
    }

    const args = this.sshArgs();
    const env = {
      ...process.env,
      TERM: 'xterm-256color',
      DISPLAY: this.opts.display,
    };
    this.addHelperPath(env);

    if (this.cfg.password && process.platform !== 'win32') {
      env.SSH_ASKPASS = path.join(__dirname, '..', 'scripts', 'askpass.sh');
      env.SSH_ASKPASS_REQUIRE = 'force';
      env.SSH_PASSWORD = this.cfg.password;
    }

    this.spawnProcess(process.env.OPENSSH_PATH || 'ssh', args, env);
    if (this.opts.onAuthenticated) {
      this.authTimer = setInterval(() => this.checkLogin(), 350);
      this.authTimer.unref();
    }
    this.cfg.password = '';
    this.cfg.privateKey = '';
  }

  startPlink() {
    const passwordFile = path.join(this.tmpDir, 'password.txt');
    fs.writeFileSync(passwordFile, String(this.cfg.password), { mode: 0o600 });

    this.plinkMode = true;
    this.plinkTail = '';
    this.plinkBanner = false;

    const env = {
      ...process.env,
      TERM: 'xterm-256color',
      DISPLAY: this.opts.display,
    };
    this.addHelperPath(env);

    // Plink is bundled with VcXsrv. It supports -pwfile (no password in argv),
    // X11 forwarding (-X) and a real PTY (-t).
    const args = [
      '-X',
      '-t',
      '-P', String(Number(this.cfg.port)),
      '-l', this.cfg.username,
      '-pwfile', passwordFile,
      this.cfg.host,
    ];
    this.spawnProcess(this.opts.plinkPath, args, env);
    this.cfg.password = '';
  }

  addHelperPath(env) {
    if (process.platform !== 'win32' || !this.opts.vcxsrvDir) return;
    // Windows OpenSSH looks for xauth on PATH when forwarding X11.
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
    env[pathKey] = `${this.opts.vcxsrvDir};${env[pathKey] || ''}`;
  }

  restrictWindowsDirectory() {
    const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    const options = { encoding: 'utf8', windowsHide: true };
    if (!windowsUserSid) {
      const identity = execFileSync(path.join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
      windowsUserSid = identity.match(/\bS-\d+(?:-\d+)+\b/)?.[0];
      if (!windowsUserSid) throw new Error('Could not determine the Windows identity for SSH credentials.');
    }
    execFileSync(path.join(system32, 'icacls.exe'), [
      this.tmpDir, '/inheritance:r', '/grant:r', `*${windowsUserSid}:(OI)(CI)F`,
    ], options);
  }

  validate() {
    const { host, username } = this.cfg;

    if (typeof host !== 'string' || !HOST_RE.test(host) || host.startsWith('-')) {
      throw new Error('Invalid host name.');
    }
    if (typeof username !== 'string' || !USER_RE.test(username) || username.startsWith('-')) {
      throw new Error('Invalid username.');
    }

    const port = Number(this.cfg.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid port.');
    }

    if (this.cfg.privateKey && String(this.cfg.privateKey).length > 128 * 1024) {
      throw new Error('Private key is too large.');
    }
    if (this.cfg.password && String(this.cfg.password).length > 4096) {
      throw new Error('Password is too long.');
    }
    if (!DISPLAY_RE.test(this.opts.display)) {
      throw new Error('Invalid X11 display.');
    }
  }

  sshArgs() {
    const cfg = this.cfg;
    const args = [
      cfg.trustedX11 ? '-Y' : '-X',
      '-p', String(Number(cfg.port)),
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', `UserKnownHostsFile="${this.opts.knownHosts.replace(/\\/g, '/')}"`,
      '-o', 'ConnectTimeout=15',
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'NumberOfPasswordPrompts=3',
    ];

    if (this.opts.onAuthenticated) {
      // OpenSSH runs this fixed command locally after authentication. The
      // working directory is the per-session temporary directory. Never
      // interpolate a hostname, username, or other user input into it.
      args.push('-o', 'PermitLocalCommand=yes', '-o', 'LocalCommand=echo ok > signed-in');
    }
    if (process.platform === 'win32' && this.opts.vcxsrvDir) {
      const xauth = path.join(this.opts.vcxsrvDir, 'xauth.exe');
      if (fs.existsSync(xauth)) args.push('-o', `XAuthLocation="${xauth.replace(/\\/g, '/')}"`);
    }

    if (cfg.privateKey) {
      const keyPath = path.join(this.tmpDir, 'id_key');
      let key = String(cfg.privateKey).replace(/\r\n/g, '\n');
      if (!key.endsWith('\n')) key += '\n';
      fs.writeFileSync(keyPath, key, { mode: 0o600 });
      args.push('-i', keyPath, '-o', 'IdentitiesOnly=yes');
    }

    args.push(`${cfg.username}@${cfg.host}`);
    return args;
  }

  startDemo() {
    const isWin = process.platform === 'win32';
    let file;
    let args;

    if (isWin) {
      // ConPTY can crash when the server has no interactive console (services,
      // detached processes). cmd.exe over pipes is stable and good enough for
      // the local demo; production SSH runs on Linux with forkpty.
      file = 'cmd.exe';
      args = [];
      this.spawnProcess(file, args, { ...process.env, TERM: 'xterm-256color' }, os.homedir(), true);
      return;
    }

    file = process.env.SHELL || '/bin/bash';
    args = nodePty ? ['-l'] : ['-i'];
    this.spawnProcess(file, args, { ...process.env, TERM: 'xterm-256color' }, os.homedir());
  }

  spawnProcess(file, args, env, cwd = this.tmpDir || process.cwd(), forcePipe = false) {
    if (nodePty && !forcePipe) {
      const cols = this.clamp(this.cfg.cols, 80, 2, 500);
      const rows = this.clamp(this.cfg.rows, 24, 2, 300);
      this.usingPty = true;
      try {
        this.proc = nodePty.spawn(file, args, {
          name: 'xterm-256color',
          cols,
          rows,
          cwd,
          env,
          useConptyDll: process.platform === 'win32',
        });
      } catch (err) {
        this.finished = true;
        this.cleanupTmp();
        throw new Error(`Could not start ${file}: ${err.message}`);
      }
      this.proc.onData((data) => this.emitData(data));
      this.proc.onExit(({ exitCode, signal }) => this.finish(exitCode, signal));
      return;
    }

    this.usingPty = false;
    const spawnArgs = /^ssh(?:\.exe)?$/i.test(path.basename(file)) ? ['-tt', ...args] : args;
    this.proc = spawn(file, spawnArgs, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.proc.stdout.setEncoding('utf8').on('data', (data) => this.emitData(data));
    this.proc.stderr.setEncoding('utf8').on('data', (data) => this.emitData(data));
    this.proc.on('error', (err) => {
      this.emitData(`\r\n[spawn error] ${err.message}\r\n`);
      this.finish(1, null);
    });
    this.proc.on('exit', (code, signal) => this.finish(code, signal));
  }

  write(data) {
    if (!this.proc) return;
    try {
      if (this.usingPty) {
        this.proc.write(data);
      } else {
        // The Windows demo uses cmd.exe over pipes and needs CRLF for Enter.
        const input = this.opts.demo && process.platform === 'win32'
          ? data.replace(/\r(?!\n)/g, '\r\n')
          : data;
        this.proc.stdin.write(input);
      }
    } catch {
      /* process is gone */
    }
  }

  resize(cols, rows) {
    if (!this.usingPty || !this.proc) return;
    const c = this.clamp(cols, 80, 2, 500);
    const r = this.clamp(rows, 24, 2, 300);
    try {
      this.proc.resize(c, r);
    } catch {
      /* ignore */
    }
  }

  dispose() {
    if (this.finished) return;
    this.finished = true;
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
    }
    this.cleanupTmp();
  }

  finish(code, signal) {
    if (this.finished) return;
    this.finished = true;
    this.proc = null;
    this.cleanupTmp();
    if (this.opts.onExit) this.opts.onExit(code ?? 0, signal ?? null);
  }

  emitData(data) {
    if (this.finished) return;
    if (this.plinkMode && !this.plinkBanner) {
      this.plinkTail = (this.plinkTail + data).slice(-400);
      if (/Press Return to begin session/i.test(this.plinkTail)) {
        this.plinkBanner = true;
        this.markAuthenticated();
        // Plink waits for one Return after authentication. Press it for the
        // user so the shell appears immediately.
        setTimeout(() => this.write('\r'), 150);
      }
    }
    if (this.opts.onData) this.opts.onData(data);
  }

  markAuthenticated() {
    const callback = this.opts.onAuthenticated;
    if (!callback) return;
    this.opts.onAuthenticated = null;
    clearInterval(this.authTimer);
    callback(this.cfg.host, this.cfg.username);
  }

  checkLogin() {
    if (!this.tmpDir || !this.opts.onAuthenticated || this.plinkMode) return;
    const marker = path.join(this.tmpDir, 'signed-in');
    if (fs.existsSync(marker)) this.markAuthenticated();
  }

  cleanupTmp() {
    clearInterval(this.authTimer);
    this.checkLogin();
    this.nativeDisplay?.close();
    if (!this.tmpDir) return;
    try {
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    this.tmpDir = null;
  }

  clamp(value, fallback, min, max) {
    const n = Number.parseInt(value, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
}

module.exports = { SshSession };
