(function () {
  'use strict';

  var H = window.NepHost;
  var $ = function (id) { return document.getElementById(id); };
  var el = H.el;
  var size = H.size;

  function linkFor(t) { return H.base() + '/u/' + t; }

  function showError(msg) {
    $('in-error').hidden = !msg;
    $('in-error').textContent = msg || '';
  }

  $('in-create').addEventListener('click', function () {
    showError('');
    $('in-create').disabled = true;
    H.api('POST', '/api/inboxes', {
      name: $('in-name').value.trim(),
      password: $('in-pass').value,
      expiresIn: Number($('in-expire').value),
      maxSize: Number($('in-max').value)
    }).then(function (r) {
      $('in-name').value = '';
      $('in-pass').value = '';
      return load().then(function () { H.copy(linkFor(r.token)); });
    }).catch(function (e) { showError(e.message); }).then(function () { $('in-create').disabled = false; });
  });

  function act(token, id, what, btn) {
    btn.disabled = true;
    return H.api('POST', '/api/inbox/' + token + '/' + id + '/' + what).then(load).catch(function (e) {
      btn.disabled = false;
      showError(e.message);
    });
  }

  function itemRow(box, it) {
    var row = el('div', 'inbox-item');
    var grow = el('div', 'grow');
    grow.appendChild(el('div', 'name', it.name));
    var meta = size(it.size) + ' · ' + (it.from ? 'from ' + it.from + ' · ' : '') + it.who + (it.country ? ' (' + it.country + ')' : '') + ' · ' + H.ago(it.time);
    grow.appendChild(el('div', 'small-text muted', meta));
    if (it.status === 'accepted') grow.appendChild(el('div', 'small-text', 'Saved to ' + it.savedAs)).style.color = 'var(--ok)';
    if (it.status === 'rejected') grow.appendChild(el('div', 'small-text muted', 'Rejected and deleted'));
    if (it.sha256 && it.status === 'pending') {
      var sha = el('div', 'sha-line', 'SHA-256 ' + it.sha256.slice(0, 16) + '…' + it.sha256.slice(-8));
      sha.title = it.sha256;
      grow.appendChild(sha);
    }
    row.appendChild(grow);
    if (it.status === 'pending') {
      var url = '/api/inbox/' + box.token + '/' + it.id + '/file';
      var look = el('a', 'btn btn-sm', it.preview ? 'View' : 'Get');
      look.href = it.preview ? url + '?inline=1' : url;
      look.target = '_blank';
      look.rel = 'noopener';
      var ok = el('button', 'btn btn-sm btn-primary', 'Accept');
      ok.onclick = function () { act(box.token, it.id, 'accept', ok); };
      var no = el('button', 'btn btn-sm btn-danger', 'Reject');
      no.onclick = function () { if (confirm('Delete "' + it.name + '"?')) act(box.token, it.id, 'reject', no); };
      row.appendChild(look);
      row.appendChild(ok);
      row.appendChild(no);
    }
    return row;
  }

  var lastJson = '';
  function render(data) {
    var j = JSON.stringify(data) + H.base();
    if (j === lastJson) return;
    lastJson = j;
    $('in-dir').textContent = data.boxes.length ? 'Accepted files are saved to ' + data.receivedDir : '';
    var wrap = $('inboxes');
    wrap.innerHTML = '';
    if (!data.boxes.length) { wrap.appendChild(el('div', 'empty', 'No receive links yet.')); return; }
    data.boxes.forEach(function (b) {
      var row = el('div', 'row');
      var head = el('div', 'row-head');
      head.appendChild(el('div', 'row-title', b.name));
      var pending = b.items.filter(function (i) { return i.status === 'pending'; });
      head.appendChild(el('div', 'mono muted small-text', pending.length + ' waiting'));
      row.appendChild(head);
      var tags = el('div', 'tags');
      if (b.expired) tags.appendChild(el('span', 'tag warn', 'closed'));
      else if (b.expiresAt) tags.appendChild(el('span', 'tag', H.until(b.expiresAt).replace('expires', 'closes')));
      if (b.password) tags.appendChild(el('span', 'tag', 'password'));
      if (b.maxSize) tags.appendChild(el('span', 'tag', 'max ' + size(b.maxSize)));
      if (tags.children.length) row.appendChild(tags);

      var link = linkFor(b.token);
      if (!b.expired) {
        row.appendChild(el('code', 'link-line', link));
        var actions = el('div', 'action-row');
        var c = el('button', 'btn btn-sm', 'Copy');
        c.onclick = function () { H.copy(link, c); };
        actions.appendChild(c);
        if (navigator.share) {
          var sh = el('button', 'btn btn-sm', 'Share');
          sh.onclick = function () { navigator.share({ title: b.name, url: link }).catch(function () {}); };
          actions.appendChild(sh);
        }
        var q = el('button', 'btn btn-sm', 'QR');
        q.onclick = function () { H.showQr(link); };
        actions.appendChild(q);
        if (pending.length > 1) {
          var all = el('button', 'btn btn-sm', 'Accept all');
          all.onclick = function () {
            all.disabled = true;
            H.api('POST', '/api/inbox/accept-all', { token: b.token }).then(load).catch(function (e) { showError(e.message); all.disabled = false; });
          };
          actions.appendChild(all);
        }
        var del = el('button', 'btn btn-sm btn-danger', 'Close link');
        del.onclick = function () {
          if (!confirm('Close "' + b.name + '"? Nobody can send to it any more' + (pending.length ? ', and ' + pending.length + ' waiting file(s) will be deleted.' : '.'))) return;
          H.api('DELETE', '/api/inboxes/' + b.token).then(load);
        };
        actions.appendChild(del);
        row.appendChild(actions);
      }
      if (b.items.length) {
        var list = el('div');
        list.style.marginTop = '10px';
        b.items.slice(0, 40).forEach(function (it) { list.appendChild(itemRow(b, it)); });
        row.appendChild(list);
      }
      wrap.appendChild(row);
    });
  }

  function load() {
    return H.api('GET', '/api/inboxes').then(render).catch(function () {});
  }

  load();
  setInterval(function () { if (!document.hidden) load(); }, 4000);
})();
