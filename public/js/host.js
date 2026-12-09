(function () {
  'use strict';

  var KEYS = 'nepTransfer.shareKeys'; // token -> E2E key (only kept in this browser)
  var BASE = 'nepTransfer.publicBase';
  var $ = function (id) { return document.getElementById(id); };

  var queue = [];
  var publicUrl = '';
  var busy = false;
  var mode = 'files'; // or 'text'

  // ---------- utils ----------

  function size(n) {
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i];
  }
  function ago(iso) {
    var s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }
  function until(iso) {
    var s = Math.round((Date.parse(iso) - Date.now()) / 1000);
    if (s <= 0) return 'expired';
    if (s < 3600) return 'expires in ' + Math.max(1, Math.round(s / 60)) + ' min';
    if (s < 86400) return 'expires in ' + Math.round(s / 3600) + ' h';
    return 'expires in ' + Math.round(s / 86400) + ' d';
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function keys() { try { return JSON.parse(localStorage.getItem(KEYS) || '{}'); } catch (e) { return {}; } }
  function saveKey(t, k) { var all = keys(); all[t] = k; localStorage.setItem(KEYS, JSON.stringify(all)); }
  function dropKey(t) { var all = keys(); delete all[t]; localStorage.setItem(KEYS, JSON.stringify(all)); }

  function base() {
    return (publicUrl || $('pub-url').value || location.origin).replace(/\/+$/, '');
  }
  function linkFor(t) {
    var k = keys()[t];
    return base() + '/s/' + t + (k ? '#k=' + k : '');
  }

  function api(method, url, body) {
    return fetch(url, {
      method: method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }

  // POST a Blob with upload progress (XHR streams the Blob from disk).
  function post(url, blob, headers, onProgress) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', url);
      Object.keys(headers || {}).forEach(function (h) { x.setRequestHeader(h, headers[h]); });
      if (onProgress) x.upload.onprogress = function (e) { onProgress(e.loaded); };
      x.onload = function () {
        var j = {};
        try { j = JSON.parse(x.responseText); } catch (e) { /* ignore */ }
        if (x.status >= 200 && x.status < 300) resolve(j);
        else reject(new Error(j.error || ('HTTP ' + x.status)));
      };
      x.onerror = function () { reject(new Error('Connection to the server lost')); };
      x.send(blob);
    });
  }

  // ---------- public address ----------

  function loadInfo() {
    return api('GET', '/api/info').then(function (info) {
      publicUrl = info.publicUrl || '';
      var pill = $('pub-status');
      if (publicUrl) {
        pill.dataset.state = 'online';
        pill.textContent = 'Public link on';
        pill.title = publicUrl;
        $('pub-box').hidden = true;
      } else {
        pill.dataset.state = 'connecting';
        pill.textContent = 'Local only';
        $('pub-box').hidden = false;
        $('pub-url').value = localStorage.getItem(BASE) || '';
      }
    }).catch(function (e) {
      $('pub-status').dataset.state = 'offline';
      $('pub-status').textContent = 'Not on host';
      showError(e.message);
    });
  }
  $('pub-url').addEventListener('change', function () {
    localStorage.setItem(BASE, $('pub-url').value.trim().replace(/\/+$/, ''));
    renderShares(lastShares);
  });

  // ---------- queue ----------

  function addFiles(list) {
    for (var i = 0; i < list.length; i++) queue.push(list[i]);
    renderQueue();
  }
  function setMode(m) {
    mode = m;
    $('mode-files').setAttribute('aria-pressed', String(m === 'files'));
    $('mode-text').setAttribute('aria-pressed', String(m === 'text'));
    $('files-mode').hidden = m !== 'files';
    $('text-mode').hidden = m !== 'text';
    $('strip-row').hidden = $('strip-hint').hidden = m !== 'files';
    renderQueue();
  }
  $('mode-files').addEventListener('click', function () { setMode('files'); });
  $('mode-text').addEventListener('click', function () { setMode('text'); $('opt-text').focus(); });
  $('opt-text').addEventListener('input', function () { renderQueue(); });

  function renderQueue() {
    if (mode === 'text') {
      var len = new Blob([$('opt-text').value]).size;
      $('create').disabled = busy || !$('opt-text').value.trim() || len > 512 * 1024;
      $('create').textContent = len > 512 * 1024 ? 'Text is too long (max 512 KB)' : 'Create text link';
      $('clear-queue').hidden = true;
      return;
    }
    var ul = $('queue');
    ul.innerHTML = '';
    var total = 0;
    queue.forEach(function (f, i) {
      total += f.size;
      if (i < 50) {
        var li = el('li');
        li.style.display = 'flex';
        li.style.justifyContent = 'space-between';
        li.style.gap = '12px';
        li.appendChild(el('span', '', f.webkitRelativePath || f.name));
        li.appendChild(el('span', 'mono muted', size(f.size)));
        ul.appendChild(li);
      }
    });
    if (queue.length > 50) ul.appendChild(el('li', 'muted', '+ ' + (queue.length - 50) + ' more'));
    $('create').disabled = !queue.length || busy;
    $('create').textContent = queue.length ? 'Create link · ' + queue.length + ' file' + (queue.length > 1 ? 's' : '') + ', ' + size(total) : 'Create link';
    $('clear-queue').hidden = !queue.length || busy;
  }

  $('pick-files').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
  $('pick-folder').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
  $('clear-queue').addEventListener('click', function () { queue = []; renderQueue(); });

  var drop = $('drop');
  ['dragenter', 'dragover'].forEach(function (t) {
    drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add('over'); });
  });
  ['dragleave', 'drop'].forEach(function (t) {
    drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.remove('over'); });
  });
  drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });

  if (!window.NepCrypto || !NepCrypto.available()) {
    $('opt-encrypt').disabled = true;
    $('opt-encrypt').parentNode.title = 'Needs a secure page (open this on http://localhost)';
  }

  // ---------- upload ----------

  function showError(msg) {
    $('up-error').hidden = !msg;
    $('up-error').textContent = msg || '';
  }

  function setProgress(done, total, label) {
    $('up-progress').hidden = false;
    $('up-fill').style.width = (total ? Math.min(100, done * 100 / total) : 100).toFixed(1) + '%';
    $('up-text').textContent = label + ' · ' + size(done) + ' of ' + size(total);
  }

  /** Remove GPS/camera metadata from photos in the browser, before anything is uploaded. */
  function cleanFiles(files, report) {
    if (!$('opt-strip').checked || !window.NepStrip) return Promise.resolve({ files: files, stripped: 0 });
    var out = [];
    var stripped = 0;
    var chain = Promise.resolve();
    files.forEach(function (f) {
      chain = chain.then(function () {
        if (!NepStrip.supported(f.name) || f.size > NepStrip.MAX_SIZE) { out.push(f); return; }
        report('Removing photo info from ' + f.name);
        return f.arrayBuffer().then(function (buf) {
          var clean = NepStrip.strip(new Uint8Array(buf), f.name);
          if (!clean) { out.push(f); return; }
          stripped++;
          var nf = new File([clean], f.name, { type: f.type, lastModified: f.lastModified });
          if (f.webkitRelativePath) { try { Object.defineProperty(nf, 'webkitRelativePath', { value: f.webkitRelativePath }); } catch (e) { /* ignore */ } }
          out.push(nf);
        }, function () { out.push(f); });
      });
    });
    return chain.then(function () { return { files: out, stripped: stripped }; });
  }

  $('create').addEventListener('click', function () {
    var isText = mode === 'text';
    if (busy || (isText ? !$('opt-text').value.trim() : !queue.length)) return;
    busy = true;
    showError('');
    renderQueue();
    var textValue = $('opt-text').value;
    var files = isText ? [new File([textValue], 'text.txt', { type: 'text/plain' })] : queue.slice();
    var encrypt = $('opt-encrypt').checked;
    var total = 0;
    var done = 0;
    var stripped = 0;
    var token, keyObj;

    var title = $('opt-name').value.trim() || (isText
      ? (textValue.trim().split('\n')[0].slice(0, 60) || 'Text')
      : (files.length === 1 ? files[0].name : (files[0].webkitRelativePath ? files[0].webkitRelativePath.split('/')[0] : files.length + ' files')));

    (isText ? Promise.resolve({ files: files, stripped: 0 }) : cleanFiles(files, function (t) {
      $('up-progress').hidden = false;
      $('up-text').textContent = t;
    })).then(function (c) {
      files = c.files;
      stripped = c.stripped;
      total = files.reduce(function (a, f) { return a + f.size; }, 0);
      return encrypt ? NepCrypto.newKey() : null;
    }).then(function (k) {
      keyObj = k;
      return api('POST', '/api/shares', {
        name: title,
        password: $('opt-pass').value,
        expiresIn: Number($('opt-expire').value),
        maxDownloads: Number($('opt-max').value),
        encrypted: encrypt,
        kind: isText ? 'text' : 'files',
        stripped: stripped
      });
    }).then(function (r) {
      token = r.token;
      var chain = Promise.resolve();
      files.forEach(function (f) {
        chain = chain.then(function () { return uploadOne(f); });
      });
      return chain;
    }).then(function () {
      return api('POST', '/api/shares/' + token + '/publish');
    }).then(function () {
      if (keyObj) saveKey(token, keyObj.text);
      if (isText) $('opt-text').value = ''; else queue = [];
      $('opt-name').value = '';
      $('opt-pass').value = '';
      $('up-text').textContent = 'Link ready' + (stripped ? ' · photo info removed from ' + stripped + ' file' + (stripped > 1 ? 's' : '') : '') + '.';
      $('up-fill').style.width = '100%';
      return loadShares().then(function () {
        var link = linkFor(token);
        copy(link);
      });
    }).catch(function (e) {
      showError('Upload failed: ' + e.message);
      if (token) api('DELETE', '/api/shares/' + token).catch(function () {});
    }).then(function () {
      busy = false;
      renderQueue();
    });

    function uploadOne(f) {
      var name = f.webkitRelativePath || f.name;
      return post('/api/shares/' + token + '/files', null, {
        'X-Filename': encodeURIComponent(name),
        'X-Plain-Size': String(f.size)
      }).then(function (r) {
        var url = '/api/shares/' + token + '/files/' + r.index + '/append';
        if (!encrypt) {
          var before = done;
          return post(url, f, { 'Content-Type': 'application/octet-stream' }, function (n) {
            setProgress(before + n, total, 'Adding ' + name);
          }).then(function () { done = before + f.size; });
        }
        // Encrypted: encrypt 1 MiB chunks, send 8 at a time.
        var n = NepCrypto.chunkCount(f.size);
        var i = 0;
        function batch() {
          if (i >= n) return Promise.resolve();
          var parts = [];
          var plain = 0;
          var c = Promise.resolve();
          for (var j = 0; j < 8 && i < n; j++, i++) {
            (function (idx) {
              c = c.then(function () {
                return NepCrypto.encryptChunk(keyObj.key, f, idx).then(function (b) {
                  parts.push(b);
                  plain += Math.min(NepCrypto.CHUNK, f.size - idx * NepCrypto.CHUNK);
                });
              });
            })(i);
          }
          return c.then(function () {
            var before = done;
            return post(url, new Blob(parts), { 'Content-Type': 'application/octet-stream' }, function (sent) {
              setProgress(before + Math.min(plain, sent), total, 'Encrypting & adding ' + name);
            }).then(function () { done = before + plain; setProgress(done, total, 'Encrypting & adding ' + name); });
          }).then(batch);
        }
        return batch();
      });
    }
  });

  // ---------- sharing helpers ----------

  function copy(text, btn) {
    var ok = function () { if (btn) { var t = btn.textContent; btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = t; }, 1500); } };
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(ok, function () { prompt('Copy this link', text); });
    prompt('Copy this link', text);
  }

  function showQr(text) {
    var qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    $('qr-img').src = qr.createDataURL(8, 2);
    $('qr-text').textContent = text;
    $('qr-dialog').showModal();
  }

  // ---------- shares list ----------

  var lastShares = [];

  function loadShares() {
    return api('GET', '/api/shares').then(function (list) {
      lastShares = list;
      renderShares(list);
    }).catch(function () {});
  }

  function renderShares(list) {
    var box = $('shares');
    var open = {};
    box.querySelectorAll('details[open]').forEach(function (d) { open[d.dataset.token] = true; });
    box.innerHTML = '';
    if (!list.length) { box.appendChild(el('div', 'empty', 'Nothing shared yet.')); return; }
    list.forEach(function (s) {
      var row = el('div', 'row');
      var head = el('div', 'row-head');
      head.appendChild(el('div', 'row-title', s.name));
      head.appendChild(el('div', 'mono muted small-text', size(s.totalSize)));
      row.appendChild(head);
      row.appendChild(el('div', 'row-meta',
        s.files.length + ' file' + (s.files.length > 1 ? 's' : '') + ' · ' +
        s.downloads + (s.maxDownloads ? ' / ' + s.maxDownloads : '') + ' downloads · added ' + ago(s.created)));

      var tags = el('div', 'tags');
      if (s.expiresAt) tags.appendChild(el('span', 'tag', until(s.expiresAt)));
      if (s.password) tags.appendChild(el('span', 'tag', 'password'));
      if (s.encrypted) tags.appendChild(el('span', 'tag', 'encrypted'));
      if (s.kind === 'text') tags.appendChild(el('span', 'tag', 'text'));
      if (s.stripped) tags.appendChild(el('span', 'tag', 'photo info removed'));
      if (s.maxDownloads && s.downloads >= s.maxDownloads) tags.appendChild(el('span', 'tag warn', 'limit reached'));
      var missingKey = s.encrypted && !keys()[s.token];
      if (missingKey) tags.appendChild(el('span', 'tag warn', 'key not in this browser'));
      if (tags.children.length) row.appendChild(tags);

      var link = linkFor(s.token);
      row.appendChild(el('code', 'link-line', link));

      var actions = el('div', 'action-row');
      var c = el('button', 'btn btn-sm', 'Copy');
      c.onclick = function () { copy(link, c); };
      actions.appendChild(c);
      if (navigator.share) {
        var sh = el('button', 'btn btn-sm', 'Share');
        sh.onclick = function () { navigator.share({ title: s.name, url: link }).catch(function () {}); };
        actions.appendChild(sh);
      }
      var q = el('button', 'btn btn-sm', 'QR');
      q.onclick = function () { showQr(link); };
      actions.appendChild(q);
      var del = el('button', 'btn btn-sm btn-danger', 'Stop sharing');
      del.onclick = function () {
        if (!confirm('Stop sharing "' + s.name + '"? The link will stop working.')) return;
        api('DELETE', '/api/shares/' + s.token).then(function () { dropKey(s.token); loadShares(); });
      };
      actions.appendChild(del);
      row.appendChild(actions);

      var hashes = s.files.filter(function (f) { return f.sha256; });
      if (hashes.length && s.kind !== 'text') {
        var hd = el('details');
        hd.dataset.token = s.token + ':sha';
        if (open[s.token + ':sha']) hd.open = true;
        hd.style.marginTop = '10px';
        var hs = el('summary', 'small-text muted', 'SHA-256 checksums');
        hs.style.cursor = 'pointer';
        hd.appendChild(hs);
        var hl = el('ul', 'log');
        hashes.slice(0, 50).forEach(function (f) {
          var li = el('li');
          li.appendChild(el('span', '', f.name));
          var code = el('span', '', f.sha256);
          code.style.whiteSpace = 'normal';
          code.style.wordBreak = 'break-all';
          code.style.fontSize = '11px';
          li.appendChild(code);
          hl.appendChild(li);
        });
        hd.appendChild(hl);
        row.appendChild(hd);
      }

      if (s.log.length) {
        var d = el('details');
        d.dataset.token = s.token;
        if (open[s.token]) d.open = true;
        d.style.marginTop = '10px';
        var sum = el('summary', 'small-text muted', 'Recent downloads');
        sum.style.cursor = 'pointer';
        d.appendChild(sum);
        var ul = el('ul', 'log');
        s.log.forEach(function (l) {
          var li = el('li');
          li.appendChild(el('span', '', l.file + ' — ' + l.who + (l.country ? ' (' + l.country + ')' : '')));
          li.appendChild(el('span', '', (l.complete ? 'done ' : 'stopped at ' + Math.floor(l.bytes * 100 / Math.max(1, l.total)) + '% ') + ago(l.time)));
          ul.appendChild(li);
        });
        d.appendChild(ul);
        row.appendChild(d);
      }
      box.appendChild(row);
    });
  }

  // ---------- live downloads ----------

  function loadLive() {
    if (document.hidden) return;
    api('GET', '/api/live').then(function (list) {
      $('live-panel').hidden = !list.length;
      var box = $('live');
      box.innerHTML = '';
      list.forEach(function (d) {
        var it = el('div', 'live-item');
        var top = el('div', 'row-head');
        top.appendChild(el('span', '', d.file));
        top.appendChild(el('span', 'mono muted', size(d.speed) + '/s'));
        it.appendChild(top);
        it.appendChild(el('div', 'muted', d.share + ' · ' + d.who + (d.country ? ' (' + d.country + ')' : '') + ' · ' + size(d.sent) + ' of ' + size(d.total)));
        var tr = el('div', 'progress-track');
        var fill = el('div', 'progress-fill');
        fill.style.width = (d.total ? d.sent * 100 / d.total : 0).toFixed(1) + '%';
        tr.appendChild(fill);
        it.appendChild(tr);
        box.appendChild(it);
      });
    }).catch(function () {});
  }

  // ---------- notifications ----------

  function showNotify(st) {
    $('opt-notify').checked = !!st.notify;
    var how = {
      termux: 'Shown by Termux (needs the Termux:API app).',
      linux: 'Shown as a desktop notification.',
      macos: 'Shown as a macOS notification.',
      windows: 'Shown as a Windows notification.',
      custom: 'Sent with your NEP_NOTIFY_CMD.'
    }[st.notifyMethod];
    $('notify-info').textContent = 'When someone finishes a download or sends you a file. ' +
      (how || 'No notifier found on this device. On Android install Termux:API (F-Droid) and run "pkg install termux-api"; on Linux install notify-send.');
  }
  api('GET', '/api/settings').then(showNotify).catch(function () {});
  $('opt-notify').addEventListener('change', function () {
    api('POST', '/api/settings', { notify: $('opt-notify').checked }).then(showNotify).catch(function (e) { showError(e.message); });
  });
  $('notify-test').addEventListener('click', function () {
    api('POST', '/api/settings', { notify: true, test: true }).then(function (st) {
      showNotify(st);
      $('notify-test').textContent = 'Sent — check your notifications';
      setTimeout(function () { $('notify-test').textContent = 'Send a test notification'; }, 3000);
    }).catch(function (e) { showError(e.message); });
  });

  window.NepHost = { copy: copy, showQr: showQr, base: base, api: api, size: size, ago: ago, until: until, el: el };

  loadInfo().then(loadShares);
  setInterval(loadLive, 1000);
  setInterval(function () { if (!document.hidden && !busy) loadShares(); }, 5000);
  setInterval(loadInfo, 15000);
})();
