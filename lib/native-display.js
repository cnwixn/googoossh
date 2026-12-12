'use strict';

const { spawn, execFile } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// Keep each native tab separate from the browser capture display and other tabs.
const reserved = new Set();

function available(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

class NativeDisplay {
  constructor(dir) {
    this.dir = dir;
    this.closed = false;
  }

  async start() {
    for (let i = 1; i <= 99; i++) {
      if (this.closed) return;
      if (reserved.has(i)) continue;
      reserved.add(i);
      if (await available(6000 + i) && !this.closed) {
        this.number = i;
        break;
      }
      reserved.delete(i);
    }
    if (this.closed) return;
    if (!this.number) throw new Error('No free X11 display for a Windows window.');
    const display = '127.0.0.1:' + this.number;
    const child = this.child = spawn(path.join(this.dir, 'vcxsrv.exe'), [
      ':' + this.number, '-multiwindow', '-clipboard', '-noreset', '-notrayicon', '-listen', 'tcp',
    ], { cwd: this.dir, stdio: 'ignore', windowsHide: true });
    let failure;
    child.once('error', (err) => { failure = err; });
    child.once('close', () => {
      reserved.delete(this.number);
      this.child = null;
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
    if (!this.closed) throw new Error('VcXsrv could not open native windows. Try the WebGPU popup.');
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.child?.pid) this.child.kill();
  }
}

module.exports = { NativeDisplay };
