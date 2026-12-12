'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { execFile, spawn } = require('node:child_process');

const SCRIPT = process.env.WIN32_CAPTURE_SCRIPT || path.join(__dirname, '..', 'win', 'capture.ps1');
const EXE = process.env.WIN32_CAPTURE_EXE || path.join(__dirname, '..', 'win', 'capture.exe');
const POWERSHELL = process.env.POWERSHELL_PATH || 'powershell.exe';

function hasExe() {
  try {
    return fs.statSync(EXE).isFile();
  } catch {
    return false;
  }
}

function discoveryCommand() {
  if (hasExe()) {
    return { file: EXE, args: ['--discover'] };
  }
  return {
    file: POWERSHELL,
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', SCRIPT,
      '-Discover',
    ],
  };
}

function discoverWindow(timeoutMs = 8000) {
  const { file, args } = discoveryCommand();
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message).trim();
          reject(new Error(detail || 'VcXsrv not running'));
          return;
        }
        try {
          const info = JSON.parse(String(stdout).trim());
          if (
            !info ||
            !Number.isInteger(info.hwnd) ||
            !Number.isInteger(info.width) ||
            !Number.isInteger(info.height) ||
            info.width <= 0 ||
            info.height <= 0
          ) {
            throw new Error('invalid window geometry');
          }
          resolve(info);
        } catch (parseErr) {
          reject(new Error(`could not parse VcXsrv window info: ${parseErr.message}`));
        }
      },
    );
  });
}

function startCapture(info, opts) {
  const fps = Math.max(1, Math.min(30, Number(opts.win32Fps) || 15));
  let file;
  let args;

  if (hasExe()) {
    file = EXE;
    args = [
      '--hwnd', String(info.hwnd),
      '--width', String(info.width),
      '--height', String(info.height),
      '--fps', String(fps),
    ];
  } else {
    file = POWERSHELL;
    args = [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', SCRIPT,
      '-Hwnd', String(info.hwnd),
      '-Width', String(info.width),
      '-Height', String(info.height),
      '-Fps', String(fps),
    ];
  }

  return spawn(file, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

module.exports = { discoverWindow, startCapture };
