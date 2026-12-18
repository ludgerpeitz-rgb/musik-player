// Kleiner ID3v2-Leser: Titel, Künstler, Album, Tracknummer und eingebettetes Cover.
(function () {
  function syncsafe(b, o) {
    return ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
  }
  function u32(b, o) {
    return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  }
  function removeUnsync(b) {
    const out = new Uint8Array(b.length);
    let j = 0;
    for (let i = 0; i < b.length; i++) {
      out[j++] = b[i];
      if (b[i] === 0xff && b[i + 1] === 0x00) i++;
    }
    return out.subarray(0, j);
  }
  function decodeText(enc, bytes) {
    let label = 'latin1';
    if (enc === 1) label = 'utf-16';
    else if (enc === 2) label = 'utf-16be';
    else if (enc === 3) label = 'utf-8';
    try {
      return new TextDecoder(label).decode(bytes).replace(/\u0000+$/g, '').split('\u0000')[0].trim();
    } catch (e) {
      return '';
    }
  }
  // Länge eines nullterminierten Strings in der gegebenen Kodierung
  function strEnd(bytes, start, enc) {
    if (enc === 1 || enc === 2) {
      for (let i = start; i + 1 < bytes.length; i += 2) if (bytes[i] === 0 && bytes[i + 1] === 0) return i + 2;
    } else {
      for (let i = start; i < bytes.length; i++) if (bytes[i] === 0) return i + 1;
    }
    return bytes.length;
  }

  // Liefert die nötige Taggröße (inkl. 10-Byte-Header) oder 0, wenn kein ID3v2-Tag vorhanden ist.
  function tagSize(head) {
    const b = new Uint8Array(head);
    if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return 0;
    return 10 + syncsafe(b, 6) + ((b[5] & 0x10) ? 10 : 0);
  }

  function parse(buffer) {
    const all = new Uint8Array(buffer);
    const res = {};
    if (all.length < 10 || all[0] !== 0x49 || all[1] !== 0x44 || all[2] !== 0x33) return res;
    const ver = all[3];
    const flags = all[5];
    const size = syncsafe(all, 6);
    let b = all.subarray(10, Math.min(all.length, 10 + size));
    if ((flags & 0x80) && ver < 4) b = removeUnsync(b);
    let p = 0;
    if (flags & 0x40) {
      // erweiterter Header überspringen
      p = ver === 4 ? syncsafe(b, 0) : u32(b, 0) + 4;
    }
    const idLen = ver === 2 ? 3 : 4;
    const hdrLen = ver === 2 ? 6 : 10;
    const map = ver === 2
      ? { TT2: 'title', TP1: 'artist', TP2: 'albumArtist', TAL: 'album', TRK: 'track', TCO: 'genre', PIC: 'pic' }
      : { TIT2: 'title', TPE1: 'artist', TPE2: 'albumArtist', TALB: 'album', TRCK: 'track', TCON: 'genre', APIC: 'pic' };
    while (p + hdrLen <= b.length) {
      const id = String.fromCharCode.apply(null, b.subarray(p, p + idLen));
      if (!/^[A-Z0-9]+$/.test(id)) break;
      let fsize;
      if (ver === 2) fsize = (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5];
      else if (ver === 4) fsize = syncsafe(b, p + 4);
      else fsize = u32(b, p + 4);
      const fflags = ver === 2 ? 0 : b[p + 9];
      let data = b.subarray(p + hdrLen, p + hdrLen + fsize);
      p += hdrLen + fsize;
      if (fsize <= 0) continue;
      const key = map[id];
      if (!key) continue;
      if (ver === 4 && (fflags & 0x02)) data = removeUnsync(data);
      if (ver === 4 && (fflags & 0x01)) data = data.subarray(4);
      if (key === 'pic') {
        if (res.pic) continue;
        const enc = data[0];
        let mime, q;
        if (ver === 2) {
          const fmt = String.fromCharCode(data[1], data[2], data[3]).toLowerCase();
          mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
          q = 4;
        } else {
          const mEnd = strEnd(data, 1, 0);
          mime = new TextDecoder('latin1').decode(data.subarray(1, mEnd - 1)) || 'image/jpeg';
          if (!mime.includes('/')) mime = 'image/' + mime.toLowerCase().replace('jpg', 'jpeg');
          q = mEnd;
        }
        q += 1; // Bildtyp
        q = strEnd(data, q, enc); // Beschreibung
        const img = data.slice(q);
        if (img.length > 100) res.pic = new Blob([img], { type: mime });
      } else {
        const txt = decodeText(data[0], data.subarray(1));
        if (txt) res[key] = txt;
      }
    }
    return res;
  }

  window.ID3 = { parse, tagSize };
})();
