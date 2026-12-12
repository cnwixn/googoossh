'use strict';

(() => {
  const byId = (id) => document.getElementById(id);
  const tabs = byId('session-tabs');
  const panels = byId('session-panels');
  const template = byId('session-template');
  const termStatus = byId('term-status');
  const closeButton = byId('close-session');
  const newButton = byId('new-session');
  const FitAddonCtor = window.FitAddon && (window.FitAddon.FitAddon || window.FitAddon);
  const sessions = [];
  let activeSession = null;
  let nextId = 1;
  let config = null;
  let displayWindow = null;
  let fitRaf = 0;
  let recent = [];
  let historyRevision = 0;

  createSession();

  fetch('/api/config')
    .then((res) => res.json())
    .then((cfg) => {
      config = cfg;
      byId('demo-badge').hidden = !config.demo;
      sessions.forEach(configureSession);
      refreshLogins();
      showStatus();
    })
    .catch(() => {});

  newButton.addEventListener('click', () => createSession(true));
  closeButton.addEventListener('click', () => {
    const index = sessions.indexOf(activeSession);
    if (index < 0) return;
    const [closed] = sessions.splice(index, 1);
    disposeSession(closed);
    selectSession(sessions[index] || sessions[index - 1] || null, true);
  });

  tabs.addEventListener('keydown', (event) => {
    const index = sessions.findIndex((session) => session.tab === event.target);
    if (index < 0) return;
    const last = sessions.length - 1;
    let next;
    switch (event.key) {
      case 'ArrowLeft': next = index === 0 ? last : index - 1; break;
      case 'ArrowRight': next = index === last ? 0 : index + 1; break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    selectSession(sessions[next]);
    sessions[next].tab.focus({ preventScroll: true });
  });

  byId('popout-display').addEventListener('click', () => {
    if (displayWindow && !displayWindow.closed) {
      displayWindow.focus();
      return;
    }
    const width = Math.min(1440, Math.max(320, window.screen.availWidth - 80));
    const height = Math.min(960, Math.max(240, window.screen.availHeight - 100));
    displayWindow = window.open(
      '/display.html',
      'x11-display-window',
      `popup=yes,width=${width},height=${height}`,
    );
    if (!displayWindow) window.alert('Allow popups for this site, then click X11 again.');
  });

  byId('quit-app').addEventListener('click', async () => {
    const quit = window.confirm(
      'Quit googoossh? This stops the web server and the local X server started by the launcher.',
    );
    if (!quit) return;

    byId('quit-app').disabled = true;
    try {
      await fetch('/api/shutdown', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'googoossh',
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
    } catch {
      /* server already stopped */
    }
    if (displayWindow && !displayWindow.closed) displayWindow.close();
    sessions.forEach(disposeSession);
    sessions.length = 0;
    selectSession(null);
    showQuitScreen();
  });

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(scheduleFit).observe(panels);
  }
  window.addEventListener('resize', scheduleFit);
  window.addEventListener('focus', refreshLogins);

  function historyError(message) {
    for (const { form } of sessions) {
      const note = form.querySelector('.history-error');
      note.textContent = message;
      note.hidden = !message;
    }
  }

  async function refreshLogins() {
    if (!config?.recentLogins) return;
    const revision = ++historyRevision;
    try {
      const response = await fetch('/api/recent-logins', {
        headers: { 'X-Requested-With': 'googoossh' },
      });
      if (!response.ok) throw new Error();
      const entries = await response.json();
      if (revision !== historyRevision) return;
      historyError('');
      if (JSON.stringify(recent) === JSON.stringify(entries)) return;
      recent = entries;
      sessions.forEach(renderLogins);
    } catch {
      if (revision === historyRevision) historyError('Could not load recent logins.');
    }
  }

  async function deleteLogins(selection) {
    if (selection.clear && !window.confirm('Remove all recent logins from this PC? Open sessions will stay connected.')) return;
    try {
      const response = await fetch('/api/recent-logins', {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'googoossh', 'Content-Type': 'application/json' },
        body: JSON.stringify(selection),
      });
      if (!response.ok) throw new Error();
      await refreshLogins();
    } catch {
      historyError('Could not delete recent logins. Please try again.');
    }
  }

  function renderLogins(session) {
    const { form } = session;
    const fields = form.elements;
    const previous = session.filledLogin;
    if (previous && !recent.some((entry) => entry.host === previous.host && entry.username === previous.username)) {
      if (!session.overlay.hidden && !fields.password.value && !fields.privateKey.value &&
          fields.host.value === previous.host && fields.username.value === previous.username) {
        fields.host.value = '';
        fields.username.value = '';
      }
      session.filledLogin = null;
    }
    const details = form.querySelector('.recent-logins');
    details.hidden = !recent.length;
    if (!recent.length) details.open = false;
    form.querySelector('.recent-count').textContent = '(' + recent.length + ')';
    const list = form.querySelector('.recent-list');
    list.replaceChildren();
    for (const { host, username } of recent) {
      const row = document.createElement('div');
      row.className = 'recent-row';
      const fill = document.createElement('button');
      fill.type = 'button';
      fill.className = 'recent-fill';
      fill.textContent = username + '@' + host;
      fill.addEventListener('click', () => {
        if ((fields.password.value || fields.privateKey.value) &&
            !window.confirm('Switch logins and clear the password and private key in this form?')) return;
        session.filledLogin = { host, username };
        fields.host.value = host;
        fields.username.value = username;
        fields.password.value = '';
        fields.privateKey.value = '';
        details.open = false;
        form.querySelector('button[type=submit]').focus();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', 'Delete ' + fill.textContent);
      remove.addEventListener('click', () => deleteLogins({ host, username }));
      row.append(fill, remove);
      list.append(row);
    }
  }

  function createSession(focus = false) {
    const id = nextId++;
    const panel = template.content.firstElementChild.cloneNode(true);
    panel.id = `session-${id}`;
    panel.hidden = true;
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = `session-tab-${id}`;
    tab.className = 'session-tab';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('aria-labelledby', tab.id);

    const number = document.createElement('span');
    number.className = 'session-number';
    number.textContent = id;
    const name = document.createElement('span');
    name.className = 'session-name';
    tab.append(number, name);

    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, "DejaVu Sans Mono", monospace',
      fontSize: 14,
      lineHeight: 1,
      scrollback: 5000,
      theme: {
        background: '#000000',
        foreground: '#ffffff',
        cursor: '#ffffff',
        black: '#000000',
        brightBlack: '#8c8c8c',
        red: '#ff6b6b',
        green: '#3ddc97',
        yellow: '#ffc857',
        blue: '#4cc2ff',
        magenta: '#c792ea',
        cyan: '#5eead4',
        white: '#ffffff',
        brightWhite: '#ffffff',
      },
    });
    if (window.Unicode11Addon) {
      term.loadAddon(new window.Unicode11Addon.Unicode11Addon());
      term.unicode.activeVersion = '11';
    }
    // ConPTY can turn automatic OSC color replies into literal input in OpenTUI.
    // Consume color queries only. Leave palette updates and keyboard data intact.
    for (const code of [4, 10, 11, 12]) {
      term.parser.registerOscHandler(code, (data) =>
        config?.platform === 'win32' && data.split(';').includes('?'));
    }
    const fitAddon = FitAddonCtor ? new FitAddonCtor() : null;
    if (fitAddon) term.loadAddon(fitAddon);

    const session = {
      id, panel, tab, name, term, fitAddon,
      form: panel.querySelector('form'),
      overlay: panel.querySelector('.connect-overlay'),
      ws: null,
      status: 'Idle',
      kind: 'idle',
    };
    setSessionName(session, 'Shell');
    session.form.querySelector('.clear-logins').addEventListener('click', () => deleteLogins({ clear: true }));
    renderLogins(session);
    session.form.elements.client.addEventListener('change', () => configureSession(session));
    session.form.elements.gui.addEventListener('change', () => configureSession(session));
    tab.addEventListener('click', () => selectSession(session, true));
    session.form.addEventListener('submit', (event) => {
      event.preventDefault();
      connect(session);
    });
    term.onData((data) => send(session, { type: 'data', data }));
    sessions.push(session);
    tabs.append(tab);
    panels.append(panel);
    selectSession(session);
    term.open(panel.querySelector('.terminal'));
    configureSession(session);
    if (focus) focusSession(session);
  }

  function configureSession(session) {
    if (!config) return;
    const win = config.displaySource === 'win32' && !config.demo;
    const fields = session.form.elements;
    const plink = win && fields.client.value === 'plink';
    const native = config.nativeWindows && fields.gui.value === 'native';
    session.form.querySelector('.remember-login').hidden = !config.recentLogins;
    session.panel.querySelector('.gui-choice').hidden = !config.nativeWindows;
    session.panel.querySelector('.auth-choice').hidden = !win;
    session.panel.querySelector('.password-field').hidden = win && !plink;
    session.panel.querySelector('.advanced').hidden = plink;
    fields.password.required = plink;
    fields.password.placeholder = plink ? 'Plink password' : 'or use a key';
    const note = session.panel.querySelector('.mode-note');
    note.hidden = !win;
    note.textContent = plink
      ? 'Verify the host key on first use. For full-screen apps like OpenCode, use OpenSSH.'
      : 'Enter your password and any verification code in the terminal after connecting. Keys are under Advanced.';
    session.panel.querySelector('.gui-hint').textContent = native
      ? 'Graphical apps open directly on your Windows desktop.'
      : 'Open the X11 window from the toolbar to view graphical apps.';
    session.panel.querySelector('.demo-note').hidden = !config.demo;
    if (!config.demo || session.kind !== 'idle') return;
    fields.host.value ||= 'demo-local';
    fields.username.value ||= 'demo';
    connect(session);
  }

  function selectSession(session, focus = false) {
    if (activeSession) {
      activeSession.panel.hidden = true;
      activeSession.tab.setAttribute('aria-selected', 'false');
      activeSession.tab.tabIndex = -1;
    }
    activeSession = session;
    byId('empty-sessions').hidden = Boolean(session);
    closeButton.disabled = !session;
    showStatus();
    if (!session) {
      if (focus) newButton.focus();
      return;
    }
    session.panel.hidden = false;
    if (config?.recentLogins && !session.overlay.hidden) refreshLogins();
    session.tab.setAttribute('aria-selected', 'true');
    session.tab.tabIndex = 0;
    session.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    scheduleFit();
    if (focus) focusSession(session);
  }

  function focusSession(session) {
    if (session.overlay.hidden) session.term.focus();
    else session.form.elements.host.focus();
  }

  function setSessionName(session, name) {
    const label = `Session ${session.id} · ${name}`;
    session.name.textContent = name;
    session.tab.setAttribute('aria-label', label);
    session.tab.title = label;
  }

  function scheduleFit() {
    if (fitRaf) return;
    fitRaf = requestAnimationFrame(() => {
      fitRaf = 0;
      if (activeSession) fit(activeSession);
    });
  }

  function fit(session) {
    if (session === activeSession) session.fitAddon?.fit();
    const { cols, rows } = session.term;
    send(session, { type: 'resize', cols, rows });
  }

  function send(session, message) {
    const { ws, kind } = session;
    if (kind === 'ok' && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }

  function connect(session) {
    const fields = session.form.elements;
    const host = fields.host.value.trim();
    const username = fields.username.value.trim();
    const win = config?.displaySource === 'win32' && !config.demo;
    const plink = win && fields.client.value === 'plink';
    session.native = config?.nativeWindows && fields.gui.value === 'native';
    fit(session);
    const cfg = {
      host,
      username,
      remember: Boolean(config?.recentLogins && fields.remember.checked),
      port: Number(fields.port.value || 22),
      gui: session.native ? 'native' : 'web',
      password: !win || plink ? fields.password.value : '',
      privateKey: plink ? '' : fields.privateKey.value,
      trustedX11: !plink && fields.trustedX11.checked,
      cols: session.term.cols,
      rows: session.term.rows,
    };
    fields.password.value = '';
    fields.privateKey.value = '';
    setSessionName(session, config?.demo ? 'Demo' : `${username}@${host}`);
    session.overlay.hidden = true;
    if (session === activeSession) session.term.focus();
    setStatus(session, 'Connecting…', 'pending');

    let sock;
    try {
      sock = new WebSocket(wsUrl('/ws/terminal'));
    } catch {
      setStatus(session, 'Connection error', 'err');
      return;
    }
    session.ws = sock;

    sock.onopen = () => {
      if (session.ws === sock) sock.send(JSON.stringify({ type: 'start', ...cfg }));
    };
    sock.onmessage = (event) => {
      if (session.ws !== sock) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'data') {
        session.term.write(msg.data);
      } else if (msg.type === 'login-saved') {
        refreshLogins();
      } else if (msg.type === 'history-error') {
        historyError('Could not save this login on this PC.');
      } else if (msg.type === 'ready') {
        setStatus(session, 'Connected', 'ok');
        fit(session);
      } else if (msg.type === 'error') {
        setStatus(session, 'Error', 'err');
        session.term.writeln(`\r\n\x1b[31m${msg.message}\x1b[0m`);
      } else if (msg.type === 'exit') {
        setStatus(session, `Ended (${msg.code})`, 'err');
        session.term.writeln(`\r\n\x1b[33m[session ended: code ${msg.code}]\x1b[0m`);
      }
    };
    sock.onclose = () => {
      if (session.ws !== sock) return;
      session.ws = null;
      if (session.kind !== 'err') setStatus(session, 'Disconnected', 'err');
    };
    sock.onerror = () => {
      if (session.ws === sock) setStatus(session, 'Connection error', 'err');
    };
  }

  function disposeSession(session) {
    const { ws } = session;
    session.ws = null;
    ws?.close();
    session.term.dispose();
    session.panel.remove();
    session.tab.remove();
  }

  function setStatus(session, status, kind) {
    session.status = status;
    session.kind = kind;
    if (session === activeSession) showStatus();
  }

  function showStatus() {
    const badge = byId('mode-badge');
    badge.hidden = config?.displaySource !== 'win32';
    badge.textContent = activeSession?.native ? 'Desktop' : 'Windows';
    byId('popout-display').hidden = Boolean(activeSession?.native);
    const { status, kind } = activeSession || { status: 'No session', kind: 'idle' };
    termStatus.textContent = status;
    termStatus.title = status;
    termStatus.className = `status ${kind}`;
  }

  function showQuitScreen() {
    const overlay = document.createElement('div');
    overlay.className = 'quit-screen';
    const card = document.createElement('div');
    card.className = 'quit-card';
    const title = document.createElement('h2');
    title.textContent = 'Application stopped';
    const line1 = document.createElement('p');
    line1.textContent = 'The web server and the local X server have been stopped.';
    const line2 = document.createElement('p');
    line2.textContent = 'You can close this tab.';
    card.append(title, line1, line2);
    overlay.append(card);
    document.body.append(overlay);
    setTimeout(() => {
      try {
        window.close();
      } catch {
        /* browsers may block script-close */
      }
    }, 1500);
  }

  function wsUrl(pathname) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}${pathname}`;
  }
})();
