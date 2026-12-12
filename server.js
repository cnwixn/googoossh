'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const express = require('express');
const { WebSocketServer } = require('ws');

const { SshSession } = require('./lib/ssh-session');
const { RecentLogins } = require('./lib/recent-logins');
const { DisplayStream } = require('./lib/display-stream');

const PORT = clampInt(process.env.PORT, 3000, 1, 65535);
const BIND_HOST = process.env.BIND_HOST || '127.0.0.1';
const DEMO = process.env.DEMO_MODE === '1';
const RAW_DISPLAY_SOURCE = process.env.DISPLAY_SOURCE || 'x11';
const DISPLAY_SOURCE = RAW_DISPLAY_SOURCE === 'test'
  ? 'test'
  : RAW_DISPLAY_SOURCE === 'win32'
    ? 'win32'
    : 'x11';
const X11_DISPLAY = process.env.X11_DISPLAY || (DISPLAY_SOURCE === 'win32' ? '127.0.0.1:0' : ':1');
const DISPLAY_SIZE = /^[0-9]{2,5}x[0-9]{2,5}$/.test(process.env.DISPLAY_SIZE || '')
  ? process.env.DISPLAY_SIZE
  : '1440x900';
const DISPLAY_FPS = clampInt(process.env.DISPLAY_FPS, 20, 1, 60);
const WIN32_FPS = clampInt(process.env.WIN32_FPS, 15, 1, 30);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const recentLogins = !DEMO && BIND_HOST === '127.0.0.1' ? new RecentLogins(DATA_DIR) : null;
const KNOWN_HOSTS = process.env.KNOWN_HOSTS || path.join(DATA_DIR, 'known_hosts');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const VCXSRV_DIR = findVcxsrvDir();
const PLINK_PATH = findPlinkPath();
const NATIVE_WINDOWS = process.platform === 'win32' && DISPLAY_SOURCE === 'win32' &&
  BIND_HOST === '127.0.0.1' && !DEMO && !!VCXSRV_DIR;
const INPUT_SUPPORTED = DISPLAY_SOURCE === 'win32' || DISPLAY_SOURCE === 'x11';
const XSERVER_PID = Number.parseInt(process.env.WIN32_XSERVER_PID || '', 10);

fs.mkdirSync(DATA_DIR, { recursive: true });
cleanupStaleSessionDirs();

function cleanupStaleSessionDirs() {
  const tmpDir = os.tmpdir();
  let entries = [];
  try {
    entries = fs.readdirSync(tmpDir, { withFileTypes: true });
  } catch {
    return;
  }
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const entry of entries) {
    const match = /^googoossh-([1-9][0-9]{0,9})-[A-Za-z0-9]{6}$/.exec(entry.name);
    if (!entry.isDirectory() || !match) continue;
    try {
      process.kill(Number(match[1]), 0);
      continue;
    } catch (err) {
      if (err.code !== 'ESRCH') continue;
    }
    const fullPath = path.join(tmpDir, entry.name);
    try {
      if (fs.statSync(fullPath).mtimeMs < cutoff) {
        for (const file of ['password.txt', 'id_key', 'signed-in']) {
          fs.rmSync(path.join(fullPath, file), { force: true });
        }
        fs.rmdirSync(fullPath);
      }
    } catch {
      /* ignore */
    }
  }
}

function localHostAllowed(host) {
  if (BIND_HOST !== '127.0.0.1') return true;
  return host === '127.0.0.1:' + PORT || host === 'localhost:' + PORT;
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  if (!localHostAllowed(req.headers.host)) return res.sendStatus(403);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/xterm', express.static(path.dirname(require.resolve('@xterm/xterm/package.json'))));
app.use('/vendor/addon-fit', express.static(path.dirname(require.resolve('@xterm/addon-fit/package.json'))));

app.get('/api/config', (req, res) => {
  res.json({
    demo: DEMO,
    recentLogins: Boolean(recentLogins),
    displaySource: DISPLAY_SOURCE,
    nativeWindows: NATIVE_WINDOWS,
    displaySize: DISPLAY_SIZE,
    displayFps: DISPLAY_FPS,
    win32Fps: WIN32_FPS,
    x11Display: X11_DISPLAY,
    platform: process.platform,
    input: INPUT_SUPPORTED,
    renderer: 'webgpu',
  });
});
app.get('/healthz', (req, res) => res.json({ ok: true }));

app.all('/api/recent-logins', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!recentLogins || req.headers['x-requested-with'] !== 'googoossh' ||
      (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) {
    return res.sendStatus(403);
  }
  next();
}, express.json({ limit: '2kb' }), (req, res) => {
  try {
    if (req.method === 'DELETE') {
      const { clear, host, username } = req.body || {};
      if (clear === true) recentLogins.clear();
      else if (typeof host === 'string' && typeof username === 'string') recentLogins.remove(host, username);
      else return res.sendStatus(400);
      return res.sendStatus(204);
    }
    if (req.method !== 'GET') return res.sendStatus(405);
    res.json(recentLogins.list());
  } catch {
    res.sendStatus(500);
  }
});

app.post('/api/shutdown', (req, res) => {
  if (req.headers['x-requested-with'] !== 'googoossh') {
    res.status(403).json({ ok: false, error: 'forbidden' });
    return;
  }
  res.json({ ok: true });
  setTimeout(() => shutdown({ stopXServer: true }), 150);
});

const server = http.createServer(app);
const activeSessions = new Set();
const displayStream = new DisplayStream({
  source: DISPLAY_SOURCE,
  size: DISPLAY_SIZE,
  fps: DISPLAY_FPS,
  win32Fps: WIN32_FPS,
  x11Display: X11_DISPLAY,
  ffmpegPath: FFMPEG,
  powershellPath: process.env.POWERSHELL_PATH || 'powershell.exe',
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

server.on('upgrade', (req, socket, head) => {
  if (!localHostAllowed(req.headers.host)) return socket.destroy();
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) {
        socket.destroy();
        return;
      }
    } catch {
      socket.destroy();
      return;
    }
  }

  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    socket.destroy();
    return;
  }
  if (pathname !== '/ws/terminal' && pathname !== '/ws/display') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, pathname);
  });
});

wss.on('connection', (ws, req, pathname) => {
  ws.on('error', () => {});
  if (pathname === '/ws/display') {
    displayStream.add(ws);
    return;
  }
  handleTerminal(ws);
});

function handleTerminal(ws) {
  let session = null;

  const disposeSession = () => {
    if (session) {
      activeSessions.delete(session);
      session.dispose();
      session = null;
    }
  };

  ws.on('close', disposeSession);
  ws.on('error', disposeSession);

  ws.on('message', async (raw, isBinary) => {
    if (isBinary) return;

    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (!session) {
      if (msg.type !== 'start') return;
      try {
        const newSession = new SshSession(msg, {
          demo: DEMO,
          display: X11_DISPLAY,
          nativeWindows: NATIVE_WINDOWS && msg.gui === 'native',
          knownHosts: KNOWN_HOSTS,
          plinkPath: PLINK_PATH,
          vcxsrvDir: VCXSRV_DIR || (PLINK_PATH ? path.dirname(PLINK_PATH) : ''),
          onData: (data) => sendJson(ws, { type: 'data', data }),
          onAuthenticated: recentLogins && msg.remember === true ? (host, username) => {
            try {
              recentLogins.remember(host, username);
              sendJson(ws, { type: 'login-saved' });
            } catch {
              sendJson(ws, { type: 'history-error' });
            }
          } : null,
          onExit: (code, signal) => {
            activeSessions.delete(newSession);
            if (session === newSession) session = null;
            sendJson(ws, { type: 'exit', code, signal });
          },
        });
        session = newSession;
        activeSessions.add(newSession);
        await newSession.start();
        if (session !== newSession) return;
        sendJson(ws, { type: 'ready' });
      } catch (err) {
        if (session) {
          activeSessions.delete(session);
          session.dispose();
          session = null;
        }
        sendJson(ws, { type: 'error', message: err.message });
      }
      return;
    }

    if (msg.type === 'data' && typeof msg.data === 'string' && msg.data.length <= 64 * 1024) {
      session.write(msg.data);
    } else if (msg.type === 'resize') {
      session.resize(msg.cols, msg.rows);
    }
  });
}

function sendJson(ws, obj) {
  if (ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(obj));
  } catch {
    /* socket is gone */
  }
}

function fileExists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findVcxsrvDir() {
  const candidates = [
    process.env.VCXSRV_DIR,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'VcXsrv') : '',
    'C:\\Program Files\\VcXsrv',
    'C:\\Program Files (x86)\\VcXsrv',
  ].filter(Boolean);
  return candidates.find((dir) => fileExists(path.join(dir, 'vcxsrv.exe'))) || '';
}

function findPlinkPath() {
  const candidates = [
    process.env.PLINK_PATH,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'googoossh', 'plink.exe') : '',
  ].filter(Boolean);
  return candidates.find(fileExists) || '';
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

let shuttingDown = false;
function shutdown(options = {}) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const active of activeSessions) {
    try {
      active.dispose();
    } catch {
      /* ignore */
    }
  }
  activeSessions.clear();
  displayStream.stop();
  if (
    options.stopXServer &&
    process.platform === 'win32' &&
    Number.isInteger(XSERVER_PID) &&
    XSERVER_PID > 0
  ) {
    try {
      process.kill(XSERVER_PID);
    } catch {
      /* already gone */
    }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown({ stopXServer: true }));
process.on('SIGTERM', () => shutdown({ stopXServer: true }));

server.listen(PORT, BIND_HOST, () => {
  const mode = DEMO ? 'demo' : 'ssh';
  console.log(`[ssh-x11] ${mode} mode on http://localhost:${PORT}`);
  console.log(`[ssh-x11] display source=${DISPLAY_SOURCE} size=${DISPLAY_SIZE} fps=${DISPLAY_FPS}`);
  if (DISPLAY_SOURCE === 'win32') {
    console.log(`[ssh-x11] VcXsrv=${VCXSRV_DIR || 'not found'} plink=${PLINK_PATH || 'not found'}`);
  }
});
