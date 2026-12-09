(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var token = (location.pathname.match(/^\/s\/([0-9a-f]{32})/) || [])[1];
  var keyText = (location.hash.match(/[#&]k=([A-Za-z0-9_-]+)/) || [])[1] || '';
  var meta = null;

  var ICON_DL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 20h14"/></svg>';
  var ICON_EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';

  function size(n) {
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i];
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function until(iso) {
    var s = Math.round((Date.parse(iso) - Date.now()) / 1000);
    if (s < 3600) return 'Expires in ' + Math.max(1, Math.round(s / 60)) + ' min';
    if (s < 86400) return 'Expires in ' + Math.round(s / 3600) + ' h';
    return 'Expires in ' + Math.round(s / 86400) + ' days';
  }
  function fileUrl(f) { return '/d/' + token + '/' + f.index + '/' + encodeURIComponent(f.name.split('/').pop()); }

  function show(id) {
    ['loading', 'error', 'lock', 'content'].forEach(function (x) { $(x).hidden = x !== id; });
  }
  function fail(msg) { $('error-text').textContent = msg; show('error'); }

  function load() {
    if (!token) return fail('This link is not valid.');
    fetch('/api/public/' + token, { credentials: 'same-origin' }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, j: j }; });
    }).then(function (res) {
      if (!res.ok) return fail(res.j.error || 'This link is invalid or expired.');
      meta = res.j;
      document.title = meta.name + ' · nepTransfer';
      if (meta.locked) {
        $('lock-title').textContent = meta.name;
        show('lock');
        $('pw').focus();
        return;
      }
      render();
    }).catch(function () { fail('Could not reach the sender\'s device. It may be offline — try again later.'); });
  }

  $('lock').addEventListener('submit', function (e) {
    e.preventDefault();
    $('lock-error').hidden = true;
    fetch('/api/public/' + token + '/unlock', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: $('pw').value })
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j.error || 'Wrong password');
      });
    }).then(load).catch(function (err) {
      $('lock-error').textContent = err.message;
      $('lock-error').hidden = false;
    });
  });

  function render() {
    show('content');
    $('title').textContent = meta.name;
    $('summary').textContent = meta.files.length + ' file' + (meta.files.length > 1 ? 's' : '') + ' · ' + size(meta.totalSize);
    var tags = $('tags');
    tags.innerHTML = '';
    if (meta.expiresAt) tags.appendChild(el('span', 'tag', until(meta.expiresAt)));
    if (meta.downloadsLeft != null) tags.appendChild(el('span', 'tag' + (meta.downloadsLeft < 2 ? ' warn' : ''), meta.downloadsLeft + ' download' + (meta.downloadsLeft === 1 ? '' : 's') + ' left'));
    if (meta.encrypted) tags.appendChild(el('span', 'tag', 'End-to-end encrypted'));

    $('all-row').hidden = !meta.zip;
    if (meta.zip) {
      $('zip').href = '/d/' + token + '/zip/' + encodeURIComponent(meta.name) + '.zip';
      $('zip').setAttribute('download', '');
    }

    var note = $('enc-note');
    note.hidden = true;
    if (meta.encrypted) {
      if (!keyText) {
        note.hidden = false;
        note.className = 'notice notice-error';
        note.textContent = 'This link is missing its key (the part after #). Ask the sender for the full link.';
      } else if (!NepCrypto.available()) {
        note.hidden = false;
        note.className = 'notice notice-error';
        note.textContent = 'Your browser can\'t decrypt here. Open the link over https in a current browser.';
      } else if (!window.showSaveFilePicker) {
        note.hidden = false;
        note.className = 'notice';
        note.textContent = 'Files are decrypted in your browser. Very large files may need a lot of memory in this browser.';
      }
    }

    var box = $('files');
    box.innerHTML = '';
    if (meta.kind === 'text' && meta.files.length === 1) {
      $('summary').textContent = 'Text · ' + size(meta.totalSize);
      box.appendChild(textBox(meta.files[0]));
      return;
    }
    meta.files.forEach(function (f) { box.appendChild(fileRow(f)); });
  }

  // ---------- text links ----------

  function textBox(f) {
    var wrap = el('div', 'text-share');
    var pre = el('pre', 'text-body', 'Loading…');
    var actions = el('div', 'action-row');
    var copyBtn = el('button', 'btn btn-primary btn-sm', 'Copy text');
    copyBtn.type = 'button';
    copyBtn.disabled = true;
    var save = el('button', 'btn btn-sm', 'Save as .txt');
    save.type = 'button';
    save.disabled = true;
    actions.appendChild(copyBtn);
    actions.appendChild(save);
    wrap.appendChild(pre);
    wrap.appendChild(actions);

    var got = meta.encrypted
      ? (!keyText || !NepCrypto.available()
          ? Promise.reject(new Error('Can\'t decrypt: ' + (keyText ? 'open the link over https' : 'the link is missing its key')))
          : Promise.all([NepCrypto.importKey(keyText), fetch(fileUrl(f), { credentials: 'same-origin' })]).then(function (r) {
              if (!r[1].ok) return r[1].json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'HTTP ' + r[1].status); });
              var parts = [];
              return NepCrypto.decryptStream(r[0], r[1], f.size, function (c) { parts.push(c); }, function () {}).then(function () { return new Blob(parts).text(); });
            }))
      : fetch(fileUrl(f), { credentials: 'same-origin' }).then(function (r) {
          if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'HTTP ' + r.status); });
          return r.text();
        });

    got.then(function (text) {
      pre.textContent = text;
      copyBtn.disabled = false;
      save.disabled = false;
      copyBtn.onclick = function () {
        var ok = function () { copyBtn.textContent = 'Copied'; setTimeout(function () { copyBtn.textContent = 'Copy text'; }, 1500); };
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(ok, function () { selectAll(pre); });
        else selectAll(pre);
      };
      save.onclick = function () {
        var url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
        var a = el('a');
        a.href = url;
        a.download = (meta.name || 'text').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) + '.txt';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      };
    }).catch(function (e) {
      pre.textContent = e.message || 'Could not load the text.';
      pre.style.color = 'var(--err)';
    });
    return wrap;
  }

  function selectAll(node) {
    var r = document.createRange();
    r.selectNodeContents(node);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // ---------- checksum ----------

  function checksumLine(f) {
    var line = el('button', 'sha-line');
    line.type = 'button';
    line.title = 'SHA-256 checksum — tap to copy. Compare it with the sender\'s to be sure the file is intact.';
    line.textContent = 'SHA-256 ' + f.sha256.slice(0, 16) + '…' + f.sha256.slice(-8);
    line.onclick = function () {
      var done = function () { line.textContent = 'SHA-256 copied'; setTimeout(function () { line.textContent = 'SHA-256 ' + f.sha256.slice(0, 16) + '…' + f.sha256.slice(-8); }, 1500); };
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(f.sha256).then(done, function () { prompt('SHA-256', f.sha256); });
      else prompt('SHA-256', f.sha256);
    };
    return line;
  }

  function fileRow(f) {
    var wrap = el('div');
    var row = el('div', 'file-row');
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'name', f.name));
    var sz = el('div', 'size', size(f.size));
    grow.appendChild(sz);
    if (f.sha256) grow.appendChild(checksumLine(f));
    row.appendChild(grow);

    var previewBox = null;
    if (f.preview) {
      var pv = el('button', 'icon-btn');
      pv.type = 'button';
      pv.title = 'Preview';
      pv.setAttribute('aria-label', 'Preview ' + f.name);
      pv.innerHTML = ICON_EYE;
      pv.onclick = function () {
        if (previewBox) { previewBox.remove(); previewBox = null; return; }
        previewBox = preview(f);
        wrap.appendChild(previewBox);
      };
      row.appendChild(pv);
    }

    var dl;
    if (meta.encrypted) {
      dl = el('button', 'icon-btn');
      dl.type = 'button';
      dl.disabled = !keyText || !NepCrypto.available();
      dl.onclick = function () { decryptDownload(f, grow, sz, dl); };
    } else {
      dl = el('a', 'icon-btn');
      dl.href = fileUrl(f);
      dl.setAttribute('download', f.name.split('/').pop());
    }
    dl.title = 'Download';
    dl.setAttribute('aria-label', 'Download ' + f.name);
    dl.innerHTML = ICON_DL;
    row.appendChild(dl);
    wrap.appendChild(row);
    return wrap;
  }

  function preview(f) {
    var box = el('div', 'preview');
    var src = fileUrl(f) + '?inline=1';
    if (f.preview === 'image') { var img = el('img'); img.src = src; img.alt = f.name; box.appendChild(img); }
    else if (f.preview === 'video') { var v = el('video'); v.src = src; v.controls = true; v.preload = 'metadata'; box.appendChild(v); }
    else if (f.preview === 'audio') { var a = el('audio'); a.src = src; a.controls = true; box.appendChild(a); }
    else if (f.preview === 'pdf') { var fr = el('iframe'); fr.src = src; fr.title = f.name; box.appendChild(fr); }
    else if (f.preview === 'text') {
      var pre = el('pre', '', 'Loading…');
      box.appendChild(pre);
      fetch(src, { headers: { Range: 'bytes=0-65535' } }).then(function (r) { return r.text(); }).then(function (t) {
        pre.textContent = t + (f.size > 65536 ? '\n\n… (preview shows the first 64 KB)' : '');
      }).catch(function () { pre.textContent = 'Preview failed.'; });
    }
    return box;
  }

  function decryptDownload(f, grow, sz, btn) {
    var name = f.name.split('/').pop();
    var track = el('div', 'progress-track');
    var fill = el('div', 'progress-fill');
    fill.style.width = '0%';
    track.appendChild(fill);
    grow.appendChild(track);
    btn.disabled = true;
    var encTotal = NepCrypto.encryptedSize(f.size);
    var started = Date.now();

    function progress(n) {
      fill.style.width = Math.min(100, n * 100 / encTotal).toFixed(1) + '%';
      var secs = Math.max(0.5, (Date.now() - started) / 1000);
      sz.textContent = size(Math.min(n, encTotal)) + ' of ' + size(f.size) + ' · ' + size(n / secs) + '/s';
    }
    function done(msg, isErr) {
      track.remove();
      sz.textContent = size(f.size) + ' · ' + msg;
      sz.style.color = isErr ? 'var(--err)' : '';
      btn.disabled = false;
    }

    // Prefer streaming straight to disk where supported (Chrome desktop/Android).
    var sinkP = window.showSaveFilePicker
      ? window.showSaveFilePicker({ suggestedName: name }).then(function (h) { return h.createWritable(); }).then(function (w) {
          return { write: function (c) { return w.write(c); }, close: function () { return w.close(); }, abort: function () { return w.abort(); } };
        })
      : Promise.resolve((function () {
          var parts = [];
          return {
            write: function (c) { parts.push(c); },
            close: function () {
              var url = URL.createObjectURL(new Blob(parts));
              parts = [];
              var a = el('a');
              a.href = url;
              a.download = name;
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
            },
            abort: function () { parts = []; }
          };
        })());

    var sink;
    sinkP.then(function (s) {
      sink = s;
      return Promise.all([NepCrypto.importKey(keyText), fetch(fileUrl(f), { credentials: 'same-origin' })]);
    }).then(function (r) {
      var key = r[0], res = r[1];
      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'HTTP ' + res.status); });
      return NepCrypto.decryptStream(key, res, f.size, function (c) { return sink.write(c); }, progress);
    }).then(function () {
      return sink.close();
    }).then(function () {
      done('saved');
    }).catch(function (e) {
      if (sink) try { sink.abort(); } catch (x) { /* ignore */ }
      if (e && e.name === 'AbortError') return done('cancelled');
      done(e.message || 'failed', true);
    });
  }

  $('qr-btn').hidden = false;
  $('qr-btn').addEventListener('click', function () {
    var qr = qrcode(0, 'M');
    qr.addData(location.href);
    qr.make();
    $('qr-img').src = qr.createDataURL(8, 2);
    $('qr-dialog').showModal();
  });

  load();
})();
