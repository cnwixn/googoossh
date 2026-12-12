'use strict';

const SHADER = /* wgsl */ `
struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VSOut {
  var positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0)
  );
  var uvs = array<vec2f, 3>(
    vec2f(0.0, 1.0),
    vec2f(2.0, 1.0),
    vec2f(0.0, -1.0)
  );
  var out: VSOut;
  out.pos = vec4f(positions[vi], 0.0, 1.0);
  out.uv = uvs[vi];
  return out;
}

@group(0) @binding(0) var frameTex: texture_2d<f32>;
@group(0) @binding(1) var frameSampler: sampler;

@fragment
fn fs(in: VSOut) -> @location(0) vec4f {
  return textureSample(frameTex, frameSampler, in.uv);
}
`;

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'OS']);

class DisplayViewer {
  constructor({ canvas, video, statusEl, badgeEl, url, inputEl, releaseEl }) {
    this.canvas = canvas;
    this.video = video;
    this.statusEl = statusEl;
    this.badgeEl = badgeEl;
    this.url = url;
    this.inputEl = inputEl || canvas;
    this.releaseEl = releaseEl || null;

    this.ws = null;
    this.stopped = true;
    this.reconnectTimer = null;
    this.sessionToken = 0;
    this.mediaSource = null;
    this.sourceBuffer = null;
    this.objectUrl = null;
    this.queue = [];
    this.streaming = false;

    this.inputEnabled = false;
    this.pressedKeyInfo = new Map();
    this.pointerButton = null;
    this.pointerId = null;
    this.lastPointer = null;
    this.pendingMove = null;
    this.moveFrame = 0;
    this.keyboardActive = false;

    this.device = null;
    this.context = null;
    this.pipeline = null;
    this.sampler = null;
    this.texture = null;
    this.bindGroup = null;
    this.videoW = 0;
    this.videoH = 0;
    this.lastFrameTime = -1;
    this.copyErrors = 0;
    this.gpuDisabled = false;
    this.raf = 0;

    this.video.muted = true;
    this.video.playsInline = true;
    this.video.addEventListener('playing', () => {
      if (this.gpuDisabled) this.markStreaming();
    });
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.initGpu();
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.releaseInput();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.teardownMse();
    this.device?.destroy();
  }

  reconnect() {
    this.releaseInput();
    this.teardownMse();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.connect();
  }

  connect() {
    if (this.stopped) return;
    this.setStatus('connecting…', 'pending');
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws === ws) this.setStatus('waiting for stream…', 'pending');
    };
    ws.onmessage = (event) => this.onMessage(event, ws);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.stopped) return;
      this.teardownMse();
      this.setStatus('disconnected', 'err');
      this.scheduleReconnect();
    };
    ws.onerror = () => {};
  }

  scheduleReconnect() {
    if (this.reconnectTimer || this.stopped) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) this.connect();
    }, 2000);
  }

  onMessage(event, ws) {
    if (this.ws !== ws) return;
    if (typeof event.data === 'string') {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'init') this.onInit(msg);
      else if (msg.type === 'error') this.onServerError(msg);
      return;
    }
    if (event.data instanceof ArrayBuffer) {
      this.onMedia(new Uint8Array(event.data));
    }
  }

  onInit(msg) {
    if (this.stopped || typeof msg.data !== 'string' || typeof msg.mime !== 'string') return;

    this.teardownMse();
    this.setStatus('buffering…', 'pending');

    let initBytes;
    try {
      initBytes = Uint8Array.from(atob(msg.data), (c) => c.charCodeAt(0));
    } catch {
      this.fail('invalid init segment from server');
      return;
    }

    if (typeof MediaSource === 'undefined') {
      this.fail('MediaSource is not available in this browser');
      return;
    }

    const token = ++this.sessionToken;
    let mediaSource;
    try {
      mediaSource = new MediaSource();
    } catch (err) {
      this.fail(`could not create MediaSource: ${err.message}`);
      return;
    }

    this.mediaSource = mediaSource;
    this.queue = [initBytes];
    this.objectUrl = URL.createObjectURL(mediaSource);
    this.video.src = this.objectUrl;

    const onSourceOpen = () => {
      if (token !== this.sessionToken) return;
      mediaSource.removeEventListener('sourceopen', onSourceOpen);
      try {
        const sb = this.createSourceBuffer(mediaSource, msg.mime);
        if (!sb) throw new Error(`MSE does not support ${msg.mime}`);
        this.sourceBuffer = sb;
        sb.addEventListener('updateend', () => {
          if (token === this.sessionToken) this.pump(token);
        });
        this.video.play().catch(() => {});
        this.pump(token);
      } catch (err) {
        this.fail(`MSE setup failed: ${err.message}`);
      }
    };

    mediaSource.addEventListener('sourceopen', onSourceOpen);
  }

  createSourceBuffer(mediaSource, mime) {
    const candidates = [
      mime,
      'video/mp4; codecs="avc1.42E01E"',
      'video/mp4; codecs="avc1.4D401F"',
      'video/mp4; codecs="avc1.640028"',
    ];
    for (const candidate of [...new Set(candidates)]) {
      try {
        const sb = mediaSource.addSourceBuffer(candidate);
        sb.mode = 'sequence';
        return sb;
      } catch {
        /* try the next one */
      }
    }
    return null;
  }

  onMedia(bytes) {
    if (this.stopped || !this.mediaSource) return;
    this.queue.push(bytes);
    this.pump(this.sessionToken);
  }

  pump(token) {
    if (token !== this.sessionToken) return;
    const sb = this.sourceBuffer;
    if (!sb || sb.updating) return;
    if (!this.mediaSource || this.mediaSource.readyState !== 'open') return;

    if (this.queue.length > 0) {
      const chunk = this.queue.shift();
      try {
        sb.appendBuffer(chunk);
      } catch (err) {
        if (err && err.name === 'QuotaExceededError') {
          this.queue.unshift(chunk);
          this.trim(token, true);
        } else {
          this.fail(`MSE append failed: ${err.message}`);
        }
      }
      return;
    }

    this.trim(token, false);
  }

  trim(token, force) {
    if (token !== this.sessionToken) return;
    const sb = this.sourceBuffer;
    if (!sb || sb.updating) return;
    if (!this.mediaSource || this.mediaSource.readyState !== 'open') return;

    let ranges;
    try {
      ranges = sb.buffered;
    } catch {
      return;
    }
    if (!ranges || ranges.length === 0) return;

    const start = ranges.start(0);
    const end = ranges.end(ranges.length - 1);
    if (end <= start) return;

    if (this.video.readyState >= 1 && (force || this.video.currentTime < end - 1.25 || this.video.currentTime > end)) {
      try {
        this.video.currentTime = Math.max(start, end - 0.35);
      } catch {
        /* ignore */
      }
    }

    if (end - start > 6) {
      try {
        sb.remove(start, end - 3);
      } catch {
        /* ignore */
      }
    }
  }

  teardownMse() {
    this.sessionToken += 1;
    this.streaming = false;
    this.lastFrameTime = -1;
    this.copyErrors = 0;
    this.canvas.hidden = true;
    if (!this.gpuDisabled && this.badgeEl) this.badgeEl.hidden = true;
    this.sourceBuffer = null;
    const mediaSource = this.mediaSource;
    this.mediaSource = null;
    if (mediaSource) {
      try {
        if (mediaSource.readyState === 'open') mediaSource.endOfStream();
      } catch {
        /* ignore */
      }
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    try {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    } catch {
      /* ignore */
    }
    this.queue = [];
  }

  enableInput() {
    if (this.inputEnabled) return;
    this.inputEnabled = true;

    this.inputEl.classList.add('input-enabled');
    const keyboard = document.createElement('textarea');
    keyboard.className = 'x11-keyboard';
    keyboard.setAttribute('aria-label', 'X11 keyboard input');
    keyboard.autocapitalize = 'off';
    keyboard.spellcheck = false;
    this.inputEl.append(keyboard);
    this.keyboardInput = keyboard;

    this.inputEl.addEventListener('pointerdown', (event) => this.handlePointerDown(event));
    this.inputEl.addEventListener('pointermove', (event) => this.handlePointerMove(event));
    this.inputEl.addEventListener('pointerup', (event) => this.handlePointerUp(event));
    this.inputEl.addEventListener('pointercancel', (event) => this.handlePointerUp(event));
    this.inputEl.addEventListener('lostpointercapture', (event) => this.handlePointerUp(event));
    this.inputEl.addEventListener('wheel', (event) => this.handleWheel(event), { passive: false });
    this.inputEl.addEventListener('contextmenu', (event) => event.preventDefault());
    keyboard.addEventListener('keydown', (event) => this.handleKeyDown(event));
    keyboard.addEventListener('keyup', (event) => this.handleKeyUp(event));
    keyboard.addEventListener('compositionend', (event) => this.sendText(event.data));
    keyboard.addEventListener('paste', (event) => {
      event.preventDefault();
      this.sendText(event.clipboardData?.getData('text/plain'));
    });
    keyboard.addEventListener('focus', () => this.setKeyboardActive(true));
    const releaseKeys = () => {
      this.releaseAllKeys();
      this.setKeyboardActive(false);
    };
    keyboard.addEventListener('blur', releaseKeys);
    window.addEventListener('blur', releaseKeys);

    if (this.releaseEl) {
      this.releaseEl.addEventListener('pointerdown', (event) => event.stopPropagation());
      this.releaseEl.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.releaseInput();
      });
    }
  }

  sendInput(payload) {
    if (!this.ws || this.ws.readyState !== 1) return;
    try {
      this.ws.send(JSON.stringify({ type: 'input', ...payload }));
    } catch {
      /* socket is gone */
    }
  }

  sendText(text) {
    this.keyboardInput.value = '';
    if (this.streaming && text) this.sendInput({ kind: 'text', text });
  }

  mapPointer(event) {
    if (!this.streaming) return null;
    const width = this.video.videoWidth;
    const height = this.video.videoHeight;
    if (!width || !height) return null;

    const rect = this.inputEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    const scale = Math.min(rect.width / width, rect.height / height);
    if (!scale) return null;
    const displayWidth = width * scale;
    const displayHeight = height * scale;
    const offsetX = rect.left + (rect.width - displayWidth) / 2;
    const offsetY = rect.top + (rect.height - displayHeight) / 2;

    const x = event.clientX;
    const y = event.clientY;
    if (x < offsetX || x > offsetX + displayWidth || y < offsetY || y > offsetY + displayHeight) {
      return null;
    }

    return {
      x: Math.max(0, Math.min(width - 1, Math.floor((x - offsetX) / scale))),
      y: Math.max(0, Math.min(height - 1, Math.floor((y - offsetY) / scale))),
    };
  }

  handlePointerDown(event) {
    if (event.button < 0 || event.button > 2) return;
    const point = this.mapPointer(event);
    if (!point) return;

    event.preventDefault();
    const rect = this.inputEl.getBoundingClientRect();
    this.keyboardInput.style.left = `${event.clientX - rect.left}px`;
    this.keyboardInput.style.top = `${event.clientY - rect.top}px`;
    this.keyboardInput.focus({ preventScroll: true });

    const button = event.button === 1 ? 2 : event.button === 2 ? 3 : 1;
    this.pointerButton = button;
    this.pointerId = event.pointerId;
    this.lastPointer = point;
    try {
      this.inputEl.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    this.sendInput({
      kind: 'mouse',
      action: 'down',
      button,
      x: point.x,
      y: point.y,
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      meta: event.metaKey,
    });
    this.setKeyboardActive(true);
  }

  handlePointerMove(event) {
    const point = this.mapPointer(event);
    if (!point) return;
    this.lastPointer = point;
    this.pendingMove = point;
    if (this.moveFrame) return;
    this.moveFrame = requestAnimationFrame(() => {
      this.moveFrame = 0;
      const pending = this.pendingMove;
      this.pendingMove = null;
      if (!pending) return;
      this.sendInput({ kind: 'mouse', action: 'move', x: pending.x, y: pending.y });
    });
  }

  handlePointerUp(event) {
    if (this.pointerButton === null) return;
    const point = this.mapPointer(event) || this.lastPointer;
    if (point) {
      this.sendInput({ kind: 'mouse', action: 'up', button: this.pointerButton, x: point.x, y: point.y });
    }
    this.pointerButton = null;
    this.pointerId = null;
    try {
      if (event.pointerId !== undefined) this.inputEl.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  }

  handleWheel(event) {
    const point = this.mapPointer(event);
    if (!point) return;
    const delta = event.deltaY || event.deltaX;
    if (!delta) return;
    event.preventDefault();
    this.sendInput({
      kind: 'mouse',
      action: 'wheel',
      delta: delta > 0 ? 120 : -120,
      x: point.x,
      y: point.y,
    });
  }

  handleKeyDown(event) {
    if (!this.streaming || document.activeElement !== this.keyboardInput) return;
    if (event.isComposing || event.key === 'Process' || event.key === 'Dead') return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'v') return;

    const key = event.key;
    if (MODIFIER_KEYS.has(key)) {
      event.preventDefault();
      return;
    }

    const code = event.code || key;
    if (!key || this.pressedKeyInfo.has(code)) return;

    event.preventDefault();

    const info = {
      key,
      code,
      char: key.length === 1 ? key.codePointAt(0) : 0,
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      meta: event.metaKey,
    };
    this.pressedKeyInfo.set(code, info);
    this.sendInput({ kind: 'key', action: 'down', ...info });
    this.setKeyboardActive(true);
  }

  handleKeyUp(event) {
    const code = event.code || event.key;
    const info = this.pressedKeyInfo.get(code);
    if (!info) {
      if (MODIFIER_KEYS.has(event.key)) event.preventDefault();
      return;
    }

    event.preventDefault();
    this.pressedKeyInfo.delete(code);
    this.sendInput({ kind: 'key', action: 'up', ...info });
  }

  releaseAllKeys() {
    this.pressedKeyInfo.clear();
    this.sendInput({ kind: 'releaseAll' });
    this.pointerButton = null;
    this.pointerId = null;
  }

  releaseInput() {
    this.releaseAllKeys();
    this.keyboardInput?.blur();
    this.setKeyboardActive(false);
  }

  setKeyboardActive(active) {
    if (this.keyboardActive === active) return;
    this.keyboardActive = active;
    if (this.releaseEl) this.releaseEl.hidden = !active;
    this.inputEl.classList.toggle('keyboard-active', active);
  }

  async initGpu() {
    try {
      if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('no suitable GPU adapter');
      const device = await adapter.requestDevice();
      if (this.stopped) {
        device.destroy();
        return;
      }

      this.device = device;
      device.lost.then((info) => {
        if (!this.stopped) this.useVideoFallback(`GPU device lost: ${info.message}`);
      });
      device.addEventListener('uncapturederror', (event) => {
        if (!this.stopped) this.useVideoFallback(event.error.message);
      });

      const context = this.canvas.getContext('webgpu');
      if (!context) throw new Error('could not create a WebGPU canvas context');
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: 'opaque' });
      this.context = context;

      const shader = device.createShaderModule({ code: SHADER });
      this.pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: shader, entryPoint: 'vs' },
        fragment: { module: shader, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
      if (this.stopped || this.gpuDisabled) return;
      this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

      this.startGpuLoop();
    } catch (err) {
      if (!this.stopped) this.useVideoFallback(err.message);
    }
  }

  startGpuLoop() {
    const loop = () => {
      this.raf = 0;
      if (this.stopped || this.gpuDisabled) return;
      try {
        this.renderGpuFrame();
        this.raf = requestAnimationFrame(loop);
      } catch (err) {
        this.useVideoFallback(err.message);
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  renderGpuFrame() {
    const video = this.video;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

    const t = video.currentTime;
    if (t === this.lastFrameTime) return;
    this.lastFrameTime = t;

    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!this.texture || w !== this.videoW || h !== this.videoH) this.createTexture(w, h);

    try {
      this.device.queue.copyExternalImageToTexture(
        { source: video, flipY: false },
        { texture: this.texture },
        [w, h],
      );
    } catch {
      this.copyErrors += 1;
      if (this.copyErrors > 60) this.useVideoFallback('copying video frames to the GPU failed');
      return;
    }
    this.copyErrors = 0;

    const view = this.context.getCurrentTexture().createView();
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view,
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);

    if (!this.streaming) {
      this.canvas.hidden = false;
      this.setBadge('WebGPU', 'ok');
    }
    this.markStreaming();
  }

  createTexture(width, height) {
    if (this.texture) this.texture.destroy();
    this.texture = this.device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.texture.createView() },
        { binding: 1, resource: this.sampler },
      ],
    });
    this.canvas.width = width;
    this.canvas.height = height;
    this.videoW = width;
    this.videoH = height;
  }

  useVideoFallback(reason) {
    if (this.gpuDisabled) return;
    this.gpuDisabled = true;
    this.video.classList.add('is-visible');
    this.canvas.hidden = true;
    this.setBadge('Video fallback', 'warn');
    if (!this.video.paused && this.video.readyState >= 2) this.markStreaming();
    console.warn(`[display] WebGPU fallback: ${reason}`);
  }

  markStreaming() {
    if (this.streaming) return;
    this.streaming = true;
    this.setStatus('streaming', 'ok');
  }

  onServerError(msg) {
    this.releaseInput();
    this.teardownMse();
    this.setStatus(msg.message || 'display error', 'err');
    if (msg.detail && this.statusEl) this.statusEl.title = msg.detail;
    console.warn('[display] server:', msg.message, msg.detail || '');
  }

  fail(message) {
    console.error(`[display] ${message}`);
    this.teardownMse();
    this.setStatus('stream error', 'err');
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.scheduleReconnect();
  }

  setStatus(text, kind) {
    if (!this.statusEl) return;
    const label = text[0].toUpperCase() + text.slice(1);
    this.statusEl.textContent = label;
    this.statusEl.title = label;
    this.statusEl.className = `status ${kind || 'idle'}`;
  }

  setBadge(text, kind) {
    if (!this.badgeEl) return;
    this.badgeEl.hidden = false;
    this.badgeEl.textContent = text;
    this.badgeEl.className = `badge ${kind || ''}`.trim();
  }
}

window.DisplayViewer = DisplayViewer;
