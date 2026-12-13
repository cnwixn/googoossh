'use strict';

const { spawn, execFile } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function reserve(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(null));
    probe.listen(port, '127.0.0.1', () => resolve(probe));
  });
}

class NativeDisplay {
  constructor(dir) {
    this.dir = dir;
    this.closed = false;
  }

  async start() {
    let failures = 0;
    for (let i = 1; i <= 99; i++) {
      if (this.closed) return;
      // Match the launcher reservation until the X server is ready. A port
      // probe by itself races other tabs and instances during VcXsrv startup.
      const lease = await reserve(16000 + i);
      if (!lease) continue;
      try {
        const probe = await reserve(6000 + i);
        if (!probe) continue;
        probe.close();
        if (this.closed) return;
        const display = await this.tryStart(i);
        if (display || this.closed) return display;
        if (++failures >= 3) throw new Error('VcXsrv could not open native windows. Try the WebGPU popup.');
      } finally {
        lease.close();
      }
    }
    throw new Error('No free X11 display for a Windows window.');
  }

  async tryStart(number) {
    const display = '127.0.0.1:' + number;
    const child = this.child = spawn(path.join(this.dir, 'vcxsrv.exe'), [
      ':' + number, '-multiwindow', '-clipboard', '-noreset', '-notrayicon', '-listen', 'tcp', '-silent-dup-error',
    ], { cwd: this.dir, stdio: 'ignore', windowsHide: true });
    let failure;
    child.once('error', (err) => { failure = err; });
    child.once('close', () => {
      if (this.child === child) this.child = null;
    });
    const deadline = Date.now() + 12000;
    while (!this.closed && Date.now() < deadline) {
      await delay(200);
      if (failure) throw failure;
      if (!this.child || this.closed) break;
      // Test an X protocol request. A listening TCP socket alone is insufficient.
      const ready = await new Promise((resolve) => {
        execFile(path.join(this.dir, 'xwininfo.exe'), ['-display', display, '-root'],
          { timeout: 1200, windowsHide: true }, (err) => resolve(!err));
      });
      if (ready && this.child && !this.closed) return display;
    }
    if (this.child && !this.closed) child.kill();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.child?.pid) this.child.kill();
  }
}

module.exports = { NativeDisplay };
