(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var token = (location.pathname.match(/^\/u\/([0-9a-f]{32})/) || [])[1];
  var PIECE = 48 * 1024 * 1024; // stay well under Cloudflare's 100 MB per-request cap
  var meta = null;
  var queue = [];
  var busy = false;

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
  function show(id) { ['loading', 'error', 'lock', 'content'].forEach(function (x) { $(x).hidden = x !== id; }); }
  function fail(msg) { $('error-text').textContent = msg; show('error'); }

  function load() {
    if (!token) return fail('This link is not valid.');
    fetch('/api/drop/' + token, { credentials: 'same-origin' }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, j: j }; });
    }).then(function (res) {
      if (!res.ok) return fail(res.j.error || 'This link is invalid or expired.');
      meta = res.j;
      document.title = meta.name + ' · nepTransfer';
      if (meta.locked) { $('lock-title').textContent = meta.name; show('lock'); $('pw').focus(); return; }
      show('content');
      $('title').textContent = meta.name;
      var tags = $('tags');
      tags.innerHTML = '';
      if (meta.maxSize) tags.appendChild(el('span', 'tag', 'Up to ' + size(meta.maxSize) + ' per file'));
      if (meta.expiresAt) {
        var s = Math.round((Date.parse(meta.expiresAt) - Date.now()) / 1000);
        tags.appendChild(el('span', 'tag', 'Open for ' + (s < 3600 ? Math.max(1, Math.round(s / 60)) + ' min' : s < 86400 ? Math.round(s / 3600) + ' h' : Math.round(s / 86400) + ' days')));
      }
      try { $('from').value = localStorage.getItem('nepTransfer.from') || ''; } catch (e) { /* ignore */ }
    }).catch(function () { fail('Could not reach the receiver\'s device. It may be offline — try again later.'); });
  }

  $('lock').addEventListener('submit', function (e) {
    e.preventDefault();
    $('lock-error').hidden = true;
    fetch('/api/drop/' + token + '/unlock', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: $('pw').value })
    }).then(function (r) {
      return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Wrong password'); });
    }).then(load).catch(function (err) { $('lock-error').textContent = err.message; $('lock-error').hidden = false; });
  });

  // ---------- queue ----------

  function add(list) {
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var item = { file: f, state: 'ready', row: null };
      if (meta.maxSize && f.size > meta.maxSize) item.state = 'too big';
      queue.push(item);
      render(item);
    }
    update();
  }

  function render(item) {
    $('files').hidden = false;
    var row = el('div', 'file-row');
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'name', item.file.name));
    item.info = el('div', 'size');
    grow.appendChild(item.info);
    item.track = el('div', 'progress-track');
    item.fill = el('div', 'progress-fill');
    item.fill.style.width = '0%';
    item.track.appendChild(item.fill);
    item.track.hidden = true;
    grow.appendChild(item.track);
    row.appendChild(grow);
    item.row = row;
    $('files').appendChild(row);
    info(item);
  }

  function info(item, extra) {
    var t = size(item.file.size);
    if (item.state === 'too big') t += ' · too big (limit ' + size(meta.maxSize) + ')';
    else if (item.state === 'done') t += ' · sent ✓';
    else if (item.state === 'error') t += ' · ' + (extra || 'failed');
    else if (extra) t += ' · ' + extra;
    item.info.textContent = t;
    item.info.style.color = item.state === 'error' || item.state === 'too big' ? 'var(--err)' : item.state === 'done' ? 'var(--ok)' : '';
  }

  function update() {
    var ready = queue.filter(function (q) { return q.state === 'ready' || q.state === 'error'; });
    $('send').disabled = busy || !ready.length;
    $('send').textContent = busy ? 'Sending…' : ready.length ? 'Send ' + ready.length + ' file' + (ready.length > 1 ? 's' : '') : 'Send';
  }

  $('pick').addEventListener('change', function (e) { add(e.target.files); e.target.value = ''; });
  var drop = $('drop');
  ['dragenter', 'dragover'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files) add(e.dataTransfer.files); });

  // ---------- sending ----------

  function post(url, body, headers, onProgress) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', url);
      x.withCredentials = true;
      Object.keys(headers || {}).forEach(function (h) { x.setRequestHeader(h, headers[h]); });
      if (onProgress) x.upload.onprogress = function (e) { onProgress(e.loaded); };
      x.onload = function () {
        var j = {};
        try { j = JSON.parse(x.responseText); } catch (e) { /* ignore */ }
        if (x.status >= 200 && x.status < 300) resolve(j); else reject(new Error(j.error || ('HTTP ' + x.status)));
      };
      x.onerror = function () { reject(new Error('Connection lost')); };
      x.send(body);
    });
  }

  function sendOne(item) {
    var f = item.file;
    item.state = 'sending';
    item.track.hidden = false;
    var started = Date.now();
    return post('/api/drop/' + token + '/files', null, {
      'X-Filename': encodeURIComponent(f.name),
      'X-Size': String(f.size),
      'X-From': encodeURIComponent($('from').value.trim())
    }).then(function (r) {
      var offset = 0;
      function next() {
        if (offset >= f.size) return Promise.resolve();
        var end = Math.min(f.size, offset + PIECE);
        var before = offset;
        return post('/api/drop/' + token + '/files/' + r.id + '/append?key=' + r.key, f.slice(offset, end), { 'Content-Type': 'application/octet-stream' }, function (n) {
          var sent = before + n;
          item.fill.style.width = (sent * 100 / Math.max(1, f.size)).toFixed(1) + '%';
          info(item, size(sent) + ' · ' + size(sent * 1000 / Math.max(500, Date.now() - started)) + '/s');
        }).then(function () { offset = end; return next(); });
      }
      return next();
    }).then(function () {
      item.state = 'done';
      item.fill.style.width = '100%';
      item.track.hidden = true;
      info(item);
    }, function (e) {
      item.state = 'error';
      item.track.hidden = true;
      info(item, e.message);
    });
  }

  $('send').addEventListener('click', function () {
    if (busy) return;
    busy = true;
    $('send-error').hidden = true;
    try { localStorage.setItem('nepTransfer.from', $('from').value.trim()); } catch (e) { /* ignore */ }
    update();
    var list = queue.filter(function (q) { return q.state === 'ready' || q.state === 'error'; });
    var chain = Promise.resolve();
    list.forEach(function (item) { chain = chain.then(function () { return sendOne(item); }); });
    chain.then(function () {
      busy = false;
      update();
      var bad = list.filter(function (q) { return q.state === 'error'; }).length;
      if (bad) { $('send-error').textContent = bad + ' file' + (bad > 1 ? 's' : '') + ' failed. Tap Send to retry.'; $('send-error').hidden = false; }
    });
  });

  window.addEventListener('beforeunload', function (e) { if (busy) { e.preventDefault(); e.returnValue = ''; } });

  load();
})();
