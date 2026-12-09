/*
 * NepStrip - remove hidden metadata (GPS location, camera, dates, comments) from photos
 * before they are shared. Works in the browser and in Node (same code).
 *
 *   NepStrip.strip(bytes: Uint8Array, nameOrMime) -> Uint8Array | null
 *
 * Returns the cleaned bytes, or null when the format is not supported or nothing was
 * removed. Supported: JPEG (EXIF/XMP/IPTC/comments; the rotation flag is kept so photos
 * don't turn sideways; colour profiles are kept), PNG (text/eXIf/time chunks) and
 * WebP (EXIF/XMP chunks). Image data is never re-encoded, so quality is unchanged.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NepStrip = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function kind(nameOrMime) {
    var s = String(nameOrMime || '').toLowerCase();
    if (/jpe?g$|\/jpeg$/.test(s)) return 'jpeg';
    if (/png$/.test(s)) return 'png';
    if (/webp$/.test(s)) return 'webp';
    return null;
  }

  function concat(parts, total) {
    var out = new Uint8Array(total);
    var o = 0;
    for (var i = 0; i < parts.length; i++) { out.set(parts[i], o); o += parts[i].length; }
    return out;
  }

  function u16(b, o, le) { return le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]; }
  function u32(b, o, le) {
    return le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 16777216
      : b[o] * 16777216 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
  }

  /** EXIF orientation (1-8) from an APP1 "Exif\0\0" payload, or 1. */
  function exifOrientation(seg) {
    try {
      var t = 6; // start of the TIFF header
      var le = seg[t] === 0x49;
      if (!le && seg[t] !== 0x4d) return 1;
      var ifd = t + u32(seg, t + 4, le);
      var n = u16(seg, ifd, le);
      for (var i = 0; i < n; i++) {
        var e = ifd + 2 + i * 12;
        if (e + 12 > seg.length) break;
        if (u16(seg, e, le) === 0x0112) {
          var v = u16(seg, e + 8, le);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
    } catch (x) { /* malformed */ }
    return 1;
  }

  /** A minimal APP1 segment holding only the orientation tag. */
  function orientationSegment(o) {
    return new Uint8Array([
      0xff, 0xe1, 0x00, 0x22,
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00,             // "Exif\0\0"
      0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, IFD0 at 8
      0x00, 0x01,                                     // 1 entry
      0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, o, 0x00, 0x00, // Orientation SHORT
      0x00, 0x00, 0x00, 0x00                          // no next IFD
    ]);
  }

  function startsWith(b, o, ascii) {
    for (var i = 0; i < ascii.length; i++) if (b[o + i] !== ascii.charCodeAt(i)) return false;
    return true;
  }

  function stripJpeg(b) {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    var keep = [b.subarray(0, 2)];
    var total = 2;
    var removed = false;
    var orient = 1;
    var p = 2;
    var inserted = false;
    while (p + 4 <= b.length) {
      if (b[p] !== 0xff) return null; // not where a marker should be: leave the file alone
      var m = b[p + 1];
      if (m === 0xff) { p++; continue; } // fill byte
      if (m === 0xda || m === 0xd9) break; // start of scan / end: copy the rest verbatim
      if (m >= 0xd0 && m <= 0xd7) { keep.push(b.subarray(p, p + 2)); total += 2; p += 2; continue; }
      var len = u16(b, p + 2, false);
      if (len < 2 || p + 2 + len > b.length) return null;
      var seg = b.subarray(p, p + 2 + len);
      var body = b.subarray(p + 4, p + 2 + len);
      var drop = false;
      if (m === 0xe1) { // EXIF or XMP
        if (startsWith(body, 0, 'Exif\0\0')) orient = Math.max(orient, exifOrientation(body));
        drop = true;
      } else if (m === 0xe2) { // keep ICC colour profile, drop FlashPix etc.
        drop = !startsWith(body, 0, 'ICC_PROFILE');
      } else if (m === 0xfe || (m >= 0xe3 && m <= 0xef && m !== 0xee)) { // comments, APP3-15 (keep APP14 Adobe)
        drop = true;
      }
      if (drop) removed = true;
      else {
        keep.push(seg); total += seg.length;
        // put the orientation right after APP0 (JFIF) or as the first segment
        if (!inserted && m === 0xe0) inserted = 'after-app0';
      }
      p += 2 + len;
    }
    if (!removed) return null;
    var rest = b.subarray(p);
    keep.push(rest); total += rest.length;
    if (orient !== 1) {
      var o = orientationSegment(orient);
      var at = inserted === 'after-app0' ? 2 : 1;
      keep.splice(at, 0, o);
      total += o.length;
    }
    return concat(keep, total);
  }

  var PNG_DROP = { tEXt: 1, zTXt: 1, iTXt: 1, eXIf: 1, tIME: 1 };
  function stripPng(b) {
    var sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (b.length < 8) return null;
    for (var i = 0; i < 8; i++) if (b[i] !== sig[i]) return null;
    var keep = [b.subarray(0, 8)];
    var total = 8;
    var removed = false;
    var p = 8;
    while (p + 12 <= b.length) {
      var len = u32(b, p, false);
      var type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
      var end = p + 12 + len;
      if (end > b.length) return null;
      if (PNG_DROP[type]) removed = true;
      else { keep.push(b.subarray(p, end)); total += end - p; }
      p = end;
      if (type === 'IEND') break;
    }
    return removed ? concat(keep, total) : null;
  }

  function stripWebp(b) {
    if (b.length < 12 || !startsWith(b, 0, 'RIFF') || !startsWith(b, 8, 'WEBP')) return null;
    var keep = [];
    var total = 0;
    var removed = false;
    var vp8x = null;
    var p = 12;
    while (p + 8 <= b.length) {
      var id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
      var len = u32(b, p + 4, true);
      var end = p + 8 + len + (len & 1);
      if (end > b.length) end = b.length;
      if (id === 'EXIF' || id === 'XMP ') removed = true;
      else {
        var c = b.slice(p, end);
        if (id === 'VP8X') vp8x = c;
        keep.push(c); total += c.length;
      }
      p = end;
    }
    if (!removed) return null;
    if (vp8x) vp8x[8] &= ~0x0c; // clear the EXIF (0x08) and XMP (0x04) flags
    var head = new Uint8Array(12);
    head.set(b.subarray(0, 12));
    var size = total + 4;
    head[4] = size & 255; head[5] = (size >>> 8) & 255; head[6] = (size >>> 16) & 255; head[7] = (size >>> 24) & 255;
    keep.unshift(head);
    return concat(keep, total + 12);
  }

  function strip(bytes, nameOrMime) {
    var k = kind(nameOrMime);
    if (!k) return null;
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    try {
      if (k === 'jpeg') return stripJpeg(b);
      if (k === 'png') return stripPng(b);
      return stripWebp(b);
    } catch (e) {
      return null;
    }
  }

  return { strip: strip, supported: function (n) { return !!kind(n); }, MAX_SIZE: 64 * 1024 * 1024 };
});
