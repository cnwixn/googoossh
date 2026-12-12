'use strict';

(() => {
  const byId = (id) => document.getElementById(id);

  function wsUrl(pathname) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}${pathname}`;
  }

  const viewer = new DisplayViewer({
    canvas: byId('display-canvas'),
    video: byId('display-video'),
    statusEl: byId('display-status'),
    badgeEl: byId('render-badge'),
    inputEl: byId('display-body'),
    releaseEl: byId('release-input'),
    url: wsUrl('/ws/display'),
  });

  viewer.start();

  const hint = byId('display-hint');
  fetch('/api/config')
    .then((res) => res.json())
    .then((config) => {
      if (config.input) {
        viewer.enableInput();
        hint.textContent = 'Click an X11 window to interact and type.';
      } else {
        hint.textContent = 'Read-only display';
      }
      hint.hidden = false;
    })
    .catch(() => {});

  byId('reconnect-display').addEventListener('click', () => viewer.reconnect());
  const canReturnToConsole = () => window.opener && !window.opener.closed;
  byId('dw-close').hidden = !canReturnToConsole();
  byId('dw-close').addEventListener('click', () => window.close());
  byId('dw-console').addEventListener('click', () => {
    if (canReturnToConsole()) {
      window.opener.focus();
    } else {
      window.location.href = '/';
    }
  });

  window.addEventListener('beforeunload', () => viewer.stop());
})();
