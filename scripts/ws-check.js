'use strict';

/* Protocol-level check: expects the demo server on localhost:3000. */

const WebSocket = require('ws');

const wsUrl = process.env.BASE_WS || 'ws://127.0.0.1:3000';
let displayInit = false;
let displayMime = '';
let mediaFrames = 0;
let termOutput = '';
let termReady = false;
let termDone = false;

const display = new WebSocket(`${wsUrl}/ws/display`);
display.on('message', (data, isBinary) => {
  if (isBinary) {
    mediaFrames += 1;
    return;
  }
  const msg = JSON.parse(data.toString());
  if (msg.type === 'init') {
    displayInit = true;
    displayMime = msg.mime;
  } else if (msg.type === 'error') {
    console.error('[display error]', msg.message, msg.detail || '');
  }
});
display.on('error', (err) => console.error('[display socket]', err.message));

const term = new WebSocket(`${wsUrl}/ws/terminal`);
term.on('open', () => {
  term.send(JSON.stringify({
    type: 'start',
    host: 'demo-local',
    port: 22,
    username: 'demo',
    password: '',
    privateKey: '',
    trustedX11: false,
    cols: 100,
    rows: 30,
  }));
});
term.on('message', (data) => {
  const msg = JSON.parse(data.toString());
  if (msg.type === 'data') {
    termOutput += msg.data;
    if (termOutput.length > 600 && !termDone) {
      termDone = true;
      term.close();
    }
  } else if (msg.type === 'ready') {
    termReady = true;
  } else if (msg.type === 'error') {
    console.error('[terminal error]', msg.message);
  }
});
term.on('error', (err) => console.error('[terminal socket]', err.message));

setTimeout(() => {
  console.log(JSON.stringify({
    displayInit,
    displayMime,
    mediaFrames,
    termReady,
    terminalOutputBytes: termOutput.length,
    terminalSample: termOutput.slice(0, 220).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, ''),
  }, null, 2));

  try { display.close(); } catch { /* ignore */ }
  try { term.close(); } catch { /* ignore */ }

  const ok = displayInit && mediaFrames > 0 && termReady && termOutput.length > 0;
  process.exit(ok ? 0 : 1);
}, 7000);
