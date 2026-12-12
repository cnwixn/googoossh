'use strict';

const { spawn } = require('node:child_process');
const { discoverWindow, startCapture } = require('./win32-capture');
const { X11Input } = require('./x11-input');

const MIN_RESTART_MS = 2000;
const MAX_RESTART_MS = 10000;
const STOP_DELAY_MS = 5000;

/**
 * Captures an X11 display and fans it out as fragmented MP4 (H.264).
 *
 * Sources:
 *   x11    - ffmpeg x11grab on Linux (Xvfb/TurboVNC display)
 *   test   - ffmpeg lavfi test pattern
 *   win32  - VcXsrv window captured with PrintWindow, piped to ffmpeg rawvideo
 *
 * Clients get a cached ftyp+moov init segment followed by complete moof+mdat
 * fragments. Fragments are cut on keyframes, so late joiners can start at the
 * next fragment.
 */
class DisplayStream {
  constructor(opts) {
    this.opts = opts;
    this.clients = new Map();
    this.proc = null;
    this.captureProc = null;
    this.starting = false;
    this.init = null;
    this.mime = null;
    this.codec = null;
    this.generation = 0;
    this.buf = Buffer.alloc(0);
    this.initParts = [];
    this.initComplete = false;
    this.fragParts = [];
    this.fragActive = false;
    this.stderr = '';
    this.captureStderr = '';
    this.win32Info = null;
    this.restartTimer = null;
    this.stopTimer = null;
    this.stopping = false;
    this.closed = false;
    this.consecutiveFailures = 0;
    this.input = opts.source === 'win32' || opts.source === 'x11'
      ? new X11Input({
          display: opts.x11Display,
          debug: process.env.DEBUG_INPUT === '1',
        })
      : null;
  }

  add(ws) {
    this.clients.set(ws, { gotInit: false, waitingKey: true });
    if (process.env.DEBUG_FFMPEG) {
      console.log(`[display] viewer connected (${this.clients.size} total)`);
    }
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.init) this.sendInit(ws);
    this.ensureRunning();

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      this.handleInput(raw.toString());
    });

    const drop = () => this.remove(ws);
    ws.on('close', drop);
    ws.on('error', drop);
  }

  remove(ws) {
    if (!this.clients.delete(ws)) return;
    if (this.clients.size === 0) this.scheduleStop();
  }

  ensureRunning() {
    if (this.closed || this.proc || this.captureProc || this.starting || this.restartTimer) return;
    this.stopping = false;
    this.start();
  }

  start() {
    this.stopping = false;
    this.resetForStart();

    if (this.opts.source === 'win32') {
      this.startWin32();
      return;
    }
    this.spawnFfmpeg(buildFfmpegArgs(this.opts), false);
  }

  resetForStart() {
    this.buf = Buffer.alloc(0);
    this.init = null;
    this.mime = null;
    this.codec = null;
    this.initParts = [];
    this.initComplete = false;
    this.fragParts = [];
    this.fragActive = false;
    this.stderr = '';
    this.captureStderr = '';
    this.win32Info = null;
    for (const state of this.clients.values()) {
      state.gotInit = false;
      state.waitingKey = true;
    }
  }

  spawnFfmpeg(args, wantsStdin) {
    let child;
    try {
      child = spawn(this.opts.ffmpegPath, args, {
        stdio: wantsStdin ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      this.fail(err.message);
      return null;
    }

    this.proc = child;
    if (process.env.DEBUG_FFMPEG) {
      console.log('[ffmpeg]', this.opts.ffmpegPath, args.join(' '));
      console.log(`[display] ffmpeg started pid=${child.pid}`);
    }
    if (wantsStdin) {
      child.stdin.on('error', () => {});
    }

    child.stdout.on('data', (chunk) => this.onData(chunk));
    child.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-4000);
      if (process.env.DEBUG_FFMPEG) process.stderr.write(chunk);
    });
    child.on('error', (err) => {
      if (this.proc !== child) return;
      this.proc = null;
      this.fail(err.message);
    });
    child.on('exit', (code, signal) => {
      if (this.proc !== child) return;
      this.proc = null;
      if (this.stopping) return;
      const detail = this.stderr.trim();
      this.fail(`ffmpeg exited (${code ?? signal ?? 'unknown'})`, detail);
    });

    return child;
  }

  startWin32() {
    if (this.starting) return;
    this.starting = true;

    discoverWindow()
      .then((info) => {
        this.starting = false;
        if (this.closed || this.stopping || this.proc || this.captureProc || this.clients.size === 0) {
          return;
        }
        this.spawnWin32(info);
      })
      .catch((err) => {
        this.starting = false;
        if (this.closed || this.stopping) return;
        this.fail('VcXsrv capture unavailable', err.message);
      });
  }

  spawnWin32(info) {
    const fps = clampInt(this.opts.win32Fps, 15, 1, 30);
    this.win32Info = info;
    if (process.env.DEBUG_FFMPEG) {
      console.log(`[win32] capturing "${info.title}" hwnd=${info.hwnd} size=${info.width}x${info.height} fps=${fps}`);
    }

    const ffmpeg = this.spawnFfmpeg(buildWin32Args(info.width, info.height, fps), true);
    if (!ffmpeg) return;

    let capture;
    try {
      capture = startCapture(info, { win32Fps: fps });
    } catch (err) {
      this.fail('could not start the X11 window capture', err.message);
      return;
    }

    this.captureProc = capture;
    this.captureStderr = '';
    capture.stdout.pipe(ffmpeg.stdin);

    capture.stderr.on('data', (chunk) => {
      this.captureStderr = (this.captureStderr + chunk.toString('utf8')).slice(-4000);
      if (process.env.DEBUG_FFMPEG) process.stderr.write(chunk);
    });
    capture.on('error', (err) => {
      if (this.captureProc !== capture) return;
      this.captureProc = null;
      if (this.stopping) return;
      this.fail('X11 window capture failed', err.message);
    });
    capture.on('exit', (code, signal) => {
      if (this.captureProc !== capture) return;
      this.captureProc = null;
      if (this.stopping) return;
      this.fail(
        `X11 capture exited (${code ?? signal ?? 'unknown'})`,
        this.captureStderr.trim(),
      );
    });
  }

  stop() {
    this.closed = true;
    this.stopping = true;
    this.starting = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.terminateChildren('SIGTERM');
    if (this.input) this.input.close();
    for (const ws of this.clients.keys()) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
  }

  terminateChildren(signal) {
    const ffmpeg = this.proc;
    this.proc = null;
    if (ffmpeg) {
      try {
        ffmpeg.kill(signal);
      } catch {
        /* already gone */
      }
    }
    const capture = this.captureProc;
    this.captureProc = null;
    if (capture) {
      try {
        capture.kill();
      } catch {
        /* already gone */
      }
    }
  }

  onData(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;

    let offset = 0;
    while (this.buf.length - offset >= 8) {
      const size32 = this.buf.readUInt32BE(offset);
      const type = this.buf.toString('latin1', offset + 4, offset + 8);
      let size = size32;
      let header = 8;

      if (size32 === 1) {
        if (this.buf.length - offset < 16) break;
        const big = this.buf.readBigUInt64BE(offset + 8);
        if (big > BigInt(64 * 1024 * 1024)) {
          offset += 8;
          continue;
        }
        size = Number(big);
        header = 16;
      } else if (size32 === 0) {
        // A box extending to EOF is never valid in a live fragmented stream.
        this.buf = Buffer.alloc(0);
        return;
      }

      if (size < header) {
        offset += 4;
        continue;
      }
      if (this.buf.length - offset < size) break;

      const box = this.buf.subarray(offset, offset + size);
      offset += size;
      this.handleBox(type, box);
    }

    if (offset) this.buf = this.buf.subarray(offset);
  }

  handleBox(type, box) {
    if (!this.initComplete) {
      if (type === 'moof') {
        if (!this.initParts.length) return;
        this.init = Buffer.concat(this.initParts);
        this.codec = findAvcCodec(this.init);
        if (!this.codec) {
          this.fail('ffmpeg init segment has no avcC box');
          return;
        }
        this.initComplete = true;
        this.generation += 1;
        this.mime = `video/mp4; codecs="${this.codec}"`;
        this.consecutiveFailures = 0;
        if (process.env.DEBUG_FFMPEG) {
          console.log(`[ffmpeg] stream ready generation=${this.generation} codec=${this.codec} init=${this.init.length}B`);
        }
        for (const ws of this.clients.keys()) this.sendInit(ws);
        this.startFragment(box);
        return;
      }
      if (type === 'ftyp' || type === 'moov') {
        this.initParts.push(Buffer.from(box));
      }
      return;
    }

    if (type === 'moof') {
      this.startFragment(box);
      return;
    }
    if (!this.fragActive) return;

    this.fragParts.push(Buffer.from(box));
    if (type === 'mdat') {
      const fragment = Buffer.concat(this.fragParts);
      this.fragParts = [];
      this.fragActive = false;
      this.emitFragment(fragment);
    }
  }

  startFragment(moof) {
    this.fragParts = [Buffer.from(moof)];
    this.fragActive = true;
  }

  emitFragment(fragment) {
    for (const [ws, state] of [...this.clients]) {
      if (ws.readyState !== 1) {
        this.clients.delete(ws);
        continue;
      }
      if (!state.gotInit) {
        if (!this.init) continue;
        this.sendInit(ws);
      }
      state.waitingKey = false;
      try {
        ws.send(fragment, { binary: true });
      } catch {
        this.clients.delete(ws);
      }
    }
  }

  sendInit(ws) {
    const state = this.clients.get(ws);
    if (!state || !this.init || !this.mime) return;
    const payload = {
      type: 'init',
      mime: this.mime,
      codec: this.codec,
      generation: this.generation,
      data: this.init.toString('base64'),
    };
    try {
      ws.send(JSON.stringify(payload));
      state.gotInit = true;
      state.waitingKey = true;
    } catch {
      this.clients.delete(ws);
    }
  }

  handleInput(raw) {
    if (!this.input) return;

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || msg.type !== 'input') return;
    this.input.send(msg);
  }

  fail(message, detail = '') {
    this.starting = false;
    this.terminateChildren('SIGKILL');

    this.consecutiveFailures += 1;
    const info = detail || this.stderr.trim().split('\n').slice(-8).join('\n');
    console.error(`[display] ${message}${info ? `\n${info}` : ''}`);

    for (const ws of this.clients.keys()) {
      try {
        ws.send(JSON.stringify({ type: 'error', message, detail: info }));
      } catch {
        /* ignore */
      }
    }

    this.init = null;
    this.mime = null;
    this.codec = null;
    this.initParts = [];
    this.initComplete = false;
    this.buf = Buffer.alloc(0);
    this.fragParts = [];
    this.fragActive = false;

    if (this.clients.size > 0) this.scheduleRestart();
  }

  scheduleRestart() {
    if (this.restartTimer || this.stopping) return;
    const delay = Math.min(
      MAX_RESTART_MS,
      MIN_RESTART_MS * Math.max(1, Math.min(4, this.consecutiveFailures)),
    );
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.clients.size > 0 && !this.stopping) this.start();
    }, delay);
    if (this.restartTimer.unref) this.restartTimer.unref();
  }

  scheduleStop() {
    if (this.stopTimer) return;
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      if (this.clients.size > 0) return;
      this.stopping = true;
      this.starting = false;
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      this.terminateChildren('SIGTERM');
      this.init = null;
      this.mime = null;
      this.codec = null;
      this.buf = Buffer.alloc(0);
      this.initParts = [];
      this.initComplete = false;
      this.fragParts = [];
      this.fragActive = false;
    }, STOP_DELAY_MS);
    if (this.stopTimer.unref) this.stopTimer.unref();
  }
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function encoderArgs(fps) {
  const gop = Math.max(1, Math.round(fps / 2));
  return [
    '-an',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-profile:v', 'baseline',
    '-pix_fmt', 'yuv420p',
    '-g', String(gop),
    '-keyint_min', String(gop),
    '-sc_threshold', '0',
    '-bf', '0',
    '-crf', '23',
    '-maxrate', '5M',
    '-bufsize', '2M',
  ];
}

function muxerArgs() {
  return [
    '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
    '-flush_packets', '1',
    '-f', 'mp4',
    'pipe:1',
  ];
}

function buildFfmpegArgs({ source, size, fps, x11Display }) {
  const input = source === 'test'
    ? ['-re', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=${fps}`]
    : [
        '-f', 'x11grab',
        '-framerate', String(fps),
        '-video_size', size,
        '-draw_mouse', '0',
        '-i', `${x11Display}.0`,
      ];

  return [
    '-hide_banner',
    '-loglevel', 'error',
    ...input,
    ...encoderArgs(fps),
    ...muxerArgs(),
  ];
}

function buildWin32Args(width, height, fps) {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-f', 'rawvideo',
    '-pixel_format', 'bgra',
    '-video_size', `${width}x${height}`,
    '-framerate', String(fps),
    '-i', 'pipe:0',
    '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
    ...encoderArgs(fps),
    ...muxerArgs(),
  ];
}

function findAvcCodec(init) {
  const marker = Buffer.from('avcC');
  const idx = init.indexOf(marker);
  if (idx < 0 || idx + 8 > init.length) return null;
  const profile = init[idx + 5];
  const compat = init[idx + 6];
  const level = init[idx + 7];
  const hex = (n) => n.toString(16).padStart(2, '0');
  return `avc1.${hex(profile)}${hex(compat)}${hex(level)}`;
}

module.exports = { DisplayStream };
