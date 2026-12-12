'use strict';

const x11 = require('x11');

const SPECIAL_KEYS = {
  Enter: 0xff0d,
  Tab: 0xff09,
  Backspace: 0xff08,
  Escape: 0xff1b,
  Delete: 0xffff,
  Insert: 0xff63,
  Home: 0xff50,
  End: 0xff57,
  PageUp: 0xff55,
  PageDown: 0xff56,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  CapsLock: 0xffe5,
  NumLock: 0xff7f,
  ScrollLock: 0xff14,
  PrintScreen: 0xff61,
  Pause: 0xff13,
  ContextMenu: 0xff67,
  F1: 0xffbe,
  F2: 0xffbf,
  F3: 0xffc0,
  F4: 0xffc1,
  F5: 0xffc2,
  F6: 0xffc3,
  F7: 0xffc4,
  F8: 0xffc5,
  F9: 0xffc6,
  F10: 0xffc7,
  F11: 0xffc8,
  F12: 0xffc9,
};

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'OS']);

class X11Input {
  constructor({ display = '127.0.0.1:0', debug = false } = {}) {
    this.displayName = display;
    this.debug = debug;
    this.client = null;
    this.xtest = null;
    this.keyMap = new Map();
    this.modKeycodes = {};
    this.root = null;
    this.ready = false;
    this.focusing = false;
    this.clipboard = null;
    this.queue = [];
    this.retryTimer = null;
    this.closed = false;
    this.downKeys = new Map();
    this.mouseButtons = new Map();
    this.modCounts = { shift: 0, ctrl: 0, alt: 0, meta: 0 };
    this.connect();
  }

  connect() {
    if (this.client || this.closed) return;
    this.retryTimer = null;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (this.debug) console.warn('[input] X11 connection failed:', err.message);
      this.client = null;
      this.xtest = null;
      this.ready = false;
      this.scheduleReconnect();
    };

    let xclient;
    try {
      xclient = x11.createClient({ display: this.displayName }, (err, display) => {
        if (err) return fail(err);
        this.client = display.client;
        this.setup(display, (setupErr) => {
          if (setupErr) return fail(setupErr);
          if (settled) return;
          settled = true;
          this.ready = true;
          if (this.debug) console.log('[input] XTEST ready on', this.displayName);
          this.flush();
        });
      });
    } catch (err) {
      fail(err);
      return;
    }

    if (xclient && typeof xclient.on === 'function') {
      xclient.on('error', (err) => {
        if (this.debug) console.warn('[input] X11 error:', err.message);
        this.markDisconnected();
      });
      xclient.on('end', () => this.markDisconnected());
      xclient.on('close', () => this.markDisconnected());
    }
  }

  scheduleReconnect() {
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, 2000);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  markDisconnected() {
    if (!this.client) return;
    this.client = null;
    this.xtest = null;
    this.ready = false;
    this.root = null;
    this.focusing = false;
    this.clipboard = null;
    this.queue = [];
    this.downKeys.clear();
    this.mouseButtons.clear();
    this.modCounts = { shift: 0, ctrl: 0, alt: 0, meta: 0 };
    this.scheduleReconnect();
  }

  setup(display, callback) {
    const X = display.client;
    this.root = display.screen[0].root;
    const min = display.min_keycode;
    const count = display.max_keycode - display.min_keycode + 1;

    X.GetModifierMapping((modErr, rows) => {
      if (modErr) return callback(modErr);

      const first = (row) => (row || []).find((code) => code > 0) || 0;
      this.modKeycodes = {
        shift: first(rows[0]),
        ctrl: first(rows[2]),
        alt: first(rows[3]),
        meta: first(rows[6]),
      };

      X.GetKeyboardMapping(min, count, (mapErr, keysyms) => {
        if (mapErr) return callback(mapErr);

        this.keyMap.clear();
        keysyms.forEach((row, index) => {
          const keycode = min + index;
          row.forEach((keysym, level) => {
            if (keysym && !this.keyMap.has(keysym)) {
              this.keyMap.set(keysym, { keycode, level });
            }
          });
        });

        X.require('xtest', (xtestErr, xtest) => {
          if (xtestErr) return callback(xtestErr);
          this.xtest = xtest;
          callback(null);
          this.prepareClipboard(X, this.root);
        });
      });
    });
  }

  send(message) {
    if (!message) return;
    if (!this.ready || this.focusing) {
      if (this.queue.length < 200) this.queue.push(message);
      return;
    }
    this.dispatch(message);
  }

  flush() {
    while (this.ready && !this.focusing && this.queue.length) {
      this.dispatch(this.queue.shift());
    }
  }

  dispatch(message) {
    if (!this.xtest) return;
    const kind = message.kind;

    if (kind === 'mouse') {
      this.handleMouse(message);
    } else if (kind === 'key') {
      this.handleKey(message);
    } else if (kind === 'text') {
      this.pasteText(message.text);
    } else if (kind === 'releaseAll') {
      this.releaseAll();
    }
  }

  handleMouse(message) {
    const x = clampCoord(message.x);
    const y = clampCoord(message.y);
    if (x === null || y === null) return;

    if (message.action === 'move') {
      this.fakeMotion(x, y);
      return;
    }

    if (message.action === 'wheel') {
      this.fakeMotion(x, y);
      const button = Number(message.delta) > 0 ? 5 : 4;
      const notches = Math.max(1, Math.min(10, Math.round(Math.abs(Number(message.delta) || 120) / 120)));
      for (let i = 0; i < notches; i++) {
        this.fakeButton(button, true);
        this.fakeButton(button, false);
      }
      return;
    }

    if (message.action === 'down' || message.action === 'up') {
      const button = Number(message.button);
      if (![1, 2, 3].includes(button)) return;

      if (message.action === 'down') {
        this.fakeMotion(x, y);
        this.focusAtPointer(() => {
          const pressed = this.mouseMods(message).filter((mod) => this.pressModifier(mod));
          this.fakeButton(button, true);
          this.mouseButtons.set(button, pressed);
        });
      } else {
        this.fakeButton(button, false);
        const pressed = this.mouseButtons.get(button) || [];
        this.mouseButtons.delete(button);
        for (const mod of pressed.slice().reverse()) this.releaseModifier(mod);
      }
    }
  }

  focusAtPointer(then) {
    const client = this.client;
    this.focusing = true;
    client.QueryPointer(this.root, (err, pointer) => {
      if (client !== this.client) return;
      if (!err && pointer?.child) client.SetInputFocus(pointer.child, 2);
      then();
      this.focusing = false;
      this.flush();
    });
  }

  async prepareClipboard(client, root) {
    const atom = (name) => new Promise((resolve, reject) => {
      client.InternAtom(false, name, (err, value) => err ? reject(err) : resolve(value));
    });
    try {
      const [selection, utf8, targets] = await Promise.all([
        atom('CLIPBOARD'),
        atom('UTF8_STRING'),
        atom('TARGETS'),
      ]);
      if (client !== this.client) return;
      const owner = client.AllocID();
      client.CreateWindow(owner, root, 0, 0, 1, 1, 0, 0, 0, 0, {});
      this.clipboard = { owner, selection, utf8, targets, text: null };
      client.on('event', (event) => {
        if (client !== this.client || event.owner !== owner || event.selection !== selection) return;
        if (event.name === 'SelectionClear') this.clipboard.text = null;
        if (event.name === 'SelectionRequest') this.replyToSelection(client, event);
      });
    } catch (err) {
      if (this.debug) console.warn('[input] Clipboard setup failed:', err.message);
    }
  }

  pasteText(text) {
    const clipboard = this.clipboard;
    if (!clipboard || typeof text !== 'string' || !text || Buffer.byteLength(text) > 16384) return;
    const key = this.keyMap.get(0x76);
    if (!key || !this.modKeycodes.ctrl) return;
    clipboard.text = text;
    this.client.SetSelectionOwner(clipboard.owner, clipboard.selection, 0);
    this.pressModifier('ctrl');
    this.fakeKey(key.keycode, true);
    this.fakeKey(key.keycode, false);
    this.releaseModifier('ctrl');
  }

  replyToSelection(client, event) {
    const { targets, utf8, text } = this.clipboard;
    const { ATOM, STRING } = client.atoms;
    const { requestor, selection, target, time } = event;
    let property = event.property || target;
    if (target === targets) {
      const data = Buffer.alloc(12);
      [targets, utf8, STRING].forEach((value, index) => data.writeUInt32LE(value, index * 4));
      client.ChangeProperty(0, requestor, property, ATOM, 32, data);
    } else if (text !== null && (target === utf8 || target === STRING)) {
      const data = target === utf8 ? Buffer.from(text) : Buffer.from(text.replace(/[^\u0000-\u00ff]/gu, '?'), 'latin1');
      client.ChangeProperty(0, requestor, property, target, 8, data);
    } else {
      property = 0;
    }
    client.SendEvent(requestor, 0, 0, { name: 'SelectionNotify', time, requestor, selection, target, property });
  }

  mouseMods(message) {
    const mods = [];
    if (message.shift) mods.push('shift');
    if (message.ctrl) mods.push('ctrl');
    if (message.alt) mods.push('alt');
    if (message.meta) mods.push('meta');
    return mods;
  }

  handleKey(message) {
    const key = message.key;
    if (MODIFIER_KEYS.has(key)) return;

    const id = message.code || key || String(message.char || '');
    if (message.action === 'down') {
      if (this.downKeys.has(id)) return;
      const resolved = this.resolveKey(message);
      if (!resolved) return;

      if (resolved.special === 'CapsLock' || resolved.special === 'NumLock' || resolved.special === 'ScrollLock') {
        this.fakeKey(resolved.keycode, true);
        this.fakeKey(resolved.keycode, false);
        return;
      }

      const mods = [];
      if (message.ctrl) mods.push('ctrl');
      if (message.alt) mods.push('alt');
      if (message.meta) mods.push('meta');
      if (message.shift || resolved.level === 1) mods.push('shift');

      const pressed = [];
      for (const mod of mods) {
        if (this.pressModifier(mod)) pressed.push(mod);
      }
      this.fakeKey(resolved.keycode, true);
      this.downKeys.set(id, { keycode: resolved.keycode, mods: pressed });
    } else if (message.action === 'up') {
      const state = this.downKeys.get(id);
      if (!state) return;
      this.fakeKey(state.keycode, false);
      this.downKeys.delete(id);
      for (const mod of state.mods.slice().reverse()) this.releaseModifier(mod);
    } else if (message.action === 'releaseAll') {
      this.releaseAll();
    }
  }

  resolveKey(message) {
    let keysym = 0;
    const key = message.key;

    if (message.char > 0) {
      keysym = Number(message.char);
    } else if (key && SPECIAL_KEYS[key]) {
      keysym = SPECIAL_KEYS[key];
    } else if (key && key.length === 1) {
      keysym = key.codePointAt(0);
    }

    if (!keysym) return null;

    let entry = this.keyMap.get(keysym);
    if (!entry && keysym > 0xff) {
      entry = this.keyMap.get(0x01000000 + keysym);
    }
    if (!entry) return null;

    return { keycode: entry.keycode, level: entry.level, special: key };
  }

  pressModifier(name) {
    const keycode = this.modKeycodes[name];
    if (!keycode) return false;
    const wasDown = this.modCounts[name] > 0;
    this.modCounts[name] += 1;
    if (!wasDown) this.fakeKey(keycode, true);
    return true;
  }

  releaseModifier(name) {
    const keycode = this.modKeycodes[name];
    if (!keycode) return;
    if (this.modCounts[name] <= 0) return;
    this.modCounts[name] -= 1;
    if (this.modCounts[name] === 0) this.fakeKey(keycode, false);
  }

  releaseAll() {
    for (const state of this.downKeys.values()) {
      this.fakeKey(state.keycode, false);
      for (const mod of state.mods.slice().reverse()) this.releaseModifier(mod);
    }
    this.downKeys.clear();
    for (const [button, mods] of this.mouseButtons) {
      this.fakeButton(button, false);
      for (const mod of mods.slice().reverse()) this.releaseModifier(mod);
    }
    this.mouseButtons.clear();
    for (const name of ['shift', 'ctrl', 'alt', 'meta']) {
      while (this.modCounts[name] > 0) this.releaseModifier(name);
    }
  }

  fakeKey(keycode, down) {
    if (!this.xtest || !keycode) return;
    const type = down ? this.xtest.KeyPress : this.xtest.KeyRelease;
    this.xtest.FakeInput(type, keycode, 0, 0, 0, 0);
  }

  fakeButton(button, down) {
    if (!this.xtest) return;
    const type = down ? this.xtest.ButtonPress : this.xtest.ButtonRelease;
    this.xtest.FakeInput(type, button, 0, 0, 0, 0);
  }

  fakeMotion(x, y) {
    if (!this.xtest) return;
    this.xtest.FakeInput(this.xtest.MotionNotify, 0, 0, 0, x, y);
  }

  close() {
    this.closed = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.releaseAll();
    if (this.client && typeof this.client.end === 'function') {
      try {
        this.client.end();
      } catch {
        /* ignore */
      }
    }
    this.client = null;
    this.xtest = null;
    this.ready = false;
  }
}

function clampCoord(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(65535, n));
}

module.exports = { X11Input };
