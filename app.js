// Musik-Player: spielt MP3s aus einem Google-Drive-Ordner im Browser ab.
(function () {
  'use strict';

  // Stille Neuanmeldung: Google leitet das unsichtbare Fenster hierher zurück. Nur das Ergebnis weitergeben.
  if (window !== window.parent) {
    if (/(access_token|error)=/.test(location.hash)) {
      window.parent.postMessage({ mpAuth: location.hash.slice(1) }, location.origin);
    }
    return;
  }

  const CFG = window.MP_CONFIG;
  const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
  const API = 'https://www.googleapis.com/drive/v3';
  const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i;
  const IMAGE_EXT = /\.(jpe?g|png|webp|gif)$/i;
  const LS = {
    token: 'mp_token',
    lib: 'mp_library_v1',
    meta: 'mp_meta_v2',
    noCover: 'mp_nocover_v2',
    art: 'mp_art_v1',
    trackArt: 'mp_trackart_v1',
    genre: 'mp_genre_v1',
    state: 'mp_state_v1',
    hint: 'mp_login_hint_v1',
  };

  const $ = (id) => document.getElementById(id);
  const audio = $('audio');

  // ---------- Hilfsfunktionen ----------
  function load(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return fallback;
    }
  }
  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* Speicher voll: ignorieren */ }
  }
  function fmtTime(s) {
    if (!isFinite(s) || s < 0) s = 0;
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return m + ':' + String(sec).padStart(2, '0');
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function norm(s) {
    return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  function hashHue(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h % 360;
  }
  function initials(s) {
    return (s || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  }
  let statusTimer = null;
  function status(msg, ms) {
    const s = $('status');
    clearTimeout(statusTimer);
    if (!msg) {
      s.classList.add('hidden');
      return;
    }
    s.textContent = msg;
    s.classList.remove('hidden');
    if (ms) statusTimer = setTimeout(() => s.classList.add('hidden'), ms);
  }

  // ---------- Anmeldung (OAuth, Implicit Flow mit Weiterleitung) ----------
  const redirectUri = location.origin + location.pathname;
  let token = load(LS.token, null);

  function tokenValid() {
    return token && token.exp > Date.now() + 60 * 1000;
  }
  function authUrl(nonce, silent) {
    const p = new URLSearchParams({
      client_id: CFG.CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'token',
      scope: SCOPE,
      include_granted_scopes: 'true',
      state: nonce,
    });
    if (silent) {
      p.set('prompt', 'none');
      const hint = load(LS.hint, '');
      if (hint) p.set('login_hint', hint);
    }
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + p.toString();
  }
  function login(silent) {
    saveState();
    const nonce = Math.random().toString(36).slice(2);
    sessionStorage.setItem('mp_oauth_state', nonce);
    // Blieb die Musik wegen der Anmeldung stehen, danach gleich weiterspielen
    if (waitingForLogin) sessionStorage.setItem(PENDING, JSON.stringify({ play: 'resume' }));
    location.href = authUrl(nonce, silent);
  }
  function setToken(h) {
    token = { value: h.get('access_token'), exp: Date.now() + Number(h.get('expires_in') || 3600) * 1000 };
    save(LS.token, token);
  }

  // Zugang im Hintergrund verlängern, ohne die Seite zu verlassen (sonst stoppt die Musik nach etwa einer Stunde)
  let renewing = null;
  let renewBlockedUntil = 0;
  function renewToken() {
    if (renewing) return renewing;
    if (Date.now() < renewBlockedUntil) return Promise.resolve(false);
    renewing = new Promise((resolve) => {
      const nonce = Math.random().toString(36).slice(2);
      const frame = document.createElement('iframe');
      frame.style.display = 'none';
      const finish = (ok) => {
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        frame.remove();
        renewing = null;
        renewBlockedUntil = ok ? 0 : Date.now() + 5 * 60 * 1000;
        resolve(ok);
      };
      const onMessage = (e) => {
        if (e.origin !== location.origin || e.source !== frame.contentWindow || !e.data || !e.data.mpAuth) return;
        const h = new URLSearchParams(e.data.mpAuth);
        const ok = h.get('state') === nonce && !!h.get('access_token');
        if (ok) setToken(h);
        finish(ok);
      };
      const timer = setTimeout(() => finish(false), 10000);
      window.addEventListener('message', onMessage);
      frame.src = authUrl(nonce, true);
      document.body.appendChild(frame);
    });
    return renewing;
  }
  // Konto merken, damit Google bei mehreren angemeldeten Konten nicht nachfragen muss
  async function rememberAccount() {
    if (load(LS.hint, '')) return;
    try {
      const d = await (await driveFetch(API + '/about?fields=user(emailAddress)')).json();
      if (d.user && d.user.emailAddress) save(LS.hint, d.user.emailAddress);
    } catch (e) { /* nur eine Hilfe */ }
  }
  function handleRedirect() {
    if (!location.hash || location.hash.length < 2) return null;
    const h = new URLSearchParams(location.hash.slice(1));
    if (!h.has('access_token') && !h.has('error')) return null;
    history.replaceState(null, '', redirectUri);
    const expected = sessionStorage.getItem('mp_oauth_state');
    sessionStorage.removeItem('mp_oauth_state');
    if (h.get('error')) return h.get('error');
    if (expected && h.get('state') !== expected) return 'state_mismatch';
    setToken(h);
    return null;
  }

  class NeedLogin extends Error {}

  async function driveFetch(url, opts, retried) {
    if (!tokenValid() && !(await renewToken())) throw new NeedLogin();
    const used = token.value;
    opts = opts || {};
    const headers = Object.assign({ Authorization: 'Bearer ' + used }, opts.headers || {});
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    if (res.status === 401) {
      if (token && token.value === used) {
        token = null;
        localStorage.removeItem(LS.token);
      }
      if (!retried) return driveFetch(url, opts, true);
      throw new NeedLogin();
    }
    if (!res.ok && res.status !== 206) {
      const err = new Error('Drive-Fehler ' + res.status);
      err.gone = res.status === 404;
      throw err;
    }
    return res;
  }
  function mediaUrl(fileId) {
    return API + '/files/' + encodeURIComponent(fileId) + '?alt=media&supportsAllDrives=true';
  }

  function showLoginBanner() {
    status('Anmeldung abgelaufen. Tippe hier, um dich neu anzumelden.');
    $('status').onclick = () => login(true);
  }
  function handleError(e) {
    if (e instanceof NeedLogin) {
      showLoginBanner();
    } else {
      console.error(e);
      status(e.message || String(e), 5000);
    }
  }

  // ---------- Bibliothek ----------
  let lib = load(LS.lib, null); // { scanned, tracks: [...], albums: {...} }
  let meta = load(LS.meta, {}); // fileId -> { title, artist, album, albumArtist, no, big }
  let noCover = load(LS.noCover, {}); // albumId -> true
  let art = load(LS.art, {}); // albumId -> Bild-URL aus dem Netz
  let trackArt = load(LS.trackArt, {}); // fileId -> Bild-URL oder ''
  const VARIOUS = 'Verschiedene Interpreten';
  let albumGenre = load(LS.genre, {}); // albumId -> Genre laut iTunes ('' = nichts gefunden)
  let genreFilter = '';

  // ---------- Genres ----------
  const ID3V1 = ['Blues', 'Classic Rock', 'Country', 'Dance', 'Disco', 'Funk', 'Grunge', 'Hip-Hop', 'Jazz', 'Metal',
    'New Age', 'Oldies', 'Other', 'Pop', 'R&B', 'Rap', 'Reggae', 'Rock', 'Techno', 'Industrial', 'Alternative', 'Ska',
    'Death Metal', 'Pranks', 'Soundtrack', 'Euro-Techno', 'Ambient', 'Trip-Hop', 'Vocal', 'Jazz+Funk', 'Fusion',
    'Trance', 'Classical', 'Instrumental', 'Acid', 'House', 'Game', 'Sound Clip', 'Gospel', 'Noise', 'Alternative Rock',
    'Bass', 'Soul', 'Punk', 'Space', 'Meditative', 'Instrumental Pop', 'Instrumental Rock', 'Ethnic', 'Gothic',
    'Darkwave', 'Techno-Industrial', 'Electronic', 'Pop-Folk', 'Eurodance', 'Dream', 'Southern Rock', 'Comedy', 'Cult',
    'Gangsta', 'Top 40', 'Christian Rap', 'Pop/Funk', 'Jungle', 'Native American', 'Cabaret', 'New Wave', 'Psychedelic',
    'Rave', 'Showtunes', 'Trailer', 'Lo-Fi', 'Tribal', 'Acid Punk', 'Acid Jazz', 'Polka', 'Retro', 'Musical',
    "Rock 'n' Roll", 'Hard Rock'];
  const GENRES = [
    ['Weihnachten', /christmas|weihnacht|xmas|noël|noel|advent|holiday/],
    ['Kinder', /kinder|children|kids|tabaluga/],
    ['Klassik', /classical|klassik|opera|oper\b|orchest|symphon|baroque|barock|chant|gregorian/],
    ['Soundtrack & Musical', /soundtrack|film|movie|musical|stage|show ?tunes|score|filmhits/],
    ['Schlager & Volksmusik', /schlager|volksmusik|volkstüml|polka|stimmung/],
    ['Hip-Hop & Rap', /hip.?hop|rap\b|gangsta|trip-hop/],
    ['Dance & Electronic', /dance|electro|techno|trance|house|club|rave|edm|jungle|drum|loveparade|mayday|tunnel|dj\b|disco/],
    ['Rock & Metal', /rock|metal|punk|grunge|alternative|indie|gothic|new wave/],
    ['R&B & Soul', /r&b|rnb|r'n'b|soul|funk|motown|gospel/],
    ['Jazz & Blues', /jazz|blues|swing|fusion/],
    ['Reggae', /reggae|ska\b|dancehall/],
    ['Entspannung & New Age', /new age|ambient|chill|lounge|celtic|entspann|meditat|easy listening|instrumental|dream|kuschel/],
    ['Country & Folk', /country|folk|americana|bluegrass|irish/],
    ['Deutschpop', /deutsch|german|liedermacher/],
    ['Pop', /pop|ballad|singer|chanson|adult contemporary|oldies|vocal|top 40|charts|hits|\b[5-9]0s\b|retro|latin|world/],
  ];
  function rawGenre(g) {
    g = (g || '').trim();
    const m = g.match(/^\(?(\d{1,3})\)?$/) || g.match(/^\((\d{1,3})\)/);
    if (m) return ID3V1[+m[1]] || '';
    if (/^(other|sonstige|misc|unknown|genre|none)$/i.test(g)) return '';
    return g;
  }
  function genreCategory(g) {
    const s = norm(rawGenre(g));
    if (!s) return '';
    for (const [name, re] of GENRES) if (re.test(s)) return name;
    return 'Sonstige';
  }
  function albumGenreOf(a) {
    return a.genre || 'Ohne Genre';
  }
  function trackGenreOf(t) {
    return t.genre || albumGenreOf(lib.albums[t.albumId]);
  }
  let trackById = {};

  function indexLibrary() {
    trackById = {};
    if (!lib) return;
    lib.tracks.forEach((t) => (trackById[t.id] = t));
  }

  function parseFileName(name) {
    const base = name.replace(/\.[^.]+$/, '');
    const m = base.match(/^\s*(\d{1,3})\s*[-._)]?\s*(.*)$/);
    if (m && m[2]) return { no: parseInt(m[1], 10), title: m[2].trim() };
    return { no: 0, title: base.trim() };
  }

  async function scanLibrary() {
    status('Bibliothek wird eingelesen …');
    const folders = {}; // id -> { name, parent }
    const audioFiles = [];
    const images = [];
    let level = [CFG.ROOT_FOLDER_ID];
    folders[CFG.ROOT_FOLDER_ID] = { name: '', parent: null };
    let found = 0;
    while (level.length) {
      const next = [];
      for (let i = 0; i < level.length; i += 30) {
        const chunk = level.slice(i, i + 30);
        const q = '(' + chunk.map((id) => "'" + id + "' in parents").join(' or ') + ') and trashed=false';
        let pageToken = '';
        do {
          const p = new URLSearchParams({
            q,
            pageSize: '1000',
            fields: 'nextPageToken,files(id,name,mimeType,parents,size)',
            supportsAllDrives: 'true',
            includeItemsFromAllDrives: 'true',
          });
          if (pageToken) p.set('pageToken', pageToken);
          const res = await driveFetch(API + '/files?' + p.toString());
          const data = await res.json();
          for (const f of data.files || []) {
            const parent = (f.parents || []).find((x) => chunk.includes(x)) || (f.parents || [])[0];
            if (f.mimeType === 'application/vnd.google-apps.folder') {
              folders[f.id] = { name: f.name, parent };
              next.push(f.id);
            } else if ((f.mimeType || '').startsWith('audio/') || AUDIO_EXT.test(f.name)) {
              audioFiles.push(Object.assign({ parent }, f));
              found++;
            } else if ((f.mimeType || '').startsWith('image/') || IMAGE_EXT.test(f.name)) {
              images.push(Object.assign({ parent }, f));
            }
          }
          status('Bibliothek wird eingelesen … ' + found + ' Titel gefunden');
          pageToken = data.nextPageToken;
        } while (pageToken);
      }
      level = next;
    }

    const albums = {};
    const tracks = [];
    for (const f of audioFiles) {
      const folder = folders[f.parent] || { name: 'Unbekannt', parent: null };
      const grand = folders[folder.parent];
      const isTop = !grand || folder.parent === CFG.ROOT_FOLDER_ID || grand.parent === CFG.ROOT_FOLDER_ID;
      const albumName = folder.name || 'Unbekannt';
      const artistName = isTop ? albumName : grand.name;
      if (!albums[f.parent]) {
        albums[f.parent] = { id: f.parent, name: albumName, artist: artistName, cover: null, tracks: [] };
      }
      const fn = parseFileName(f.name);
      tracks.push({
        id: f.id,
        title: fn.title,
        no: fn.no,
        album: albumName,
        albumId: f.parent,
        artist: artistName,
        fTitle: fn.title,
        fNo: fn.no,
        fAlbum: albumName,
        fArtist: artistName,
        size: Number(f.size || 0),
      });
    }
    // Coverbilder im Albumordner
    for (const img of images) {
      const a = albums[img.parent];
      if (!a) continue;
      const preferred = /(cover|folder|front|album)/i.test(img.name);
      if (!a.cover || preferred) a.cover = img.id;
    }
    tracks.sort((a, b) =>
      a.artist.localeCompare(b.artist, 'de') || a.album.localeCompare(b.album, 'de') || a.no - b.no ||
      a.title.localeCompare(b.title, 'de'));
    tracks.forEach((t) => albums[t.albumId].tracks.push(t.id));
    lib = { scanned: Date.now(), tracks, albums };
    applyMeta();
    indexLibrary();
    status(tracks.length + ' Titel in ' + Object.keys(albums).length + ' Alben gefunden', 3000);
  }

  function displayTitle(t) {
    return t.title;
  }
  function displayArtist(t) {
    return t.artist;
  }

  function majority(list) {
    const c = {};
    let best = null;
    let n = 0;
    for (const v of list) {
      if (!v) continue;
      c[v] = (c[v] || 0) + 1;
      if (c[v] > n) {
        n = c[v];
        best = v;
      }
    }
    return { value: best, count: n };
  }

  // Titel, Künstler und Alben aus den ID3-Tags übernehmen (Ordnernamen als Rückfall)
  const VARIOUS_RE = /^(various( artists)?|varios|va|v\.a\.|diverse|verschiedene( interpreten| künstler)?|sampler|compilation)$/i;
  const JUNK_RE = /^(kein(e)? (künstler|titel|interpret|album)|unknown( artist| album)?|unbekannt(er (künstler|interpret))?|track\s*\d*|titel\s*\d*|audiotrack\s*\d*|no (artist|title))$/i;
  function cleanTag(v) {
    v = (v || '').replace(/\s+/g, ' ').trim();
    if (!v || JUNK_RE.test(v)) return '';
    if (VARIOUS_RE.test(v)) return VARIOUS;
    return v;
  }

  function applyMeta() {
    if (!lib) return;
    for (const m of Object.values(meta)) {
      ['title', 'artist', 'album', 'albumArtist'].forEach((k) => {
        if (m[k] !== undefined) m[k] = cleanTag(m[k]);
      });
      if (m.artist === VARIOUS) m.artist = '';
    }
    for (const t of lib.tracks) {
      const m = meta[t.id] || {};
      t.title = m.title || t.fTitle;
      t.artist = m.artist || t.fArtist;
      t.no = m.no || t.fNo;
    }
    for (const a of Object.values(lib.albums)) {
      const ts = lib.tracks.filter((t) => t.albumId === a.id);
      const ms = ts.map((t) => meta[t.id] || {});
      const albumName = majority(ms.map((m) => m.album));
      a.name = albumName.value || ts[0].fAlbum;
      const aa = majority(ms.map((m) => m.albumArtist));
      const ar = majority(ms.map((m) => m.artist));
      if (aa.value && aa.count >= ts.length / 2) a.artist = aa.value;
      else if (ar.value && ar.count >= ts.length * 0.7) a.artist = ar.value;
      else if (ar.value && ts.length > 2) a.artist = VARIOUS;
      else a.artist = ar.value || ts[0].fArtist;
      ts.forEach((t) => (t.album = a.name));
      // Genre: Albumname (Weihnachten …) > Tags der Titel > iTunes
      const byName = /christmas|weihnacht|xmas|advent/i.test(a.name) ? 'Weihnachten' : '';
      ts.forEach((t) => (t.genre = byName || genreCategory((meta[t.id] || {}).genre)));
      const tg = majority(ts.map((t) => t.genre));
      const fromName = genreCategory(a.name + ' ' + a.artist);
      a.genre = byName || tg.value || genreCategory(albumGenre[a.id]) || (fromName !== 'Sonstige' ? fromName : '');
    }
    lib.tracks.sort((x, y) => {
      const ax = lib.albums[x.albumId];
      const ay = lib.albums[y.albumId];
      return ax.artist.localeCompare(ay.artist, 'de') || ax.name.localeCompare(ay.name, 'de') ||
        x.albumId.localeCompare(y.albumId) || x.no - y.no || x.title.localeCompare(y.title, 'de');
    });
    Object.values(lib.albums).forEach((a) => (a.tracks = []));
    lib.tracks.forEach((t) => lib.albums[t.albumId].tracks.push(t.id));
    save(LS.lib, lib);
  }

  // ID3-Tags aller Titel im Hintergrund lesen (nur einmal, danach gemerkt)
  let enriching = false;
  async function enrichTags() {
    if (enriching || !lib) return;
    const todo = lib.tracks.filter((t) => !meta[t.id] || meta[t.id].v !== 2);
    if (!todo.length) {
      lookupGenres();
      return;
    }
    enriching = true;
    let done = 0;
    const total = todo.length;
    const worker = async () => {
      while (todo.length) {
        const t = todo.shift();
        try {
          const res = await driveFetch(mediaUrl(t.id), { headers: { Range: 'bytes=0-32767' } });
          const buf = await res.arrayBuffer();
          const size = ID3.tagSize(buf.slice(0, 10));
          const tag = ID3.parse(buf);
          const m = {};
          ['title', 'artist', 'album', 'albumArtist', 'genre'].forEach((k) => {
            if (tag[k]) m[k] = tag[k];
          });
          if (tag.track) m.no = parseInt(tag.track, 10) || 0;
          if (tag.pic || size > 32768) m.big = 1;
          m.v = 2;
          meta[t.id] = m;
        } catch (e) {
          if (e instanceof NeedLogin) {
            todo.length = 0;
            showLoginBanner();
          }
        }
        done++;
        if (done % 25 === 0) {
          status('Titelinfos werden gelesen … ' + done + ' / ' + total);
          save(LS.meta, meta);
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker(), worker(), worker()]);
    save(LS.meta, meta);
    enriching = false;
    applyMeta();
    indexLibrary();
    // Cover neu suchen, weil Künstler/Album jetzt genauer sind
    noCover = {};
    save(LS.noCover, noCover);
    Object.keys(coverUrls).forEach((k) => {
      if (!coverUrls[k]) delete coverUrls[k];
    });
    status('Titelinfos gelesen', 2500);
    render();
    if (current) updateNowPlaying();
    lookupGenres();
  }

  // Für Alben ohne Genre-Tag das Genre bei iTunes nachschlagen (einmalig, im Hintergrund)
  let lookingUp = false;
  async function lookupGenres() {
    if (lookingUp || !lib) return;
    const todo = Object.values(lib.albums).filter((a) => !a.genre && !(a.id in albumGenre));
    if (!todo.length) return;
    lookingUp = true;
    let n = 0;
    for (const a of todo) {
      await findAlbumArt(a);
      n++;
      if (n % 10 === 0 || n === todo.length) {
        applyMeta();
        indexLibrary();
        renderGenreBar();
      }
    }
    lookingUp = false;
    render();
  }

  function inGenre(a) {
    return !genreFilter || albumGenreOf(a) === genreFilter ||
      a.tracks.some((id) => trackById[id] && trackById[id].genre === genreFilter);
  }
  function filteredTracks(list) {
    return genreFilter ? list.filter((t) => trackGenreOf(t) === genreFilter) : list;
  }
  function artistsList() {
    const map = {};
    for (const a of Object.values(lib.albums).filter(inGenre)) {
      if (!map[a.artist]) map[a.artist] = { name: a.artist, albums: [] };
      map[a.artist].albums.push(a.id);
    }
    return Object.values(map).sort((x, y) => x.name.localeCompare(y.name, 'de'));
  }
  function albumsSorted(ids) {
    const list = (ids || Object.keys(lib.albums)).map((id) => lib.albums[id]).filter(inGenre);
    return list.sort((x, y) => x.artist.localeCompare(y.artist, 'de') || x.name.localeCompare(y.name, 'de'));
  }

  // ---------- Cover ----------
  const coverUrls = {}; // albumId -> objectURL | null
  const coverWaiters = {};
  const coverQueue = [];
  let coverActive = 0;
  let coverCache = null;

  async function openCoverCache() {
    if (coverCache || !('caches' in window)) return coverCache;
    try {
      coverCache = await caches.open('mp-covers-v1');
    } catch (e) {
      coverCache = null;
    }
    return coverCache;
  }

  async function readId3Head(fileId) {
    const res = await driveFetch(mediaUrl(fileId), { headers: { Range: 'bytes=0-262143' } });
    let buf = await res.arrayBuffer();
    const need = ID3.tagSize(buf.slice(0, 10));
    if (need > buf.byteLength && need < 8 * 1024 * 1024 && res.status === 206) {
      const res2 = await driveFetch(mediaUrl(fileId), { headers: { Range: 'bytes=0-' + (need - 1) } });
      buf = await res2.arrayBuffer();
    }
    return ID3.parse(buf);
  }

  // ---------- Cover aus dem Netz (iTunes-Suche, ohne Schlüssel) ----------
  const itunesQueue = [];
  let itunesBusy = false;
  let itunesPauseUntil = 0;
  function itunes(params) {
    return new Promise((resolve) => {
      itunesQueue.push({ params, resolve });
      pumpItunes();
    });
  }
  async function pumpItunes() {
    if (itunesBusy || !itunesQueue.length) return;
    itunesBusy = true;
    const job = itunesQueue.shift();
    const wait = Math.max(0, itunesPauseUntil - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    let results = [];
    try {
      const p = new URLSearchParams(Object.assign({ country: 'de', limit: '8' }, job.params));
      const res = await fetch('https://itunes.apple.com/search?' + p.toString());
      if (res.status === 403 || res.status === 429) itunesPauseUntil = Date.now() + 60000;
      else results = (await res.json()).results || [];
    } catch (e) { /* offline o. ä. */ }
    itunesPauseUntil = Math.max(itunesPauseUntil, Date.now() + 2500);
    job.resolve(results);
    itunesBusy = false;
    pumpItunes();
  }
  function bigArt(url) {
    return url ? url.replace(/\/\d+x\d+bb\./, '/600x600bb.') : '';
  }
  function cleanAlbum(s) {
    return (s || '')
      .replace(/\((?:[^)]*(?:cd|disc|maxi|single|promo|bonus|\d{4})[^)]*)\)/gi, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/[-–_,]?\s*\b(cd|disc|disk)\s*\d+\b/gi, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  function words(s) {
    return norm(s).replace(/[^a-z0-9äöüß ]/g, ' ').split(/\s+/).filter((w) => w.length > 1);
  }
  function overlap(a, b) {
    const wa = words(a);
    const wb = new Set(words(b));
    if (!wa.length) return 0;
    return wa.filter((w) => wb.has(w)).length / wa.length;
  }
  function artistMatches(want, got) {
    if (!want) return true;
    const a = norm(want);
    const b = norm(got);
    return a.includes(b) || b.includes(a) || overlap(want, got) >= 0.5;
  }
  async function findAlbumArt(album) {
    const name = cleanAlbum(album.name);
    const knownArtist = album.artist !== VARIOUS ? album.artist : '';
    if (name) {
      const res = await itunes({ term: (knownArtist + ' ' + name).trim(), entity: 'album' });
      const hit = res.find((r) => artistMatches(knownArtist, r.artistName) && overlap(name, r.collectionName) >= 0.5) ||
        (knownArtist ? null : res.find((r) => overlap(name, r.collectionName) >= 0.7));
      if (hit) {
        setAlbumGenre(album.id, hit.primaryGenreName);
        return bigArt(hit.artworkUrl100);
      }
    }
    // Rückfall: über einen Titel des Albums suchen
    for (const id of album.tracks.slice(0, 2)) {
      const url = await findTrackArt(trackById[id], album.id);
      if (url) return url;
    }
    setAlbumGenre(album.id, '');
    return '';
  }
  function setAlbumGenre(albumId, g) {
    if (albumGenre[albumId]) return;
    albumGenre[albumId] = g || '';
    save(LS.genre, albumGenre);
    if (g) {
      clearTimeout(genreTimer);
      genreTimer = setTimeout(() => {
        applyMeta();
        indexLibrary();
        renderGenreBar();
      }, 3000);
    }
  }
  let genreTimer = null;
  async function findTrackArt(t, albumId) {
    if (!t) return '';
    if (t.id in trackArt && !(albumId && !(albumId in albumGenre))) return trackArt[t.id];
    const m = meta[t.id] || {};
    const artist = m.artist || '';
    const title = (m.title || t.title || '').replace(/\([^)]*(mix|edit|version|remix|radio)[^)]*\)/gi, '').trim();
    let url = '';
    if (title) {
      const res = await itunes({ term: (artist + ' ' + title).trim(), entity: 'song' });
      const hit = res.find((r) => artistMatches(artist, r.artistName) && overlap(title, r.trackName) >= 0.5);
      if (hit) {
        url = bigArt(hit.artworkUrl100);
        if (albumId) setAlbumGenre(albumId, hit.primaryGenreName);
      }
    }
    trackArt[t.id] = url;
    save(LS.trackArt, trackArt);
    return url;
  }

  async function fetchCover(albumId) {
    if (art[albumId]) return art[albumId];
    const cache = await openCoverCache();
    const key = 'https://cover.musik.local/' + albumId;
    if (cache) {
      const hit = await cache.match(key);
      if (hit) return hit.blob();
    }
    if (noCover[albumId]) return null;
    const album = lib.albums[albumId];
    let blob = null;
    if (album.cover) {
      const res = await driveFetch(mediaUrl(album.cover));
      blob = await res.blob();
    } else {
      const withPic = album.tracks.find((id) => meta[id] && meta[id].big);
      if (withPic) {
        const tag = await readId3Head(withPic);
        blob = tag.pic || null;
      }
    }
    if (blob && cache) {
      await cache.put(key, new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } }));
    }
    if (blob) return blob;
    if (enriching) return null; // erst nach dem Tag-Lesen online suchen
    const url = await findAlbumArt(album);
    if (url) {
      art[albumId] = url;
      save(LS.art, art);
      return url;
    }
    noCover[albumId] = true;
    save(LS.noCover, noCover);
    return null;
  }

  function pumpCovers() {
    while (coverActive < 3 && coverQueue.length) {
      const albumId = coverQueue.shift();
      coverActive++;
      fetchCover(albumId)
        .then((blob) => setCover(albumId, blob, !blob && enriching))
        .catch((e) => {
          if (e instanceof NeedLogin) showLoginBanner();
          setCover(albumId, null, true);
        })
        .finally(() => {
          coverActive--;
          pumpCovers();
        });
    }
  }

  function setCover(albumId, blob, transient) {
    const url = !blob ? null : typeof blob === 'string' ? blob : URL.createObjectURL(blob);
    if (!transient || url) coverUrls[albumId] = url;
    // Noch nichts gespielt: Farben vom ersten geladenen Cover nehmen
    if (url && !current && !idleThemed) {
      idleThemed = true;
      themeFromUrl(url, '', () => !current);
    }
    (coverWaiters[albumId] || []).forEach((fn) => fn(url));
    delete coverWaiters[albumId];
    if (current && lib.albums[current.albumId] && current.albumId === albumId) updateNowPlaying();
  }

  function getCover(albumId, cb) {
    if (albumId in coverUrls) {
      cb(coverUrls[albumId]);
      return;
    }
    const first = !coverWaiters[albumId];
    (coverWaiters[albumId] = coverWaiters[albumId] || []).push(cb);
    if (first) {
      coverQueue.push(albumId);
      pumpCovers();
    }
  }

  function coverEl(albumId, size, label) {
    const div = el('div', 'cover ' + size);
    const album = lib.albums[albumId];
    const name = label || (album ? album.artist : '?');
    div.style.setProperty('--hue', hashHue(name));
    div.appendChild(el('span', 'cover-initials', initials(name)));
    if (album) fillCover(div, albumId);
    return div;
  }

  // Cover erst laden, wenn das Element sichtbar wird
  const coverObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) {
          coverObserver.unobserve(en.target);
          loadCoverInto(en.target, en.target.dataset.album);
        }
      });
    }, { rootMargin: '200px' })
    : null;

  function fillCover(div, albumId) {
    div.dataset.album = albumId;
    if (albumId in coverUrls || !coverObserver) loadCoverInto(div, albumId);
    else coverObserver.observe(div);
  }
  function loadCoverInto(div, albumId) {
    getCover(albumId, (url) => {
      if (url && div.dataset.album === albumId) {
        div.style.backgroundImage = 'url("' + url + '")';
        div.classList.add('has-img');
      }
    });
  }

  function paintCover(div, albumId, label, overrideUrl) {
    div.style.backgroundImage = '';
    div.classList.remove('has-img');
    div.innerHTML = '';
    div.style.setProperty('--hue', hashHue(label || ''));
    div.appendChild(el('span', 'cover-initials', initials(label)));
    if (overrideUrl) {
      div.dataset.album = '';
      div.style.backgroundImage = 'url("' + overrideUrl + '")';
      div.classList.add('has-img');
    } else if (albumId) {
      div.dataset.album = albumId;
      loadCoverInto(div, albumId);
    }
  }

  // ---------- Wiedergabe ----------
  let queue = []; // Track-IDs
  let order = []; // Abspielreihenfolge (Indizes in queue)
  let pos = -1; // Position in order
  let shuffle = false;
  let repeat = 'off'; // off | all | one
  let current = null;
  let currentUrl = null;
  let loadedId = null; // Titel, der gerade im Audio-Element liegt
  const ready = new Map(); // vorgeladene Titel: id -> { promise, blob }
  let retryTimer = null;
  let retries = 0;
  let brokenInRow = 0;
  let waitingForLogin = false;
  let loadToken = 0;
  let audioUnlocked = false;

  const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

  // iOS erlaubt Wiedergabe nur nach einer Berührung: einmal still abspielen
  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    if (audio.src) return;
    audio.src = SILENT;
    const p = audio.play();
    if (p && p.catch) p.catch(() => {});
  }

  function buildOrder(keepCurrent) {
    const curIdx = pos >= 0 ? order[pos] : -1;
    order = queue.map((_, i) => i);
    if (shuffle) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      if (keepCurrent && curIdx >= 0) {
        order.splice(order.indexOf(curIdx), 1);
        order.unshift(curIdx);
      }
    }
    pos = keepCurrent && curIdx >= 0 ? order.indexOf(curIdx) : -1;
  }

  function playList(ids, startId, forceShuffle) {
    unlockAudio();
    queue = ids.slice();
    if (forceShuffle !== undefined) shuffle = forceShuffle;
    pos = -1;
    buildOrder(false);
    let startPos = 0;
    if (startId) {
      const qi = queue.indexOf(startId);
      if (shuffle) {
        order.splice(order.indexOf(qi), 1);
        order.unshift(qi);
      } else startPos = qi;
    }
    updateToggles();
    playAt(startPos);
    if (currentTab === 'queue') render();
  }

  function fetchBlob(id) {
    return driveFetch(mediaUrl(id)).then((r) => r.blob());
  }
  function getBlob(id) {
    const e = ready.get(id);
    return e ? e.promise.catch(() => fetchBlob(id)) : fetchBlob(id);
  }

  // Die nächsten n Titel in Abspielreihenfolge
  function upcoming(n) {
    const ids = [];
    if (repeat === 'one') return ids;
    for (let i = 1; i <= n && i < order.length; i++) {
      let p = pos + i;
      if (p >= order.length) {
        if (repeat !== 'all') break;
        p -= order.length;
      }
      const id = queue[order[p]];
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  // Titel vorausladen, einen nach dem anderen. Klappt die stille Neuanmeldung nicht, vor Ablauf mehr Vorrat anlegen.
  let prefetching = false;
  async function prefetchNext() {
    const soon = !tokenValid() || token.exp - Date.now() < 10 * 60 * 1000;
    const ids = upcoming(soon && Date.now() < renewBlockedUntil ? 10 : 2);
    for (const id of [...ready.keys()]) if (!ids.includes(id)) ready.delete(id);
    if (prefetching) return;
    const id = ids.find((x) => !ready.has(x));
    if (!id) return;
    prefetching = true;
    const entry = { promise: fetchBlob(id), blob: null };
    ready.set(id, entry);
    let ok = false;
    try {
      entry.blob = await entry.promise;
      ok = true;
    } catch (e) {
      if (ready.get(id) === entry) ready.delete(id); // späterer Versuch über keepGoing
    }
    prefetching = false;
    if (ok) prefetchNext();
  }

  // Läuft regelmäßig während der Wiedergabe: Zugang rechtzeitig verlängern, Vorrat auffüllen
  async function keepGoing() {
    if (!tokenValid() || token.exp - Date.now() < 10 * 60 * 1000) await renewToken();
    prefetchNext();
  }

  async function playAt(p, startTime, autoplay, isRetry) {
    if (p < 0 || p >= order.length) return;
    pos = p;
    const id = queue[order[p]];
    const t = trackById[id];
    if (!t) return;
    current = t;
    const my = ++loadToken;
    clearTimeout(retryTimer);
    retryTimer = null;
    if (!isRetry) retries = 0;
    waitingForLogin = false;
    restoreTime = startTime || 0;
    updateNowPlaying();
    highlightCurrent();
    try {
      // Vorgeladene Titel ohne Pause starten, damit Android die Seite bei ausgeschaltetem Bildschirm nicht anhält
      const e = ready.get(id);
      let blob = e && e.blob;
      if (!blob) {
        status('Lade „' + displayTitle(t) + '“ …');
        blob = await getBlob(id);
        if (my !== loadToken) return;
      }
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl = URL.createObjectURL(blob);
      loadedId = id;
      audio.src = currentUrl;
      if (startTime) {
        audio.addEventListener('loadedmetadata', function once() {
          audio.removeEventListener('loadedmetadata', once);
          try { audio.currentTime = startTime; } catch (e) { /* egal */ }
        });
      }
      let blocked = false;
      if (autoplay !== false) {
        try {
          await audio.play();
        } catch (err) {
          if (my !== loadToken) return;
          if (err.name === 'NotSupportedError') {
            skipBroken();
            return;
          }
          // Autoplay blockiert: Nutzer muss Play drücken
          blocked = err.name === 'NotAllowedError';
        }
        if (my !== loadToken) return;
      }
      status('');
      if (blocked) showTapToPlay();
      saveState();
      readTags(t, blob);
      prefetchNext();
    } catch (e) {
      if (my !== loadToken) return;
      if (e instanceof NeedLogin) {
        waitingForLogin = autoplay !== false;
        saveState();
        handleError(e);
      } else if (e.gone) {
        skipBroken();
      } else {
        // Netz weg oder Drive überlastet: weiter versuchen statt stehen bleiben
        console.error(e);
        if (retries >= 40) return handleError(e);
        retries++;
        status('Keine Verbindung. „' + displayTitle(t) + '“ startet, sobald es wieder geht …');
        retryTimer = setTimeout(() => playAt(pos, startTime, autoplay, true), Math.min(15000, 1000 * 2 ** retries));
      }
    }
  }
  window.addEventListener('online', () => {
    if (retryTimer) playAt(pos, restoreTime, true, true);
  });

  // Defekte oder gelöschte Datei überspringen, aber nicht endlos
  function skipBroken() {
    const title = current ? displayTitle(current) : '';
    const n = nextPos(true);
    brokenInRow++;
    if (n >= 0 && n !== pos && brokenInRow < 5) playAt(n);
    status('„' + title + '“ lässt sich nicht abspielen.', 4000);
  }

  async function readTags(t, blob) {
    try {
      const head = await blob.slice(0, 10).arrayBuffer();
      const size = ID3.tagSize(head);
      if (!size) return;
      const tag = ID3.parse(await blob.slice(0, Math.min(size, blob.size)).arrayBuffer());
      if (!meta[t.id]) {
        const m = {};
        ['title', 'artist', 'album', 'albumArtist'].forEach((k) => {
          if (tag[k]) m[k] = tag[k];
        });
        if (tag.track) m.no = parseInt(tag.track, 10) || 0;
        if (tag.pic) m.big = 1;
        meta[t.id] = m;
        save(LS.meta, meta);
        if (m.title) t.title = m.title;
        if (m.artist) t.artist = m.artist;
      }
      if (tag.pic && !coverUrls[t.albumId]) {
        const cache = await openCoverCache();
        if (cache) {
          await cache.put('https://cover.musik.local/' + t.albumId,
            new Response(tag.pic, { headers: { 'Content-Type': tag.pic.type } }));
        }
        delete noCover[t.albumId];
        save(LS.noCover, noCover);
        setCover(t.albumId, tag.pic);
      }
      if (current && current.id === t.id) updateNowPlaying();
    } catch (e) { /* Tags sind optional */ }
  }

  function nextPos(manual) {
    if (!order.length) return -1;
    if (repeat === 'one' && !manual) return pos;
    if (pos + 1 < order.length) return pos + 1;
    if (repeat === 'all' || (repeat === 'one' && manual)) return 0;
    return -1;
  }

  function next(manual) {
    const n = nextPos(manual);
    if (n < 0) {
      audio.pause();
      return;
    }
    if (n === pos && !manual) {
      audio.currentTime = 0;
      audio.play();
      return;
    }
    playAt(n);
  }
  function prev() {
    if (audio.currentTime > 3 || pos <= 0) {
      if (pos <= 0 && repeat === 'all' && audio.currentTime <= 3 && order.length) {
        playAt(order.length - 1);
        return;
      }
      audio.currentTime = 0;
      return;
    }
    playAt(pos - 1);
  }
  function togglePlay() {
    unlockAudio();
    if (!current) {
      if (lib && lib.tracks.length) playList(lib.tracks.map((t) => t.id));
      return;
    }
    if (!currentUrl || loadedId !== current.id) {
      playAt(pos, 0);
      return;
    }
    if (audio.paused) audio.play();
    else audio.pause();
  }

  function enqueue(id, asNext) {
    if (!queue.length) {
      playList([id]);
      return;
    }
    queue.push(id);
    const qi = queue.length - 1;
    if (asNext) order.splice(pos + 1, 0, qi);
    else order.push(qi);
    status(asNext ? 'Wird als Nächstes gespielt' : 'Zur Warteschlange hinzugefügt', 1800);
    prefetchNext();
    saveState();
    if (currentTab === 'queue') render();
  }
  function removeFromQueue(orderPos) {
    if (orderPos === pos) return;
    const qi = order[orderPos];
    order.splice(orderPos, 1);
    if (orderPos < pos) pos--;
    // Queue-Eintrag bleibt, Index-Bezug bleibt gültig
    void qi;
    prefetchNext();
    saveState();
    render();
  }

  function saveState() {
    save(LS.state, {
      queue,
      order,
      pos,
      shuffle,
      repeat,
      time: (current && loadedId === current.id ? audio.currentTime : restoreTime) || 0,
      volume: audio.volume,
      tab: currentTab,
      genre: genreFilter,
    });
  }

  // ---------- Anzeige: Player ----------
  // ---------- Farben aus dem Cover ----------
  const colorCache = new Map();
  function coverColor(url) {
    if (colorCache.has(url)) return Promise.resolve(colorCache.get(url));
    return new Promise((resolve) => {
      const img = new Image();
      if (/^https?:/.test(url)) img.crossOrigin = 'anonymous';
      img.onload = () => {
        let rgb = null;
        try {
          const cv = document.createElement('canvas');
          cv.width = cv.height = 24;
          const cx = cv.getContext('2d');
          cx.drawImage(img, 0, 0, 24, 24);
          const d = cx.getImageData(0, 0, 24, 24).data;
          let r = 0, g = 0, b = 0, w = 0;
          for (let i = 0; i < d.length; i += 4) {
            const mx = Math.max(d[i], d[i + 1], d[i + 2]);
            const mn = Math.min(d[i], d[i + 1], d[i + 2]);
            const wt = 1 + ((mx - mn) / 255) * 8 * (mx > 40 ? 1 : 0.2); // kräftige Farben zählen mehr
            r += d[i] * wt; g += d[i + 1] * wt; b += d[i + 2] * wt; w += wt;
          }
          rgb = [r / w, g / w, b / w];
        } catch (e) { /* Bild nicht lesbar */ }
        colorCache.set(url, rgb);
        resolve(rgb);
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (mx + mn) / 2;
    if (mx !== mn) {
      const d = mx - mn;
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    return [h, s * 100, l * 100];
  }
  function applyTheme(h, s) {
    const root = document.documentElement.style;
    const sat = Math.max(35, Math.min(80, s));
    // helles, freundliches Schema: kräftiger Akzent, pastellige Hintergründe
    root.setProperty('--accent', 'hsl(' + h + ' ' + sat + '% 40%)');
    root.setProperty('--accent-fg', '#ffffff');
    root.setProperty('--tint', 'hsl(' + h + ' ' + Math.min(75, sat + 10) + '% 88%)');
    root.setProperty('--tint2', 'hsl(' + ((h + 40) % 360) + ' ' + Math.min(70, sat) + '% 94%)');
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.setAttribute('content', 'hsl(' + h + ' ' + Math.min(75, sat + 10) + '% 88%)');
  }
  let themeFor = '';
  function updateTheme(t) {
    const url = trackArt[t.id] || coverUrls[t.albumId] || '';
    const key = t.id + '|' + url;
    if (themeFor === key) return;
    themeFor = key;
    const bg = $('sheetBg');
    bg.style.backgroundImage = url ? 'url("' + url + '")' : '';
    themeFromUrl(url, t.artist, () => themeFor === key);
  }
  function themeFromUrl(url, label, stillValid) {
    if (!url) {
      applyTheme(hashHue(label || ''), 45);
      return;
    }
    coverColor(url).then((rgb) => {
      if (stillValid && !stillValid()) return;
      if (!rgb) return applyTheme(hashHue(label || ''), 45);
      const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
      applyTheme(Math.round(h), s < 8 || l < 6 ? 10 : s);
    });
  }
  let idleThemed = false;

  function updateNowPlaying() {
    const t = current;
    $('nowTitle').textContent = t ? displayTitle(t) : 'Nichts ausgewählt';
    $('nowArtist').textContent = t ? displayArtist(t) + ' · ' + t.album : '';
    $('bigTitle').textContent = t ? displayTitle(t) : '';
    $('bigArtist').textContent = t ? displayArtist(t) : '';
    $('bigAlbum').textContent = t ? t.album : '';
    if (t) {
      const ta = trackArt[t.id];
      paintCover($('nowCover'), t.albumId, t.artist, ta);
      paintCover($('bigCover'), t.albumId, t.artist, ta);
      document.title = displayTitle(t) + ' – ' + displayArtist(t);
      updateTheme(t);
      const album = lib.albums[t.albumId];
      // Bei Samplern oder fehlendem Albumcover: Bild zum einzelnen Titel suchen
      if (!(t.id in trackArt) && album && (album.artist === VARIOUS || noCover[t.albumId])) {
        findTrackArt(t).then((url) => {
          if (url && current && current.id === t.id) updateNowPlaying();
        });
      }
    }
    updateMediaSession();
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator) || !current) return;
    const art = trackArt[current.id] || coverUrls[current.albumId];
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: displayTitle(current),
        artist: displayArtist(current),
        album: current.album,
        artwork: art ? [{ src: art, sizes: '512x512' }] : [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
      });
    } catch (e) { /* ältere Browser */ }
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const h = (name, fn) => {
      try { ms.setActionHandler(name, fn); } catch (e) { /* nicht unterstützt */ }
    };
    h('play', () => audio.play());
    h('pause', () => audio.pause());
    h('previoustrack', prev);
    h('nexttrack', () => next(true));
    h('seekto', (d) => {
      if (d.fastSeek && 'fastSeek' in audio) audio.fastSeek(d.seekTime);
      else audio.currentTime = d.seekTime;
    });
    h('seekbackward', (d) => (audio.currentTime = Math.max(0, audio.currentTime - (d.seekOffset || 10))));
    h('seekforward', (d) => (audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + (d.seekOffset || 10))));
  }

  function updatePosition() {
    const d = audio.duration;
    $('curTime').textContent = fmtTime(audio.currentTime);
    $('durTime').textContent = fmtTime(d);
    if (!seeking && isFinite(d) && d > 0) $('seek').value = Math.round((audio.currentTime / d) * 1000);
    $('seek').style.setProperty('--pct', ($('seek').value / 10) + '%');
    if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && isFinite(d) && d > 0) {
      try {
        navigator.mediaSession.setPositionState({ duration: d, position: Math.min(audio.currentTime, d), playbackRate: 1 });
      } catch (e) { /* egal */ }
    }
  }

  function updateToggles() {
    $('shuffleBtn').classList.toggle('on', shuffle);
    $('repeatBtn').classList.toggle('on', repeat !== 'off');
    $('repeatOne').classList.toggle('hidden', repeat !== 'one');
    $('repeatBtn').title = 'Wiederholen: ' + { off: 'aus', all: 'alle', one: 'ein Titel' }[repeat];
  }

  let seeking = false;

  // ---------- Anzeige: Bibliothek ----------
  let currentTab = 'artists';
  let stack = []; // Unteransichten: { type: 'artist', name } | { type: 'album', id }

  function trackRow(t, onPlay, opts) {
    opts = opts || {};
    const row = el('div', 'row track');
    row.dataset.id = t.id;
    if (opts.showCover) row.appendChild(coverEl(t.albumId, 'tiny'));
    else row.appendChild(el('span', 'no', t.no ? String(t.no) : '·'));
    const eq = el('span', 'eq');
    eq.innerHTML = '<i></i><i></i><i></i>';
    row.appendChild(eq);
    const txt = el('div', 'row-text');
    txt.appendChild(el('div', 'row-title', displayTitle(t)));
    txt.appendChild(el('div', 'row-sub', opts.sub || displayArtist(t) + ' · ' + t.album));
    row.appendChild(txt);
    if (opts.inQueue) {
      if (opts.remove) {
        const rm = el('button', 'icon-btn mini', '✕');
        rm.title = 'Aus Warteschlange entfernen';
        rm.setAttribute('aria-label', 'Entfernen');
        rm.onclick = (e) => {
          e.stopPropagation();
          opts.remove();
        };
        row.appendChild(rm);
      }
    } else {
      const nx = el('button', 'icon-btn mini', '⤴');
      nx.title = 'Als Nächstes spielen';
      nx.setAttribute('aria-label', 'Als Nächstes spielen');
      nx.onclick = (e) => {
        e.stopPropagation();
        enqueue(t.id, true);
      };
      const add = el('button', 'icon-btn mini', '+');
      add.title = 'Hinten anstellen';
      add.setAttribute('aria-label', 'Hinten anstellen');
      add.onclick = (e) => {
        e.stopPropagation();
        enqueue(t.id, false);
      };
      row.appendChild(nx);
      row.appendChild(add);
    }
    row.onclick = onPlay;
    if (current && current.id === t.id) row.classList.add('playing');
    return row;
  }

  function albumCard(a) {
    const card = el('button', 'card');
    card.appendChild(coverEl(a.id, 'medium'));
    card.appendChild(el('div', 'card-title', a.name));
    card.appendChild(el('div', 'card-sub', a.artist));
    card.onclick = () => push({ type: 'album', id: a.id });
    return card;
  }

  function actionBar(ids) {
    const bar = el('div', 'actions');
    const play = el('button', 'primary', '▶ Alle abspielen');
    play.onclick = () => playList(ids, null, false);
    const shuf = el('button', 'secondary', '⤮ Zufällig');
    shuf.onclick = () => playList(ids, null, true);
    bar.appendChild(play);
    bar.appendChild(shuf);
    return bar;
  }

  function push(view) {
    stack.push(view);
    render();
    $('content').scrollTop = 0;
  }

  let genreOpen = false;
  function setGenreOpen(open) {
    genreOpen = open;
    $('genreBar').classList.toggle('hidden', !open);
    $('genreBackdrop').classList.toggle('hidden', !open);
    $('genreBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function pickGenre(value) {
    genreFilter = genreFilter === value ? '' : value;
    stack = stack.filter((v) => v.type !== 'artist');
    setGenreOpen(false);
    saveState();
    render();
    $('content').scrollTop = 0;
  }

  // Alle Titel eines Genres in zufälliger Reihenfolge abspielen
  function shuffleGenre(g) {
    if (!lib) return;
    const ids = lib.tracks.filter((t) => !g || trackGenreOf(t) === g).map((t) => t.id);
    if (!ids.length) return status('Keine Titel in ' + g, 2500);
    setGenreOpen(false);
    playList(ids, null, true);
    status('Zufallswiedergabe: ' + (g || 'Alle Genres') + ' (' + ids.length + ' Titel)', 2500);
  }

  function renderGenreBar() {
    const bar = $('genreBar');
    if (!bar || !lib) return;
    bar.innerHTML = '';
    const counts = {};
    Object.values(lib.albums).forEach((a) => {
      const g = albumGenreOf(a);
      counts[g] = (counts[g] || 0) + 1;
    });
    const names = Object.keys(counts).sort((x, y) => counts[y] - counts[x]);
    const active = $('genreActive');
    active.innerHTML = '';
    active.classList.toggle('hidden', !genreFilter);
    if (genreFilter) {
      const b = el('button', 'chip active clear', genreFilter);
      b.setAttribute('aria-label', 'Genre-Filter ' + genreFilter + ' entfernen');
      b.onclick = () => pickGenre(genreFilter);
      active.appendChild(b);
      const sh = el('button', 'chip shuffle-chip', '⤮ Zufällig spielen');
      sh.onclick = () => shuffleGenre(genreFilter);
      active.appendChild(sh);
    }
    $('genreDot').classList.toggle('hidden', !genreFilter);
    if (names.length < 2) {
      $('genreBtn').classList.add('hidden');
      setGenreOpen(false);
      return;
    }
    $('genreBtn').classList.remove('hidden');
    const chip = (label, value, n) => {
      const row = el('div', 'genre-row');
      const b = el('button', 'chip' + (genreFilter === value ? ' active' : ''), label + (n ? ' · ' + n : ''));
      b.onclick = () => pickGenre(value);
      const sh = el('button', 'genre-shuffle', '⤮');
      sh.title = (value || 'Alle Genres') + ' zufällig abspielen';
      sh.setAttribute('aria-label', sh.title);
      sh.onclick = () => shuffleGenre(value);
      row.appendChild(b);
      row.appendChild(sh);
      return row;
    };
    bar.appendChild(el('div', 'genre-hint', 'Genre antippen zum Filtern, ⤮ für Zufallswiedergabe'));
    bar.appendChild(chip('Alle Genres', '', 0));
    names.forEach((g) => bar.appendChild(chip(g, g, counts[g])));
  }

  function render() {
    renderGenreBar();
    const c = $('content');
    c.innerHTML = '';
    const q = $('search').value.trim();
    const view = stack[stack.length - 1];
    $('backBtn').classList.toggle('hidden', !view);
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === currentTab));

    if (!lib) {
      c.appendChild(el('p', 'empty', 'Noch keine Bibliothek geladen.'));
      return;
    }
    if (!lib.tracks.length) {
      c.appendChild(el('p', 'empty', 'In dem Drive-Ordner wurden keine Musikdateien gefunden.'));
      return;
    }

    if (q) return renderSearch(c, q);

    if (view && view.type === 'artist') {
      $('viewTitle').textContent = view.name;
      const albums = albumsSorted(artistsList().find((a) => a.name === view.name).albums);
      const ids = filteredTracks(albums.flatMap((a) => a.tracks).map((id) => trackById[id])).map((t) => t.id);
      c.appendChild(actionBar(ids));
      const grid = el('div', 'grid');
      albums.forEach((a) => grid.appendChild(albumCard(a)));
      c.appendChild(grid);
      return;
    }
    if (view && view.type === 'album') {
      const a = lib.albums[view.id];
      $('viewTitle').textContent = a.name;
      const head = el('div', 'album-head');
      head.appendChild(coverEl(a.id, 'large'));
      const info = el('div', 'album-info');
      info.appendChild(el('div', 'album-name', a.name));
      const artistLink = el('button', 'link', a.artist);
      artistLink.onclick = () => push({ type: 'artist', name: a.artist });
      info.appendChild(artistLink);
      info.appendChild(el('div', 'row-sub', a.tracks.length + ' Titel'));
      info.appendChild(actionBar(a.tracks));
      head.appendChild(info);
      c.appendChild(head);
      a.tracks.forEach((id) => {
        const t = trackById[id];
        c.appendChild(trackRow(t, () => playList(a.tracks, id), { sub: displayArtist(t) }));
      });
      return;
    }

    if (currentTab === 'artists') {
      $('viewTitle').textContent = 'Künstler';
      artistsList().forEach((ar) => {
        const row = el('button', 'row artist');
        const firstAlbum = albumsSorted(ar.albums)[0];
        row.appendChild(coverEl(firstAlbum.id, 'tiny round', ar.name));
        const txt = el('div', 'row-text');
        txt.appendChild(el('div', 'row-title', ar.name));
        const n = ar.albums.reduce((s, id) => s + lib.albums[id].tracks.length, 0);
        txt.appendChild(el('div', 'row-sub', ar.albums.length + (ar.albums.length === 1 ? ' Album' : ' Alben') + ' · ' + n + ' Titel'));
        row.appendChild(txt);
        row.onclick = () => push({ type: 'artist', name: ar.name });
        c.appendChild(row);
      });
    } else if (currentTab === 'albums') {
      $('viewTitle').textContent = 'Alben';
      const grid = el('div', 'grid');
      albumsSorted().forEach((a) => grid.appendChild(albumCard(a)));
      c.appendChild(grid);
    } else if (currentTab === 'tracks') {
      $('viewTitle').textContent = 'Alle Titel';
      const list = filteredTracks(lib.tracks);
      const ids = list.map((t) => t.id);
      c.appendChild(actionBar(ids));
      list.slice(0, 600).forEach((t) => c.appendChild(trackRow(t, () => playList(ids, t.id), { showCover: true })));
    } else if (currentTab === 'queue') {
      $('viewTitle').textContent = 'Warteschlange';
      if (!order.length) {
        c.appendChild(el('p', 'empty', 'Die Warteschlange ist leer. Tippe auf einen Titel, um zu starten.'));
        return;
      }
      order.forEach((qi, p) => {
        const t = trackById[queue[qi]];
        if (!t) return;
        const row = trackRow(t, () => playAt(p), {
          showCover: true,
          inQueue: true,
          remove: p === pos ? null : () => removeFromQueue(p),
        });
        if (p === pos) row.classList.add('playing');
        else row.classList.remove('playing');
        if (p < pos) row.classList.add('past');
        c.appendChild(row);
      });
    }
  }

  function renderSearch(c, q) {
    $('viewTitle').textContent = 'Suche';
    const words = norm(q).split(/\s+/).filter(Boolean);
    const match = (s) => words.every((w) => s.includes(w));
    const albums = albumsSorted().filter((a) => match(norm(a.name + ' ' + a.artist)));
    const tracks = filteredTracks(lib.tracks).filter((t) => match(norm(displayTitle(t) + ' ' + displayArtist(t) + ' ' + t.album + ' ' + t.artist)));
    if (!albums.length && !tracks.length) {
      c.appendChild(el('p', 'empty', 'Nichts gefunden für „' + q + '“.'));
      return;
    }
    if (albums.length) {
      c.appendChild(el('h2', 'section', 'Alben'));
      const grid = el('div', 'grid');
      albums.slice(0, 24).forEach((a) => grid.appendChild(albumCard(a)));
      c.appendChild(grid);
    }
    if (tracks.length) {
      c.appendChild(el('h2', 'section', 'Titel (' + tracks.length + ')'));
      const ids = tracks.map((t) => t.id);
      c.appendChild(actionBar(ids));
      tracks.slice(0, 300).forEach((t) => c.appendChild(trackRow(t, () => playList(ids, t.id), { showCover: true })));
    }
  }

  function highlightCurrent() {
    document.querySelectorAll('.row.track').forEach((r) => {
      if (currentTab === 'queue' && !$('search').value && !stack.length) return;
      r.classList.toggle('playing', !!current && r.dataset.id === current.id);
    });
    if (currentTab === 'queue' && !stack.length && !$('search').value) render();
  }

  // ---------- Ereignisse ----------
  function bindEvents() {
    $('loginBtn').onclick = () => login(false);
    $('playBtn').onclick = togglePlay;
    $('nextBtn').onclick = () => {
      unlockAudio();
      next(true);
    };
    $('prevBtn').onclick = () => {
      unlockAudio();
      prev();
    };
    $('shuffleBtn').onclick = () => {
      shuffle = !shuffle;
      buildOrder(true);
      prefetchNext();
      updateToggles();
      saveState();
      if (currentTab === 'queue') render();
    };
    $('repeatBtn').onclick = () => {
      repeat = { off: 'all', all: 'one', one: 'off' }[repeat];
      prefetchNext();
      updateToggles();
      saveState();
    };
    $('volume').oninput = (e) => {
      audio.volume = e.target.value / 100;
      saveState();
    };
    const seek = $('seek');
    seek.addEventListener('input', () => {
      seeking = true;
      const d = audio.duration;
      if (isFinite(d)) $('curTime').textContent = fmtTime((seek.value / 1000) * d);
      seek.style.setProperty('--pct', (seek.value / 10) + '%');
    });
    seek.addEventListener('change', () => {
      const d = audio.duration;
      if (isFinite(d)) audio.currentTime = (seek.value / 1000) * d;
      seeking = false;
    });

    audio.addEventListener('timeupdate', updatePosition);
    audio.addEventListener('durationchange', updatePosition);
    audio.addEventListener('play', () => {
      $('playIcon').classList.add('hidden');
      $('pauseIcon').classList.remove('hidden');
      document.body.classList.add('is-playing');
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    });
    audio.addEventListener('pause', () => {
      $('playIcon').classList.remove('hidden');
      $('pauseIcon').classList.add('hidden');
      document.body.classList.remove('is-playing');
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
      saveState();
    });
    audio.addEventListener('ended', () => {
      if (audio.src === SILENT) return;
      next(false);
    });
    audio.addEventListener('error', () => {
      // audio.error ist leer, wenn inzwischen schon der nächste Titel geladen wird
      if (audio.error && audio.src && audio.src !== SILENT && current && loadedId === current.id) skipBroken();
    });
    audio.addEventListener('playing', () => {
      if (audio.src !== SILENT) brokenInRow = 0;
    });

    document.querySelectorAll('.tab').forEach((b) => {
      b.onclick = () => {
        currentTab = b.dataset.tab;
        stack = [];
        $('search').value = '';
        render();
        $('content').scrollTop = 0;
        saveState();
      };
    });
    $('genreBtn').onclick = () => setGenreOpen(!genreOpen);
    $('genreBackdrop').onclick = () => setGenreOpen(false);
    $('backBtn').onclick = () => {
      stack.pop();
      render();
    };
    let searchTimer = null;
    $('search').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(render, 150);
    });
    $('refreshBtn').onclick = async () => {
      try {
        await scanLibrary();
        render();
        enrichTags();
      } catch (e) {
        handleError(e);
      }
    };
    $('nowBtn').onclick = () => {
      if (current) $('nowSheet').classList.remove('hidden');
    };
    $('sheetClose').onclick = () => $('nowSheet').classList.add('hidden');
    // Wischgesten in der Großansicht: links/rechts = Titel wechseln, nach unten = schließen
    let sx = 0, sy = 0, st = 0;
    const sheet = $('nowSheet');
    sheet.addEventListener('touchstart', (e) => {
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
      st = Date.now();
    }, { passive: true });
    sheet.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Date.now() - st > 800) return;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
        const cover = $('bigCover');
        cover.classList.remove('swipe-left', 'swipe-right');
        void cover.offsetWidth;
        cover.classList.add(dx < 0 ? 'swipe-left' : 'swipe-right');
        if (dx < 0) next(true);
        else prev();
      } else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) {
        sheet.classList.add('hidden');
      }
    }, { passive: true });
    $('sheetPrev').onclick = prev;
    $('sheetNext').onclick = () => next(true);
    $('sheetPlay').onclick = togglePlay;

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && genreOpen) return setGenreOpen(false);
      if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowRight' && e.shiftKey) next(true);
      else if (e.code === 'ArrowLeft' && e.shiftKey) prev();
      else if (e.code === 'ArrowRight') audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10);
      else if (e.code === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 10);
    });
    window.addEventListener('pagehide', saveState);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveState();
    });
    setInterval(() => {
      if (audio.paused) return;
      saveState();
      keepGoing();
    }, 15000);
  }

  // Blockiert der Browser den Autostart (z. B. Start per Widget-Link), reicht ein Tipp auf den großen Knopf.
  function showTapToPlay() {
    const o = $('tapPlay');
    $('tapPlayTitle').textContent = current ? displayTitle(current) : '';
    o.classList.remove('hidden');
    const go = () => {
      o.classList.add('hidden');
      audio.play().catch(() => {});
    };
    $('tapPlayBtn').onclick = go;
    o.onclick = (e) => { if (e.target === o) go(); };
  }
  audio.addEventListener('play', () => $('tapPlay').classList.add('hidden'));

  // ---------- Startbefehle (Android-Widget, App-Verknüpfungen) ----------
  // ?play=shuffle[&genre=…] mischt alle Titel bzw. ein Genre, ?play=resume spielt weiter.
  // Der Befehl wartet in sessionStorage, damit er auch eine Neuanmeldung übersteht.
  const PENDING = 'mp_pending_play';
  const startURL = location.href;
  function readLaunch(href) {
    let q;
    try { q = new URL(href).searchParams; } catch (e) { return null; }
    const play = q.get('play');
    if (play !== 'shuffle' && play !== 'resume') return null;
    return { play, genre: (q.get('genre') || '').slice(0, 60) };
  }
  function takeLaunch() {
    const cmd = readLaunch(location.href);
    if (!cmd) return;
    sessionStorage.setItem(PENDING, JSON.stringify(cmd));
    history.replaceState(null, '', redirectUri + location.hash);
  }
  function runPending() {
    let cmd = null;
    try { cmd = JSON.parse(sessionStorage.getItem(PENDING) || 'null'); } catch (e) { /* kaputt */ }
    sessionStorage.removeItem(PENDING);
    if (cmd) runLaunch(cmd);
  }
  function runLaunch(cmd) {
    if (!lib || !lib.tracks.length) return;
    $('playBtn').onclick = togglePlay;
    $('nowSheet').classList.add('hidden');
    if (cmd.play === 'resume' && current && pos >= 0) {
      if (!audio.paused) return;
      unlockAudio();
      if (audio.src && audio.src.startsWith('blob:')) audio.play().catch(showTapToPlay);
      else playAt(pos, restoreTime, true);
      restoreTime = 0;
      return;
    }
    restoreTime = 0;
    const g = cmd.genre && lib.tracks.some((t) => trackGenreOf(t) === cmd.genre) ? cmd.genre : '';
    shuffleGenre(g);
    if (cmd.genre && !g) status('Keine Titel in „' + cmd.genre + '“, spiele alle Genres', 4000);
  }
  function listenForLaunches() {
    if (!('launchQueue' in window)) return;
    window.launchQueue.setConsumer((params) => {
      if (!params.targetURL || params.targetURL === startURL) return;
      const cmd = readLaunch(params.targetURL);
      if (!cmd) return;
      if (lib && lib.tracks.length && tokenValid()) runLaunch(cmd);
      else sessionStorage.setItem(PENDING, JSON.stringify(cmd));
    });
  }

  // ---------- Start ----------
  function restoreState() {
    const s = load(LS.state, null);
    if (!s) return;
    shuffle = !!s.shuffle;
    repeat = s.repeat || 'off';
    if (typeof s.volume === 'number') {
      audio.volume = s.volume;
      $('volume').value = Math.round(s.volume * 100);
    }
    if (s.tab) currentTab = s.tab;
    if (s.genre) genreFilter = s.genre;
    if (Array.isArray(s.queue) && s.queue.every((id) => trackById[id])) {
      queue = s.queue;
      order = s.order || queue.map((_, i) => i);
      pos = s.pos;
      if (pos >= 0 && pos < order.length) {
        current = trackById[queue[order[pos]]];
        restoreTime = s.time || 0;
        updateNowPlaying();
        updatePosition();
      }
    }
    updateToggles();
  }
  let restoreTime = 0;

  async function start() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
    takeLaunch();
    const err = handleRedirect();
    bindEvents();
    setupMediaSession();
    listenForLaunches();

    if (!CFG.CLIENT_ID || CFG.CLIENT_ID.startsWith('HIER_')) {
      $('login').classList.remove('hidden');
      $('loginBtn').disabled = true;
      $('loginError').textContent = 'Es ist noch keine Google-Client-ID eingetragen (config.js, siehe ANLEITUNG.md).';
      return;
    }
    if (err === 'interaction_required' || err === 'login_required' || err === 'consent_required') {
      login(false);
      return;
    }
    if (!tokenValid()) {
      $('login').classList.remove('hidden');
      if (err) $('loginError').textContent = 'Anmeldung fehlgeschlagen (' + err + ').';
      return;
    }

    $('app').classList.remove('hidden');
    if (lib && lib.tracks.length && !('fTitle' in lib.tracks[0])) lib = null; // altes Format neu einlesen
    if (lib) applyMeta();
    indexLibrary();
    restoreState();
    render();
    try {
      if (!lib) {
        await scanLibrary();
        restoreState();
        render();
      }
      enrichTags();
      rememberAccount();
      if (current) {
        // Letzten Titel bereitlegen, aber nicht automatisch starten
        $('playBtn').onclick = () => {
          $('playBtn').onclick = togglePlay;
          unlockAudio();
          playAt(pos, restoreTime, true);
        };
      }
      runPending();
    } catch (e) {
      handleError(e);
    }
  }

  // Neue Version auf dem Server? Dann einmal neu laden (GitHub Pages speichert Seiten bis zu 10 Min. zwischen)
  async function checkForUpdate() {
    try {
      const mine = ([...document.scripts].map((s) => s.src).find((s) => /app\.js/.test(s)) || '').match(/v=(\d+)/);
      const html = await fetch(location.pathname + '?u=' + Date.now(), { cache: 'no-store' }).then((r) => r.text());
      const latest = html.match(/app\.js\?v=(\d+)/);
      if (mine && latest && latest[1] !== mine[1] && sessionStorage.getItem('mp_reloaded') !== latest[1]) {
        sessionStorage.setItem('mp_reloaded', latest[1]);
        if (audio.paused) location.reload();
      }
    } catch (e) { /* offline */ }
  }

  start();
  checkForUpdate();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
})();
