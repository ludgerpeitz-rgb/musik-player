// Ausgabe-Button: Musik auf andere Lautsprecher, Boxen oder Fernseher bringen.
// Browser können selbst keine Bluetooth-Box koppeln. Gekoppelt wird in den Einstellungen von Handy/PC;
// hier lässt sich, soweit der Browser es kann, das Ausgabegerät wählen (setSinkId / selectAudioOutput),
// AirPlay öffnen (Safari) oder an Chromecast streamen (Remote Playback API).
(function () {
  'use strict';

  const LS_SINK = 'mp_sink_v1';
  const audio = document.getElementById('audio');
  const btn = document.getElementById('outputBtn');
  const panel = document.getElementById('outputPanel');
  const backdrop = document.getElementById('outputBackdrop');
  if (!audio || !btn || !panel) return;

  const canSink = typeof audio.setSinkId === 'function';
  const canSelect = !!(navigator.mediaDevices && navigator.mediaDevices.selectAudioOutput);
  const canList = !!(navigator.mediaDevices && navigator.mediaDevices.enumerateDevices);
  const canAirPlay = !!window.WebKitPlaybackTargetAvailabilityEvent && typeof audio.webkitShowPlaybackTargetPicker === 'function';
  const canRemote = !!(audio.remote && typeof audio.remote.prompt === 'function');

  let airPlayAvailable = false;
  let remoteAvailable = false;
  let remoteState = canRemote ? audio.remote.state : 'disconnected';
  let open = false;
  let note = '';

  const ua = navigator.userAgent;
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMac = !isIOS && /Macintosh/i.test(ua);
  const isWindows = /Windows/i.test(ua);

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function savedSink() {
    try { return localStorage.getItem(LS_SINK) || ''; } catch (e) { return ''; }
  }
  function storeSink(id) {
    try {
      if (id) localStorage.setItem(LS_SINK, id);
      else localStorage.removeItem(LS_SINK);
    } catch (e) { /* egal */ }
  }

  async function setSink(id, label) {
    try {
      await audio.setSinkId(id || '');
      storeSink(id);
      note = label ? 'Musik läuft jetzt über: ' + label : '';
    } catch (e) {
      note = 'Dieses Gerät lässt sich gerade nicht auswählen.';
    }
    updateButton();
    if (open) render();
  }

  async function outputDevices() {
    if (!canList) return [];
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return all.filter((d) => d.kind === 'audiooutput');
    } catch (e) {
      return [];
    }
  }

  // Chrome zeigt die Namen der Lautsprecher erst nach einer Mikrofon-Freigabe. Das Mikrofon wird sofort wieder geschlossen.
  async function unlockNames() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      note = '';
    } catch (e) {
      note = 'Ohne Freigabe zeigt der Browser keine Gerätenamen.';
    }
    render();
  }

  async function pickWithBrowser() {
    try {
      const d = await navigator.mediaDevices.selectAudioOutput();
      await setSink(d.deviceId, d.label);
    } catch (e) { /* abgebrochen */ }
  }

  function showAirPlay() {
    try { audio.webkitShowPlaybackTargetPicker(); } catch (e) { /* egal */ }
    setOpen(false);
  }

  async function castRemote() {
    try {
      await audio.remote.prompt();
      setOpen(false);
    } catch (e) {
      note = e && e.name === 'NotSupportedError'
        ? 'Dieser Titel lässt sich nicht an Chromecast senden.'
        : '';
      render();
    }
  }

  function section(title) {
    const s = el('div', 'out-section');
    if (title) s.appendChild(el('div', 'out-head', title));
    panel.appendChild(s);
    return s;
  }

  function rowButton(label, sub, active, onClick) {
    const b = el('button', 'out-row' + (active ? ' active' : ''));
    const t = el('span', 'out-text');
    t.appendChild(el('span', 'out-label', label));
    if (sub) t.appendChild(el('span', 'out-sub', sub));
    b.appendChild(t);
    if (active) b.appendChild(el('span', 'out-check', '✓'));
    b.onclick = onClick;
    return b;
  }

  function hints() {
    const list = [];
    list.push('Bluetooth-Box zuerst in den Bluetooth-Einstellungen des Handys oder PCs koppeln. Danach läuft die Musik von selbst darüber.');
    if (isAndroid) list.push('Android: Benachrichtigungen herunterziehen und in der Musik-Steuerung auf das Ausgabe-Symbol tippen, um zwischen Handy und Box zu wechseln.');
    else if (isIOS) list.push('iPhone/iPad: Kontrollzentrum öffnen und im Musikfeld auf das AirPlay-Symbol tippen.');
    else if (isWindows) list.push('Windows: unten rechts auf das Lautsprechersymbol klicken und dort das Ausgabegerät wählen.');
    else if (isMac) list.push('Mac: im Kontrollzentrum unter „Ton“ das Ausgabegerät wählen.');
    return list;
  }

  async function render() {
    const devices = canSink && !canSelect ? await outputDevices() : [];
    panel.textContent = '';
    panel.appendChild(el('div', 'out-title', 'Wiedergabe auf …'));

    if (canSink) {
      const current = audio.sinkId || '';
      const s = section('Lautsprecher');
      const named = devices.filter((d) => d.deviceId && d.label && d.deviceId !== 'default' && d.deviceId !== 'communications');
      s.appendChild(rowButton('Standard-Ausgabe', 'wie im System eingestellt', !current || current === 'default', () => setSink('', '')));
      named.forEach((d) => {
        const label = d.label;
        s.appendChild(rowButton(label, null, current === d.deviceId, () => setSink(d.deviceId, label)));
      });
      if (canSelect) {
        s.appendChild(rowButton('Anderen Lautsprecher wählen …', null, false, pickWithBrowser));
      } else if (devices.length && devices.every((d) => !d.label)) {
        const b = el('button', 'link out-more', 'Weitere Lautsprecher anzeigen');
        b.onclick = unlockNames;
        s.appendChild(b);
        s.appendChild(el('div', 'out-sub', 'Der Browser fragt dafür einmal nach dem Mikrofon. Es wird nichts aufgenommen.'));
      }
    }

    if (canAirPlay || (canRemote && (remoteAvailable || remoteState !== 'disconnected'))) {
      const s = section('Streamen');
      if (canAirPlay) {
        s.appendChild(rowButton('AirPlay oder Bluetooth', airPlayAvailable ? 'Geräte in der Nähe gefunden' : 'Gerät auswählen', false, showAirPlay));
      }
      if (canRemote && (remoteAvailable || remoteState !== 'disconnected')) {
        const sub = remoteState === 'connected' ? 'verbunden' : remoteState === 'connecting' ? 'verbinde …' : 'Chromecast, Fernseher';
        s.appendChild(rowButton('Auf Fernseher oder Chromecast', sub, remoteState === 'connected', castRemote));
      }
    }

    if (note) panel.appendChild(el('div', 'out-note', note));

    const h = section(canSink || canAirPlay ? 'Bluetooth-Box' : null);
    if (!canSink && !canAirPlay && !(canRemote && remoteAvailable)) {
      h.appendChild(el('p', 'out-p', 'Dieser Browser kann das Ausgabegerät nicht selbst umschalten. Die Musik läuft immer über das, was im Handy oder PC eingestellt ist.'));
    }
    hints().forEach((t) => h.appendChild(el('p', 'out-p', t)));
  }

  function setOpen(v) {
    open = v;
    panel.classList.toggle('hidden', !v);
    backdrop.classList.toggle('hidden', !v);
    btn.setAttribute('aria-expanded', v ? 'true' : 'false');
    if (v) {
      note = '';
      render();
    }
  }

  function updateButton() {
    const s = audio.sinkId || '';
    const on = (s && s !== 'default') || remoteState === 'connected';
    btn.classList.toggle('on', !!on);
  }

  btn.onclick = () => setOpen(!open);
  backdrop.onclick = () => setOpen(false);
  document.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') setOpen(false);
  });

  if (canAirPlay) {
    audio.addEventListener('webkitplaybacktargetavailabilitychanged', (e) => {
      airPlayAvailable = e.availability === 'available';
      if (open) render();
    });
  }
  if (canRemote) {
    try {
      audio.remote.watchAvailability((a) => {
        remoteAvailable = a;
        if (open) render();
      }).catch(() => { remoteAvailable = false; });
    } catch (e) { /* nicht unterstützt */ }
    ['connecting', 'connect', 'disconnect'].forEach((ev) => audio.remote.addEventListener(ev, () => {
      remoteState = audio.remote.state;
      updateButton();
      if (open) render();
    }));
  }
  if (canList && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => {
      if (open) render();
    });
  }

  // Zuletzt gewählten Lautsprecher wieder benutzen, falls der Browser das ohne Nachfrage erlaubt
  const last = savedSink();
  if (canSink && last) {
    audio.setSinkId(last).then(updateButton, () => {});
  }
  updateButton();
})();
