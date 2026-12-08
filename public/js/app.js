'use strict';

(function () {
  'use strict';

  var ROOM_ID_RE = /^[0-9a-f]{32,128}$/;
  var SETTINGS_KEY = 'nepTransfer.iceSettings';
  var THEME_KEY = 'nepTransfer.theme';
  var DEVICE_NAME_KEY = 'nepTransfer.deviceName';
  var CHUNK_SIZE_KEY = 'nepTransfer.chunkSize';
  var HISTORY_KEY = 'nepTransfer.history';

  // On the host device (localhost) use the public tunnel address for links.
  var publicBase = '';
  function shareBase() {
    var h = window.location.hostname;
    if (publicBase && (h === 'localhost' || h === '127.0.0.1' || h === '::1')) return publicBase;
    return window.location.origin;
  }
  function refreshPublicBase() {
    if (!window.fetch) return;
    fetch('/api/info', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; })
      .then(function (j) { publicBase = (j.publicUrl || '').replace(/\/+$/, ''); }).catch(function () {});
  }
  refreshPublicBase();
  setInterval(refreshPublicBase, 15000);

  var root = document.documentElement;
  var themeToggle = document.getElementById('theme-toggle');
  var toggleDashboardBtn = document.getElementById('toggle-dashboard-btn');
  var installPwaBtn = document.getElementById('install-pwa-btn');
  var settingsInstallPwaBtn = document.getElementById('settings-install-pwa-btn');
  var pwaStatusText = document.getElementById('pwa-status-text');
  var statusPill = document.getElementById('conn-status');
  var statusText = document.getElementById('conn-status-text');
  var wsStatusPill = document.getElementById('ws-status');
  var wsStatusText = document.getElementById('ws-status-text');
  var homeRoomSummary = document.getElementById('home-room-summary');
  var homeP2pSummary = document.getElementById('home-p2p-summary');
  var homeTransferSummary = document.getElementById('home-transfer-summary');
  var homeHistorySummary = document.getElementById('home-history-summary');

  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  var views = Array.prototype.slice.call(document.querySelectorAll('.view'));
  var gotoButtons = Array.prototype.slice.call(document.querySelectorAll('[data-goto]'));

  var sendDeviceInput = document.getElementById('device-name-input');
  var receiveDeviceInput = document.getElementById('receive-device-name-input');
  var settingsDeviceInput = document.getElementById('settings-device-name');
  var settingsThemeSelect = document.getElementById('settings-theme-select');
  var chunkSizeSelect = document.getElementById('chunk-size-select');

  var fileInput = document.getElementById('file-input');
  var selectedFilesList = document.getElementById('selected-files');

  var createRoomBtn = document.getElementById('create-room-btn');
  var sendFilesBtn = document.getElementById('send-files-btn');
  var leaveSendRoomBtn = document.getElementById('leave-send-room-btn');
  var sendErrorEl = document.getElementById('send-error');
  var shareBox = document.getElementById('share-box');
  var shareLinkInput = document.getElementById('share-link-input');
  var copyLinkBtn = document.getElementById('copy-link-btn');
  var copyFeedback = document.getElementById('copy-feedback');
  var sendRoomStatus = document.getElementById('send-room-status');
  var sendStatusText = document.getElementById('send-status-text');
  var sendExpiryText = document.getElementById('send-expiry-text');
  var sendPeersList = document.getElementById('send-peers-list');
  var sendP2pState = document.getElementById('send-p2p-state');
  var sendDcState = document.getElementById('send-dc-state');
  var sendRouteText = document.getElementById('send-route-text');
  var sendPingBtn = document.getElementById('send-ping-btn');
  var sendRestartIceBtn = document.getElementById('send-restart-ice-btn');

  var sendTransferBox = document.getElementById('send-transfer-box');
  var sendTransferStatus = document.getElementById('send-transfer-status');
  var sendProgressFill = document.getElementById('send-progress-fill');
  var sendTransferMetrics = document.getElementById('send-transfer-metrics');
  var sendPauseBtn = document.getElementById('send-pause-btn');
  var sendResumeBtn = document.getElementById('send-resume-btn');
  var sendCancelBtn = document.getElementById('send-cancel-btn');

  var joinLinkInput = document.getElementById('join-link-input');
  var joinRoomBtn = document.getElementById('join-room-btn');
  var leaveReceiveRoomBtn = document.getElementById('leave-receive-room-btn');
  var receiveErrorEl = document.getElementById('receive-error');
  var receiveRoomStatus = document.getElementById('receive-room-status');
  var receiveStatusText = document.getElementById('receive-status-text');
  var receiveExpiryText = document.getElementById('receive-expiry-text');
  var receivePeersList = document.getElementById('receive-peers-list');
  var receiveP2pState = document.getElementById('receive-p2p-state');
  var receiveDcState = document.getElementById('receive-dc-state');
  var receiveRouteText = document.getElementById('receive-route-text');
  var receivePingBtn = document.getElementById('receive-ping-btn');
  var receiveRestartIceBtn = document.getElementById('receive-restart-ice-btn');

  var incomingOfferBox = document.getElementById('incoming-offer-box');
  var incomingFilesList = document.getElementById('incoming-files-list');
  var acceptTransferBtn = document.getElementById('accept-transfer-btn');
  var rejectTransferBtn = document.getElementById('reject-transfer-btn');
  var receiveMemoryNote = document.getElementById('receive-memory-note');

  var receiveTransferBox = document.getElementById('receive-transfer-box');
  var receiveTransferStatus = document.getElementById('receive-transfer-status');
  var receiveProgressFill = document.getElementById('receive-progress-fill');
  var receiveTransferMetrics = document.getElementById('receive-transfer-metrics');
  var receivePauseBtn = document.getElementById('receive-pause-btn');
  var receiveResumeBtn = document.getElementById('receive-resume-btn');
  var receiveCancelBtn = document.getElementById('receive-cancel-btn');

  var receivedDownloadsBox = document.getElementById('received-downloads-box');
  var receivedDownloadsList = document.getElementById('received-downloads-list');

  var historyList = document.getElementById('history-list');
  var clearHistoryBtn = document.getElementById('clear-history-btn');
  var settingsClearHistoryBtn = document.getElementById('settings-clear-history-btn');
  var activityList = document.getElementById('activity-list');
  var clearActivityBtn = document.getElementById('clear-activity-btn');

  var stunUrlsInput = document.getElementById('stun-urls-input');
  var turnUrlInput = document.getElementById('turn-url-input');
  var turnUsernameInput = document.getElementById('turn-username-input');
  var turnCredentialInput = document.getElementById('turn-credential-input');
  var icePolicySelect = document.getElementById('ice-policy-select');
  var saveSettingsBtn = document.getElementById('save-settings-btn');
  var resetSettingsBtn = document.getElementById('reset-settings-btn');
  var settingsErrorEl = document.getElementById('settings-error');
  var settingsSavedEl = document.getElementById('settings-saved');
  var storageInfoText = document.getElementById('storage-info-text');

  var state = {
    ws: null,
    wsReady: false,
    reconnectTimer: null,
    pingTimer: null,
    role: null,
    roomId: null,
    peerId: null,
    expiresAt: null,
    peers: [],
    pendingRoomToJoin: null,
    hasActivity: false,
    autoOfferedForChannel: false,
    downloadUrls: [],
    p2p: {
      remotePeerId: null,
      remoteDeviceName: '',
      connectionState: 'idle',
      iceConnectionState: 'new',
      dataChannelState: 'closed',
      route: 'unknown',
      routeLabel: 'Not connected',
      lastRttMs: null
    },
    deferredInstallPrompt: null,
    transfer: {
      status: 'idle',
      direction: null,
      transferId: null,
      files: [],
      currentFileIndex: -1,
      currentFileName: '',
      transferredBytes: 0,
      totalBytes: 0,
      speedBps: 0,
      message: 'No active transfer.'
    }
  };

  function safeStorageGet(key) {
    try { return window.localStorage.getItem(key) || ''; } catch (err) { return ''; }
  }

  function safeStorageSet(key, val) {
    try { window.localStorage.setItem(key, val); } catch (err) { /* ignore */ }
  }

  function getDefaultIceSettings() {
    var defaults = window.NepWebRTC ? window.NepWebRTC.DEFAULT_STUN_URLS : ['stun:stun.l.google.com:19302'];
    return {
      stunUrls: defaults.join('\n'),
      turnUrl: '',
      turnUsername: '',
      turnCredential: '',
      iceTransportPolicy: 'all'
    };
  }

  function loadIceSettings() {
    var base = getDefaultIceSettings();
    var raw = safeStorageGet(SETTINGS_KEY);
    if (!raw) return base;
    try {
      var parsed = JSON.parse(raw);
      return {
        stunUrls: typeof parsed.stunUrls === 'string' ? parsed.stunUrls : base.stunUrls,
        turnUrl: typeof parsed.turnUrl === 'string' ? parsed.turnUrl : '',
        turnUsername: typeof parsed.turnUsername === 'string' ? parsed.turnUsername : '',
        turnCredential: typeof parsed.turnCredential === 'string' ? parsed.turnCredential : '',
        iceTransportPolicy: parsed.iceTransportPolicy === 'relay' ? 'relay' : 'all'
      };
    } catch (err) {
      return base;
    }
  }

  function getChunkSize() {
    var saved = safeStorageGet(CHUNK_SIZE_KEY);
    return window.NepTransfer ? window.NepTransfer.clampChunkSize(saved) : 65536;
  }

  function loadHistory() {
    var raw = safeStorageGet(HISTORY_KEY);
    if (!raw) return [];
    try {
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (err) {
      return [];
    }
  }

  function saveHistoryEntry(entry) {
    var items = loadHistory();
    items.unshift(entry);
    if (items.length > 50) items = items.slice(0, 50);
    safeStorageSet(HISTORY_KEY, JSON.stringify(items));
    renderHistory();
  }

  function clearHistory() {
    safeStorageSet(HISTORY_KEY, '[]');
    renderHistory();
  }

  function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var value = bytes;
    var i = 0;
    while (value >= 1024 && i < units.length - 1) {
      value = value / 1024;
      i++;
    }
    var digits = value >= 100 ? 0 : 1;
    return value.toFixed(digits) + ' ' + units[i];
  }

  function renderHistory() {
    var items = loadHistory();
    if (homeHistorySummary) {
      homeHistorySummary.textContent = items.length > 0
        ? items.length + ' local transfer record(s).'
        : 'No completed transfers yet.';
    }
    if (!historyList) return;
    historyList.innerHTML = '';
    if (items.length === 0) {
      var empty = document.createElement('li');
      empty.className = 'muted';
      empty.textContent = 'No transfer history yet.';
      historyList.appendChild(empty);
      return;
    }
    items.forEach(function (entry) {
      var li = document.createElement('li');
      var names = (entry.files || []).map(function (f) { return f.name; }).join(', ') || 'Unknown';
      var verified = (entry.files || []).some(function (f) { return f.sha256Verified; });
      var timeStr = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : '';
      var dirLabel = entry.direction === 'send' ? 'Sent' : 'Received';
      li.textContent = dirLabel + ' [' + entry.status + (verified ? ' · SHA-256 ok' : '') + '] ' +
        names + ' (' + formatBytes(entry.totalBytes || 0) + ') — ' + timeStr;
      historyList.appendChild(li);
    });
  }

  if (clearHistoryBtn) clearHistoryBtn.addEventListener('click', clearHistory);
  if (settingsClearHistoryBtn) settingsClearHistoryBtn.addEventListener('click', clearHistory);

  function populateSettingsForm(settings) {
    if (stunUrlsInput) stunUrlsInput.value = settings.stunUrls;
    if (turnUrlInput) turnUrlInput.value = settings.turnUrl;
    if (turnUsernameInput) turnUsernameInput.value = settings.turnUsername;
    if (turnCredentialInput) turnCredentialInput.value = settings.turnCredential;
    if (icePolicySelect) icePolicySelect.value = settings.iceTransportPolicy;
    if (chunkSizeSelect) chunkSizeSelect.value = String(getChunkSize());
  }

  function applyTheme(theme) {
    var next = theme === 'light' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    safeStorageSet(THEME_KEY, next);
    if (themeToggle) themeToggle.textContent = next === 'light' ? 'Dark theme' : 'Light theme';
    if (settingsThemeSelect) settingsThemeSelect.value = next;
  }

  applyTheme(safeStorageGet(THEME_KEY) || 'dark');

  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      applyTheme(root.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
    });
  }
  if (settingsThemeSelect) {
    settingsThemeSelect.addEventListener('change', function () {
      applyTheme(settingsThemeSelect.value);
    });
  }
  if (chunkSizeSelect) {
    chunkSizeSelect.addEventListener('change', function () {
      safeStorageSet(CHUNK_SIZE_KEY, chunkSizeSelect.value);
    });
  }

  function showView(name) {
    tabs.forEach(function (tab) {
      tab.classList.toggle('active', tab.getAttribute('data-view') === name);
    });
    views.forEach(function (view) {
      view.classList.toggle('active', view.id === 'view-' + name);
    });
  }

  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      showView(tab.getAttribute('data-view'));
    });
  });

  gotoButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      showView(btn.getAttribute('data-goto'));
    });
  });

  if (toggleDashboardBtn) {
    toggleDashboardBtn.addEventListener('click', function () {
      var inShareMode = document.body.classList.contains('share-mode');
      if (inShareMode) {
        document.body.classList.remove('share-mode');
        toggleDashboardBtn.textContent = 'Compact view';
      } else {
        document.body.classList.add('share-mode');
        showView('receive');
        toggleDashboardBtn.textContent = 'Full dashboard';
      }
    });
  }

  function syncDeviceNames(source) {
    var val = source.value.slice(0, 40);
    safeStorageSet(DEVICE_NAME_KEY, val);
    [sendDeviceInput, receiveDeviceInput, settingsDeviceInput].forEach(function (el) {
      if (el && el !== source) el.value = val;
    });
  }

  var savedName = safeStorageGet(DEVICE_NAME_KEY);
  [sendDeviceInput, receiveDeviceInput, settingsDeviceInput].forEach(function (el) {
    if (!el) return;
    el.value = savedName;
    el.addEventListener('input', function () { syncDeviceNames(el); });
  });

  function getDeviceName() {
    var input = sendDeviceInput || receiveDeviceInput || settingsDeviceInput;
    return input ? input.value.trim().slice(0, 40) : '';
  }

  function addActivity(text) {
    if (!activityList) return;
    if (!state.hasActivity) {
      activityList.innerHTML = '';
      state.hasActivity = true;
    }
    var li = document.createElement('li');
    li.textContent = '[' + new Date().toLocaleTimeString() + '] ' + text;
    activityList.insertBefore(li, activityList.firstChild);
    while (activityList.children.length > 40) {
      activityList.removeChild(activityList.lastChild);
    }
  }

  if (clearActivityBtn) {
    clearActivityBtn.addEventListener('click', function () {
      state.hasActivity = false;
      if (activityList) activityList.innerHTML = '<li class="muted">No session events yet.</li>';
    });
  }

  function setConnection(ok, message) {
    if (statusPill) {
      statusPill.setAttribute('data-state', ok ? 'online' : 'offline');
      statusPill.textContent = message;
    }
    if (statusText) statusText.textContent = message;
  }

  function setWsStatus(stateName, message) {
    if (wsStatusPill) {
      wsStatusPill.setAttribute('data-state', stateName);
      wsStatusPill.textContent = message;
    }
    if (wsStatusText) wsStatusText.textContent = message;
  }

  function checkConnection() {
    if (typeof fetch !== 'function') {
      setConnection(false, 'Fetch not supported');
      return;
    }
    fetch('/health')
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function () { setConnection(true, 'Server online'); })
      .catch(function () { setConnection(false, 'Server offline'); });
  }

  function checkStorageQuota() {
    if (!storageInfoText) return;
    if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
      storageInfoText.textContent = 'Storage quota estimate is unavailable in this browser.';
      return;
    }
    navigator.storage.estimate().then(function (est) {
      var usage = typeof est.usage === 'number' ? formatBytes(est.usage) : 'unknown';
      var quota = typeof est.quota === 'number' ? formatBytes(est.quota) : 'unknown';
      storageInfoText.textContent = 'Estimated browser storage: ' + usage + ' used of ' + quota + ' available.';
    }).catch(function () {
      storageInfoText.textContent = 'Could not read storage quota in this browser.';
    });
  }

  function showNotice(target, message) {
    if (!target) return;
    if (!message) {
      target.hidden = true;
      target.textContent = '';
      return;
    }
    target.textContent = message;
    target.hidden = false;
  }

  function formatExpiry(expiresAt) {
    if (!expiresAt) return '';
    var remainingMs = Math.max(0, expiresAt - Date.now());
    var mins = Math.ceil(remainingMs / 60000);
    return 'Session expires after ~' + mins + ' min of inactivity.';
  }

  function renderPeersList(listEl, peers, emptyText) {
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!peers || peers.length === 0) {
      var empty = document.createElement('li');
      empty.className = 'muted';
      empty.textContent = emptyText;
      listEl.appendChild(empty);
      return;
    }
    peers.forEach(function (peer) {
      var li = document.createElement('li');
      var name = peer.deviceName || (state.p2p.remotePeerId === peer.peerId ? state.p2p.remoteDeviceName : '');
      li.textContent = name ? name + ' (' + peer.peerId.slice(0, 8) + '…)' : 'Peer ' + peer.peerId.slice(0, 8) + '…';
      listEl.appendChild(li);
    });
  }

  function renderP2pWidgets(p2pStateEl, dcStateEl, routeEl, pingBtn, restartBtn) {
    var p2p = state.p2p;
    if (p2pStateEl) {
      p2pStateEl.textContent = p2p.connectionState;
      p2pStateEl.setAttribute('data-state', p2p.connectionState);
    }
    if (dcStateEl) {
      dcStateEl.textContent = p2p.dataChannelState;
      dcStateEl.setAttribute('data-state', p2p.dataChannelState);
    }
    if (routeEl) {
      var rttSuffix = typeof p2p.lastRttMs === 'number' ? ' — RTT ' + p2p.lastRttMs + ' ms' : '';
      routeEl.textContent = 'Route: ' + p2p.routeLabel + rttSuffix;
    }
    if (pingBtn) pingBtn.hidden = p2p.dataChannelState !== 'open';
    if (restartBtn) {
      restartBtn.hidden = !(p2p.remotePeerId && (p2p.connectionState === 'failed' || p2p.connectionState === 'disconnected'));
    }
  }

  function renderTransferBox(boxEl, statusEl, fillEl, metricsEl, pauseBtn, resumeBtn, cancelBtn, direction) {
    var t = state.transfer;
    var active = t.direction === direction && t.status !== 'idle' && t.status !== 'pending-accept';
    if (!boxEl) return;
    boxEl.hidden = !active;
    if (!active) return;

    var total = t.totalBytes || 0;
    var pct = total > 0 ? Math.min(100, Math.round((t.transferredBytes / total) * 100)) : (t.status === 'completed' ? 100 : 0);
    if (statusEl) {
      statusEl.textContent = t.currentFileName && (t.status === 'sending' || t.status === 'receiving')
        ? t.message + ' (' + t.currentFileName + ')'
        : t.message;
    }
    if (fillEl) fillEl.style.width = pct + '%';
    if (metricsEl) {
      var speedStr = t.speedBps > 0 ? formatBytes(t.speedBps) + '/s' : '0 B/s';
      metricsEl.textContent = pct + '% — ' + formatBytes(t.transferredBytes) + ' / ' + formatBytes(total) + ' — ' + speedStr;
    }
    var isRunning = t.status === 'sending' || t.status === 'receiving';
    var isPaused = t.status === 'paused';
    var canCancel = isRunning || isPaused || t.status === 'waiting-accept';
    if (pauseBtn) pauseBtn.hidden = !isRunning;
    if (resumeBtn) resumeBtn.hidden = !isPaused;
    if (cancelBtn) cancelBtn.hidden = !canCancel;
  }

  function renderIncomingOffer() {
    var t = state.transfer;
    var showOffer = t.direction === 'receive' && t.status === 'pending-accept';
    if (!incomingOfferBox) return;
    incomingOfferBox.hidden = !showOffer;
    if (!showOffer) return;

    if (incomingFilesList) {
      incomingFilesList.innerHTML = '';
      t.files.forEach(function (f) {
        var li = document.createElement('li');
        li.className = 'download-chip';
        var icon = document.createElement('span');
        icon.className = 'dl-icon';
        icon.textContent = '⬇';
        var label = document.createElement('span');
        label.textContent = f.name + ' (' + formatBytes(f.size) + ')';
        li.appendChild(icon);
        li.appendChild(label);
        incomingFilesList.appendChild(li);
      });
    }
    if (receiveMemoryNote) {
      var canStream = t.files.length === 1 && typeof window.showSaveFilePicker === 'function';
      receiveMemoryNote.textContent = canStream
        ? 'Your browser supports saving directly to disk.'
        : 'Files are buffered in browser memory until verified, then downloaded (large files depend on device RAM).';
    }
  }

  function addReceivedDownloadLink(info) {
    if (!receivedDownloadsBox || !receivedDownloadsList) return;
    receivedDownloadsBox.hidden = false;

    var li = document.createElement('li');
    if (info.blob) {
      var url = URL.createObjectURL(info.blob);
      state.downloadUrls.push(url);
      var a = document.createElement('a');
      a.className = 'download-chip';
      a.href = url;
      a.download = info.name;

      var icon = document.createElement('span');
      icon.className = 'dl-icon';
      icon.textContent = '⬇';
      var text = document.createElement('span');
      text.textContent = info.name + ' (' + formatBytes(info.size) + ') · SHA-256 verified';
      a.appendChild(icon);
      a.appendChild(text);
      li.appendChild(a);
      receivedDownloadsList.appendChild(li);

      // Trigger download right away while keeping the clickable download icon + filename chip visible.
      a.click();
    } else {
      var div = document.createElement('div');
      div.className = 'download-chip';
      div.textContent = '✓ ' + info.name + ' (' + formatBytes(info.size) + ') saved to disk · SHA-256 verified';
      li.appendChild(div);
      receivedDownloadsList.appendChild(li);
    }
  }

  function revokeDownloadUrls() {
    state.downloadUrls.forEach(function (u) {
      try { URL.revokeObjectURL(u); } catch (err) { /* ignore */ }
    });
    state.downloadUrls = [];
    if (receivedDownloadsList) receivedDownloadsList.innerHTML = '';
    if (receivedDownloadsBox) receivedDownloadsBox.hidden = true;
  }

  function renderRoomState() {
    var inSend = state.role === 'send' && state.roomId;
    var inReceive = state.role === 'receive' && state.roomId;
    var selectedCount = fileInput && fileInput.files ? fileInput.files.length : 0;

    if (shareBox) shareBox.hidden = !inSend;
    if (sendRoomStatus) sendRoomStatus.hidden = !inSend;
    if (leaveSendRoomBtn) leaveSendRoomBtn.hidden = !inSend;
    if (createRoomBtn) {
      createRoomBtn.textContent = inSend ? 'New sharing link' : 'Create sharing link';
      createRoomBtn.disabled = !state.wsReady;
    }
    if (sendFilesBtn) {
      sendFilesBtn.hidden = !(inSend && state.p2p.dataChannelState === 'open');
      sendFilesBtn.disabled = selectedCount === 0 || state.transfer.status === 'sending' || state.transfer.status === 'waiting-accept';
    }

    if (inSend) {
      var shareUrl = shareBase() + '/?room=' + encodeURIComponent(state.roomId);
      if (shareLinkInput) shareLinkInput.value = shareUrl;
      if (sendStatusText) {
        if (state.p2p.dataChannelState === 'open') {
          sendStatusText.textContent = selectedCount > 0
            ? 'P2P connected. Ready to transfer.'
            : 'P2P connected. Pick files to send.';
        } else if (state.peers.length > 0) {
          sendStatusText.textContent = 'Peer joined (' + state.peers.length + '). Negotiating WebRTC…';
        } else {
          sendStatusText.textContent = 'Waiting for recipient to open link…';
        }
      }
      if (sendExpiryText) sendExpiryText.textContent = formatExpiry(state.expiresAt);
      renderPeersList(sendPeersList, state.peers, 'No peers connected yet.');
      renderP2pWidgets(sendP2pState, sendDcState, sendRouteText, sendPingBtn, sendRestartIceBtn);
      renderTransferBox(sendTransferBox, sendTransferStatus, sendProgressFill, sendTransferMetrics, sendPauseBtn, sendResumeBtn, sendCancelBtn, 'send');
    }

    if (receiveRoomStatus) receiveRoomStatus.hidden = !inReceive;
    if (leaveReceiveRoomBtn) leaveReceiveRoomBtn.hidden = !inReceive;
    if (joinRoomBtn) joinRoomBtn.disabled = !state.wsReady;

    if (inReceive) {
      if (receiveStatusText) {
        if (state.p2p.dataChannelState === 'open') {
          receiveStatusText.textContent = state.transfer.status === 'idle'
            ? 'Connected to sender. Waiting for file list…'
            : 'Connected to sender.';
        } else if (state.peers.length > 0) {
          receiveStatusText.textContent = 'Connected to room. Opening P2P link…';
        } else {
          receiveStatusText.textContent = 'Joined room. Waiting for sender…';
        }
      }
      if (receiveExpiryText) receiveExpiryText.textContent = formatExpiry(state.expiresAt);
      renderPeersList(receivePeersList, state.peers, 'No other peers currently in this room.');
      renderP2pWidgets(receiveP2pState, receiveDcState, receiveRouteText, receivePingBtn, receiveRestartIceBtn);
      renderIncomingOffer();
      renderTransferBox(receiveTransferBox, receiveTransferStatus, receiveProgressFill, receiveTransferMetrics, receivePauseBtn, receiveResumeBtn, receiveCancelBtn, 'receive');
    }

    if (homeRoomSummary) {
      if (inSend) {
        homeRoomSummary.textContent = 'Sender room active (' + state.peers.length + ' peer(s) in room).';
      } else if (inReceive) {
        homeRoomSummary.textContent = 'Joined room ' + state.roomId.slice(0, 8) + '… (' + state.peers.length + ' peer(s) in room).';
      } else {
        homeRoomSummary.textContent = 'No active room. Create or join a sharing link to connect peers.';
      }
    }
    if (homeP2pSummary) {
      homeP2pSummary.textContent = 'WebRTC: ' + state.p2p.connectionState + ' | DataChannel: ' + state.p2p.dataChannelState + ' | ' + state.p2p.routeLabel;
    }
    if (homeTransferSummary) {
      homeTransferSummary.textContent = 'Transfer: ' + state.transfer.status +
        (state.transfer.totalBytes ? ' (' + formatBytes(state.transfer.transferredBytes) + ' / ' + formatBytes(state.transfer.totalBytes) + ')' : '');
    }
  }

  function extractRoomId(input) {
    if (typeof input !== 'string') return null;
    var trimmed = input.trim();
    if (!trimmed) return null;
    if (ROOM_ID_RE.test(trimmed)) return trimmed;
    try {
      var parsed = new URL(trimmed, window.location.origin);
      var room = parsed.searchParams.get('room');
      if (room && ROOM_ID_RE.test(room)) return room;
    } catch (err) {
      return null;
    }
    return null;
  }

  function sendWs(payload) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
    state.ws.send(JSON.stringify(payload));
    return true;
  }

  var transferManager;
  var peerManager = window.NepWebRTC.createPeerManager({
    sendSignal: function (targetPeerId, data) {
      sendWs({ type: 'signal', to: targetPeerId, data: data });
    },
    getSettings: loadIceSettings,
    getDeviceName: getDeviceName,
    onStateChange: function (p2pState) {
      state.p2p = p2pState;
      renderRoomState();
    },
    onChannelOpen: function () {
      state.autoOfferedForChannel = false;
      if (state.role === 'send' && fileInput && fileInput.files && fileInput.files.length > 0) {
        state.autoOfferedForChannel = true;
        var res = transferManager.offerFiles(fileInput.files);
        if (res && res.error) showNotice(sendErrorEl, res.error);
      }
      renderRoomState();
    },
    onChannelClose: function () {
      state.autoOfferedForChannel = false;
      transferManager.handleChannelClosed();
      renderRoomState();
    },
    onControlMessage: function (msg) {
      transferManager.handleControlMessage(msg);
    },
    onBinaryMessage: function (buf) {
      transferManager.handleBinaryChunk(buf);
    },
    onLog: addActivity
  });

  transferManager = window.NepTransfer.createTransferManager({
    getDataChannel: function () { return peerManager.getDataChannel(); },
    sendControl: function (payload) { return peerManager.sendControl(payload); },
    getChunkSize: getChunkSize,
    onStateChange: function (snapshot) {
      state.transfer = snapshot;
      renderRoomState();
    },
    onIncomingOffer: function () {
      renderRoomState();
    },
    onFileReady: function (fileInfo) {
      addReceivedDownloadLink(fileInfo);
    },
    onHistoryEntry: function (entry) {
      saveHistoryEntry(entry);
    },
    onLog: addActivity
  });

  if (fileInput) {
    fileInput.addEventListener('change', function () {
      if (!selectedFilesList) return;
      selectedFilesList.innerHTML = '';
      var files = fileInput.files || [];
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        var li = document.createElement('li');
        li.textContent = file.name + ' — ' + formatBytes(file.size) + ' — ' + (file.type || 'binary');
        selectedFilesList.appendChild(li);
      }
      renderRoomState();
    });
  }

  function clearSessionState() {
    transferManager.handleChannelClosed();
    peerManager.disconnect();
    state.role = null;
    state.roomId = null;
    state.peerId = null;
    state.expiresAt = null;
    state.peers = [];
    state.autoOfferedForChannel = false;
    revokeDownloadUrls();
    renderRoomState();
  }

  function handleSignalingMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'roomCreated':
        peerManager.disconnect();
        state.role = 'send';
        state.roomId = msg.room;
        state.peerId = msg.peerId;
        state.expiresAt = msg.expiresAt || null;
        state.peers = [];
        showNotice(sendErrorEl, '');
        if (copyFeedback) copyFeedback.textContent = '';
        addActivity('Created room ' + msg.room.slice(0, 8) + '…');
        renderRoomState();
        break;

      case 'joined':
        peerManager.disconnect();
        state.role = 'receive';
        state.roomId = msg.room;
        state.peerId = msg.peerId;
        state.expiresAt = msg.expiresAt || null;
        state.peers = Array.isArray(msg.peers) ? msg.peers : [];
        showNotice(receiveErrorEl, '');
        addActivity('Joined room ' + msg.room.slice(0, 8) + '…');
        if (state.peers.length > 0) {
          peerManager.connectToPeer(state.peers[0].peerId, state.peerId, false);
        }
        renderRoomState();
        break;

      case 'peerJoined':
        if (msg.peer && msg.peer.peerId) {
          var exists = state.peers.some(function (p) { return p.peerId === msg.peer.peerId; });
          if (!exists) state.peers.push(msg.peer);
          addActivity('Peer joined (' + (msg.peer.deviceName || msg.peer.peerId.slice(0, 8) + '…') + ')');
          if (!peerManager.getRemotePeerId()) {
            peerManager.connectToPeer(msg.peer.peerId, state.peerId, state.role === 'send');
          }
          renderRoomState();
        }
        break;

      case 'peerLeft':
        state.peers = state.peers.filter(function (p) { return p.peerId !== msg.peerId; });
        addActivity('Peer left (' + String(msg.peerId || '').slice(0, 8) + '…)');
        if (peerManager.getRemotePeerId() === msg.peerId) {
          transferManager.handleChannelClosed();
          peerManager.disconnect();
        }
        renderRoomState();
        break;

      case 'signal':
        if (msg.from && msg.data) peerManager.handleSignal(msg.from, state.peerId, msg.data);
        break;

      case 'left':
        addActivity('Left room');
        clearSessionState();
        break;

      case 'roomExpired':
        addActivity('Room expired due to inactivity');
        if (state.role === 'send') {
          showNotice(sendErrorEl, 'Sharing link expired due to inactivity. Create a new link.');
        } else if (state.role === 'receive') {
          showNotice(receiveErrorEl, 'This sharing session expired.');
        }
        clearSessionState();
        break;

      case 'error':
        addActivity('Signalling error: ' + (msg.error || 'Unknown error'));
        if (state.role === 'send') showNotice(sendErrorEl, msg.error || 'Signalling error');
        else showNotice(receiveErrorEl, msg.error || 'Signalling error');
        break;

      default:
        break;
    }
  }

  function connectWebSocket() {
    if (typeof WebSocket !== 'function') {
      setWsStatus('offline', 'WebSocket unsupported');
      return;
    }
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    var proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var wsUrl = proto + '//' + window.location.host + '/ws';
    setWsStatus('connecting', 'Signalling connecting…');

    var ws = new WebSocket(wsUrl);
    state.ws = ws;

    ws.addEventListener('open', function () {
      state.wsReady = true;
      setWsStatus('online', 'Signalling connected');
      renderRoomState();
      addActivity('Connected to signalling server');

      if (state.pingTimer) clearInterval(state.pingTimer);
      state.pingTimer = setInterval(function () { sendWs({ type: 'ping' }); }, 25000);

      if (state.pendingRoomToJoin) {
        var roomToJoin = state.pendingRoomToJoin;
        state.pendingRoomToJoin = null;
        state.role = 'receive';
        sendWs({ type: 'join', room: roomToJoin, deviceName: getDeviceName() });
      }
    });

    ws.addEventListener('message', function (event) {
      try { handleSignalingMessage(JSON.parse(event.data)); } catch (err) { /* ignore */ }
    });

    ws.addEventListener('close', function () {
      state.wsReady = false;
      state.ws = null;
      if (state.pingTimer) {
        clearInterval(state.pingTimer);
        state.pingTimer = null;
      }
      setWsStatus('offline', 'Signalling disconnected');
      if (state.roomId) {
        addActivity('Signalling connection closed');
        clearSessionState();
      }
      if (!state.reconnectTimer) {
        state.reconnectTimer = setTimeout(function () {
          state.reconnectTimer = null;
          connectWebSocket();
        }, 3000);
      }
      renderRoomState();
    });
  }

  if (createRoomBtn) {
    createRoomBtn.addEventListener('click', function () {
      showNotice(sendErrorEl, '');
      if (!state.wsReady) {
        showNotice(sendErrorEl, 'Signalling server is not connected yet.');
        return;
      }
      state.role = 'send';
      sendWs({ type: 'createRoom', deviceName: getDeviceName() });
    });
  }

  if (sendFilesBtn) {
    sendFilesBtn.addEventListener('click', function () {
      showNotice(sendErrorEl, '');
      var res = transferManager.offerFiles(fileInput ? fileInput.files : []);
      if (res && res.error) showNotice(sendErrorEl, res.error);
    });
  }

  if (leaveSendRoomBtn) {
    leaveSendRoomBtn.addEventListener('click', function () {
      sendWs({ type: 'leave' });
      clearSessionState();
    });
  }

  if (copyLinkBtn && shareLinkInput) {
    copyLinkBtn.addEventListener('click', function () {
      var link = shareLinkInput.value;
      if (!link) return;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(link).then(function () {
          if (copyFeedback) copyFeedback.textContent = 'Link copied to clipboard.';
        }).catch(function () {
          shareLinkInput.select();
          if (copyFeedback) copyFeedback.textContent = 'Select and copy the link above.';
        });
      } else {
        shareLinkInput.select();
        try {
          document.execCommand('copy');
          if (copyFeedback) copyFeedback.textContent = 'Link copied.';
        } catch (err) {
          if (copyFeedback) copyFeedback.textContent = 'Select and copy the link above.';
        }
      }
    });
  }

  if (joinRoomBtn && joinLinkInput) {
    joinRoomBtn.addEventListener('click', function () {
      showNotice(receiveErrorEl, '');
      var roomId = extractRoomId(joinLinkInput.value);
      if (!roomId) {
        showNotice(receiveErrorEl, 'Invalid sharing link or room ID.');
        return;
      }
      if (!state.wsReady) {
        state.pendingRoomToJoin = roomId;
        showNotice(receiveErrorEl, 'Connecting to signalling server…');
        return;
      }
      state.role = 'receive';
      sendWs({ type: 'join', room: roomId, deviceName: getDeviceName() });
    });
  }

  if (leaveReceiveRoomBtn) {
    leaveReceiveRoomBtn.addEventListener('click', function () {
      sendWs({ type: 'leave' });
      clearSessionState();
    });
  }

  if (acceptTransferBtn) {
    acceptTransferBtn.addEventListener('click', function () {
      var t = state.transfer;
      if (!t || !t.transferId) return;
      if (t.files.length === 1 && typeof window.showSaveFilePicker === 'function') {
        var targetFile = t.files[0];
        window.showSaveFilePicker({ suggestedName: targetFile.name })
          .then(function (handle) { return handle.createWritable(); })
          .then(function (writable) {
            var map = {};
            map[targetFile.fileId] = writable;
            transferManager.acceptOffer(t.transferId, map);
          })
          .catch(function (err) {
            if (err && err.name === 'AbortError') return;
            transferManager.acceptOffer(t.transferId);
          });
        return;
      }
      transferManager.acceptOffer(t.transferId);
    });
  }

  if (rejectTransferBtn) {
    rejectTransferBtn.addEventListener('click', function () {
      if (state.transfer && state.transfer.transferId) {
        transferManager.rejectOffer(state.transfer.transferId);
      }
    });
  }

  [sendPauseBtn, receivePauseBtn].forEach(function (btn) {
    if (btn) btn.addEventListener('click', function () { transferManager.pause(); });
  });
  [sendResumeBtn, receiveResumeBtn].forEach(function (btn) {
    if (btn) btn.addEventListener('click', function () { transferManager.resume(); });
  });
  [sendCancelBtn, receiveCancelBtn].forEach(function (btn) {
    if (btn) btn.addEventListener('click', function () { transferManager.cancel(); });
  });

  [sendPingBtn, receivePingBtn].forEach(function (btn) {
    if (btn) btn.addEventListener('click', function () { peerManager.pingPeer(); });
  });
  [sendRestartIceBtn, receiveRestartIceBtn].forEach(function (btn) {
    if (btn) btn.addEventListener('click', function () { peerManager.restartIce(); });
  });

  populateSettingsForm(loadIceSettings());

  if (saveSettingsBtn) {
    saveSettingsBtn.addEventListener('click', function () {
      showNotice(settingsErrorEl, '');
      showNotice(settingsSavedEl, '');
      var nextSettings = {
        stunUrls: stunUrlsInput ? stunUrlsInput.value : '',
        turnUrl: turnUrlInput ? turnUrlInput.value.trim() : '',
        turnUsername: turnUsernameInput ? turnUsernameInput.value.trim() : '',
        turnCredential: turnCredentialInput ? turnCredentialInput.value : '',
        iceTransportPolicy: icePolicySelect ? icePolicySelect.value : 'all'
      };
      var err = window.NepWebRTC.validateSettings(nextSettings);
      if (err) {
        showNotice(settingsErrorEl, err);
        return;
      }
      safeStorageSet(SETTINGS_KEY, JSON.stringify(nextSettings));
      if (chunkSizeSelect) safeStorageSet(CHUNK_SIZE_KEY, chunkSizeSelect.value);
      showNotice(settingsSavedEl, 'Settings saved locally. New connections will use these settings.');
    });
  }

  if (resetSettingsBtn) {
    resetSettingsBtn.addEventListener('click', function () {
      showNotice(settingsErrorEl, '');
      var defaults = getDefaultIceSettings();
      populateSettingsForm(defaults);
      safeStorageSet(SETTINGS_KEY, JSON.stringify(defaults));
      showNotice(settingsSavedEl, 'Reset to default STUN servers.');
    });
  }

  // Handle ?room=<id> deep links on load in compact download mode (no dashboard/login needed)
  var params = new URLSearchParams(window.location.search);
  if (params.has('room')) {
    var rawRoom = params.get('room') || '';
    var validRoom = extractRoomId(rawRoom);
    document.body.classList.add('share-mode');
    if (toggleDashboardBtn) toggleDashboardBtn.hidden = false;
    showView('receive');
    if (joinLinkInput) joinLinkInput.value = window.location.href;
    if (validRoom) {
      state.pendingRoomToJoin = validRoom;
    } else {
      showNotice(receiveErrorEl, 'This sharing link is invalid.');
    }
  }

  checkConnection();
  checkStorageQuota();
  renderHistory();
  renderRoomState();
  connectWebSocket();

  // Stage 5: PWA registration and Android install prompt
  function updatePwaStatus(msg) {
    if (pwaStatusText) pwaStatusText.textContent = msg;
  }

  function isStandalonePwa() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }

  function syncInstallButtons() {
    var canInstall = Boolean(state.deferredInstallPrompt) && !isStandalonePwa();
    if (installPwaBtn) installPwaBtn.hidden = !canInstall;
    if (settingsInstallPwaBtn) settingsInstallPwaBtn.hidden = !canInstall;
  }

  function triggerInstallPrompt() {
    if (!state.deferredInstallPrompt) return;
    var promptEv = state.deferredInstallPrompt;
    state.deferredInstallPrompt = null;
    syncInstallButtons();
    promptEv.prompt();
    if (promptEv.userChoice) {
      promptEv.userChoice.then(function (choice) {
        if (choice && choice.outcome === 'accepted') {
          updatePwaStatus('nepTransfer installation accepted.');
        } else {
          updatePwaStatus('Install dismissed; you can also install via browser menu -> Add to Home screen.');
        }
      }).catch(function () {});
    }
  }

  if (installPwaBtn) installPwaBtn.addEventListener('click', triggerInstallPrompt);
  if (settingsInstallPwaBtn) settingsInstallPwaBtn.addEventListener('click', triggerInstallPrompt);

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    syncInstallButtons();
    updatePwaStatus('Ready to install on this device.');
  });

  window.addEventListener('appinstalled', function () {
    state.deferredInstallPrompt = null;
    syncInstallButtons();
    updatePwaStatus('Installed as an app.');
  });

  if (isStandalonePwa()) {
    updatePwaStatus('Running as an installed app (standalone mode).');
  } else if (!window.isSecureContext) {
    updatePwaStatus('Service worker & Android PWA install require HTTPS (or localhost). Open the public https link to install it.');
  } else if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then(function () {
      if (!state.deferredInstallPrompt) {
        updatePwaStatus('Service worker active (app shell cached). Use "Install app" or browser menu -> Add to Home screen.');
      }
    }).catch(function () {
      updatePwaStatus('Service worker registration failed in this browser.');
    });
  } else {
    updatePwaStatus('Service workers are not supported in this browser.');
  }
})();
