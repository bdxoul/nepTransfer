'use strict';

(function (global) {
  'use strict';

  var DEFAULT_STUN_URLS = [
    'stun:stun.l.google.com:19302',
    'stun:stun.cloudflare.com:3478'
  ];

  var ICE_URL_RE = /^(stuns?|turns?):[^\s]+$/i;

  function parseIceUrls(raw) {
    if (typeof raw !== 'string') {
      return [];
    }
    return raw
      .split(/[\n,]+/)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length > 0; });
  }

  function validateSettings(settings) {
    var stunUrls = parseIceUrls(settings.stunUrls || '');
    for (var i = 0; i < stunUrls.length; i++) {
      if (!ICE_URL_RE.test(stunUrls[i])) {
        return 'Invalid STUN URL: ' + stunUrls[i];
      }
    }

    var turnUrl = (settings.turnUrl || '').trim();
    if (turnUrl && !ICE_URL_RE.test(turnUrl)) {
      return 'Invalid TURN URL: ' + turnUrl;
    }

    if (settings.iceTransportPolicy === 'relay' && !turnUrl) {
      return 'Relay-only mode requires a TURN server URL.';
    }

    return null;
  }

  function buildRtcConfig(settings) {
    var iceServers = [];
    var stunUrls = parseIceUrls(settings && settings.stunUrls);
    if (stunUrls.length === 0) {
      stunUrls = DEFAULT_STUN_URLS.slice();
    }
    iceServers.push({ urls: stunUrls });

    var turnUrl = settings && settings.turnUrl ? settings.turnUrl.trim() : '';
    if (turnUrl) {
      var turnServer = { urls: turnUrl };
      if (settings.turnUsername) {
        turnServer.username = settings.turnUsername;
      }
      if (settings.turnCredential) {
        turnServer.credential = settings.turnCredential;
      }
      iceServers.push(turnServer);
    }

    var policy = settings && settings.iceTransportPolicy === 'relay' ? 'relay' : 'all';
    return {
      iceServers: iceServers,
      iceTransportPolicy: policy
    };
  }

  function createPeerManager(options) {
    var opts = options || {};
    var peer = null;

    function emitLog(text) {
      if (typeof opts.onLog === 'function') {
        opts.onLog(text);
      }
    }

    function emitState() {
      if (typeof opts.onStateChange !== 'function') {
        return;
      }
      if (!peer) {
        opts.onStateChange({
          remotePeerId: null,
          remoteDeviceName: '',
          connectionState: 'idle',
          iceConnectionState: 'new',
          dataChannelState: 'closed',
          route: 'unknown',
          routeLabel: 'Not connected',
          lastRttMs: null
        });
        return;
      }
      opts.onStateChange({
        remotePeerId: peer.remotePeerId,
        remoteDeviceName: peer.remoteDeviceName,
        connectionState: peer.pc ? peer.pc.connectionState || peer.pc.iceConnectionState : 'closed',
        iceConnectionState: peer.pc ? peer.pc.iceConnectionState : 'closed',
        dataChannelState: peer.dc ? peer.dc.readyState : 'closed',
        route: peer.route,
        routeLabel: peer.routeLabel,
        lastRttMs: peer.lastRttMs
      });
    }

    function sendControl(payload) {
      if (!peer || !peer.dc || peer.dc.readyState !== 'open') {
        return false;
      }
      peer.dc.send(JSON.stringify(payload));
      return true;
    }

    function inspectRoute(currentPeer) {
      if (!currentPeer || !currentPeer.pc || typeof currentPeer.pc.getStats !== 'function') {
        return;
      }
      currentPeer.pc.getStats().then(function (stats) {
        if (peer !== currentPeer || !stats) {
          return;
        }
        var pairs = [];
        var selectedPairId = null;
        var candidates = {};

        stats.forEach(function (report) {
          if (report.type === 'transport' && report.selectedCandidatePairId) {
            selectedPairId = report.selectedCandidatePairId;
          } else if (report.type === 'candidate-pair') {
            pairs.push(report);
          } else if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
            candidates[report.id] = report;
          }
        });

        var activePair = null;
        if (selectedPairId) {
          activePair = stats.get ? stats.get(selectedPairId) : null;
        }
        if (!activePair) {
          for (var i = 0; i < pairs.length; i++) {
            var p = pairs[i];
            if ((p.selected || p.nominated) && p.state === 'succeeded') {
              activePair = p;
              break;
            }
          }
        }
        if (!activePair) {
          for (var j = 0; j < pairs.length; j++) {
            if (pairs[j].state === 'succeeded') {
              activePair = pairs[j];
              break;
            }
          }
        }

        if (!activePair) {
          currentPeer.route = 'unknown';
          currentPeer.routeLabel = 'Connected (route undetectable)';
          emitState();
          return;
        }

        var local = candidates[activePair.localCandidateId];
        var remote = candidates[activePair.remoteCandidateId];
        var localType = local && local.candidateType ? local.candidateType : 'unknown';
        var remoteType = remote && remote.candidateType ? remote.candidateType : 'unknown';

        if (localType === 'relay' || remoteType === 'relay') {
          currentPeer.route = 'relayed';
          currentPeer.routeLabel = 'Relayed via TURN (' + localType + ' <-> ' + remoteType + ')';
        } else if (local || remote) {
          var proto = local && local.protocol ? ' ' + local.protocol.toUpperCase() : '';
          currentPeer.route = 'direct';
          currentPeer.routeLabel = 'Direct P2P (' + localType + ' <-> ' + remoteType + proto + ')';
        } else {
          currentPeer.route = 'unknown';
          currentPeer.routeLabel = 'Connected (route undetectable)';
        }
        emitState();
      }).catch(function () {
        if (peer === currentPeer) {
          currentPeer.route = 'unknown';
          currentPeer.routeLabel = 'Connected (route undetectable)';
          emitState();
        }
      });
    }

    function detachDataChannel(dc) {
      if (!dc) return;
      dc.onopen = null;
      dc.onclose = null;
      dc.onerror = null;
      dc.onmessage = null;
    }

    function detachPeerConnection(pc) {
      if (!pc) return;
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.ondatachannel = null;
      pc.onnegotiationneeded = null;
    }

    function disconnect() {
      if (!peer) {
        emitState();
        return;
      }
      var current = peer;
      peer = null;
      if (current.statsTimer) {
        clearInterval(current.statsTimer);
        current.statsTimer = null;
      }
      detachDataChannel(current.dc);
      if (current.dc) {
        try { current.dc.close(); } catch (err) { /* ignore */ }
      }
      detachPeerConnection(current.pc);
      if (current.pc) {
        try { current.pc.close(); } catch (err) { /* ignore */ }
      }
      emitState();
    }

    function attachDataChannel(currentPeer, dc) {
      if (currentPeer.dc && currentPeer.dc !== dc) {
        detachDataChannel(currentPeer.dc);
        try { currentPeer.dc.close(); } catch (err) { /* ignore */ }
      }
      currentPeer.dc = dc;
      dc.binaryType = 'arraybuffer';

      dc.onopen = function () {
        if (peer !== currentPeer) return;
        emitLog('WebRTC DataChannel open with ' + currentPeer.remotePeerId.slice(0, 8) + '…');
        var deviceName = typeof opts.getDeviceName === 'function' ? opts.getDeviceName() : '';
        sendControl({ type: 'hello', deviceName: deviceName });
        inspectRoute(currentPeer);
        if (typeof opts.onChannelOpen === 'function') {
          opts.onChannelOpen(dc, currentPeer.remotePeerId);
        }
        emitState();
      };

      dc.onclose = function () {
        if (peer !== currentPeer) return;
        emitLog('WebRTC DataChannel closed');
        if (typeof opts.onChannelClose === 'function') {
          opts.onChannelClose(currentPeer.remotePeerId);
        }
        emitState();
      };

      dc.onerror = function () {
        if (peer !== currentPeer) return;
        emitLog('WebRTC DataChannel error');
        emitState();
      };

      dc.onmessage = function (ev) {
        if (peer !== currentPeer) return;
        if (typeof ev.data !== 'string') {
          if (typeof opts.onBinaryMessage === 'function') {
            opts.onBinaryMessage(ev.data, currentPeer.remotePeerId);
          }
          return;
        }
        var msg;
        try {
          msg = JSON.parse(ev.data);
        } catch (err) {
          return;
        }
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'hello') {
          if (typeof msg.deviceName === 'string' && msg.deviceName.trim()) {
            currentPeer.remoteDeviceName = msg.deviceName.trim().slice(0, 40);
          }
          var myName = typeof opts.getDeviceName === 'function' ? opts.getDeviceName() : '';
          sendControl({ type: 'hello-ack', deviceName: myName });
          emitState();
        } else if (msg.type === 'hello-ack') {
          if (typeof msg.deviceName === 'string' && msg.deviceName.trim()) {
            currentPeer.remoteDeviceName = msg.deviceName.trim().slice(0, 40);
          }
          emitState();
        } else if (msg.type === 'dc-ping') {
          sendControl({ type: 'dc-pong', ts: msg.ts });
        } else if (msg.type === 'dc-pong') {
          if (typeof msg.ts === 'number') {
            currentPeer.lastRttMs = Math.max(0, Date.now() - msg.ts);
            emitLog('P2P DataChannel ping: ' + currentPeer.lastRttMs + ' ms');
            emitState();
          }
        } else if (typeof opts.onControlMessage === 'function') {
          opts.onControlMessage(msg, currentPeer.remotePeerId);
        }
      };
    }

    function ensurePeer(remotePeerId, polite) {
      if (peer && peer.remotePeerId === remotePeerId && peer.pc) {
        return peer;
      }
      disconnect();

      if (typeof global.RTCPeerConnection !== 'function') {
        emitLog('WebRTC RTCPeerConnection is not supported in this browser.');
        return null;
      }

      var settings = typeof opts.getSettings === 'function' ? opts.getSettings() : {};
      var rtcConfig = buildRtcConfig(settings);
      var pc = new global.RTCPeerConnection(rtcConfig);

      var currentPeer = {
        remotePeerId: remotePeerId,
        remoteDeviceName: '',
        polite: Boolean(polite),
        makingOffer: false,
        ignoreOffer: false,
        pc: pc,
        dc: null,
        pendingCandidates: [],
        route: 'unknown',
        routeLabel: 'Detecting route…',
        lastRttMs: null,
        statsTimer: null
      };
      peer = currentPeer;

      pc.onicecandidate = function (ev) {
        if (peer !== currentPeer || !ev.candidate) return;
        var candidateObj = typeof ev.candidate.toJSON === 'function'
          ? ev.candidate.toJSON()
          : {
              candidate: ev.candidate.candidate,
              sdpMid: ev.candidate.sdpMid,
              sdpMLineIndex: ev.candidate.sdpMLineIndex
            };
        if (typeof opts.sendSignal === 'function') {
          opts.sendSignal(remotePeerId, { kind: 'ice', candidate: candidateObj });
        }
      };

      pc.oniceconnectionstatechange = function () {
        if (peer !== currentPeer) return;
        var iceState = pc.iceConnectionState;
        if (iceState === 'connected' || iceState === 'completed') {
          inspectRoute(currentPeer);
          if (!currentPeer.statsTimer) {
            currentPeer.statsTimer = setInterval(function () {
              inspectRoute(currentPeer);
            }, 4000);
          }
        } else if (iceState === 'failed' || iceState === 'disconnected' || iceState === 'closed') {
          if (currentPeer.statsTimer) {
            clearInterval(currentPeer.statsTimer);
            currentPeer.statsTimer = null;
          }
          if (iceState === 'failed') {
            currentPeer.routeLabel = 'Connection failed (TURN may be required)';
          }
        }
        emitState();
      };

      pc.onconnectionstatechange = function () {
        if (peer !== currentPeer) return;
        if (pc.connectionState === 'connected') {
          inspectRoute(currentPeer);
        }
        emitState();
      };

      pc.ondatachannel = function (ev) {
        if (peer !== currentPeer) return;
        attachDataChannel(currentPeer, ev.channel);
        emitState();
      };

      emitState();
      return currentPeer;
    }

    function createOfferForPeer(currentPeer) {
      if (!currentPeer || !currentPeer.pc) return;
      currentPeer.makingOffer = true;
      currentPeer.pc.createOffer()
        .then(function (offer) {
          if (peer !== currentPeer) return null;
          return currentPeer.pc.setLocalDescription(offer).then(function () {
            if (peer !== currentPeer) return;
            if (typeof opts.sendSignal === 'function') {
              opts.sendSignal(currentPeer.remotePeerId, {
                kind: 'offer',
                sdp: currentPeer.pc.localDescription
              });
            }
          });
        })
        .catch(function (err) {
          emitLog('WebRTC offer error: ' + (err && err.message ? err.message : 'unknown'));
        })
        .finally(function () {
          if (peer === currentPeer) {
            currentPeer.makingOffer = false;
          }
        });
    }

    function flushCandidates(currentPeer) {
      if (!currentPeer || !currentPeer.pc || !currentPeer.pc.remoteDescription) {
        return Promise.resolve();
      }
      var list = currentPeer.pendingCandidates.splice(0);
      return list.reduce(function (chain, candidate) {
        return chain.then(function () {
          if (peer !== currentPeer) return;
          return currentPeer.pc.addIceCandidate(new global.RTCIceCandidate(candidate)).catch(function () {
            /* ignore late/stale candidate */
          });
        });
      }, Promise.resolve());
    }

    function connectToPeer(remotePeerId, selfPeerId, isInitiator) {
      var polite = selfPeerId > remotePeerId;
      var currentPeer = ensurePeer(remotePeerId, polite);
      if (!currentPeer) return;

      emitLog('Starting WebRTC connection to ' + remotePeerId.slice(0, 8) + '…');
      if (isInitiator) {
        var dc = currentPeer.pc.createDataChannel('neptransfer', { ordered: true });
        attachDataChannel(currentPeer, dc);
        createOfferForPeer(currentPeer);
      }
      emitState();
    }

    function handleSignal(fromPeerId, selfPeerId, data) {
      if (!data || typeof data.kind !== 'string') return;
      var polite = selfPeerId > fromPeerId;
      var currentPeer = ensurePeer(fromPeerId, polite);
      if (!currentPeer) return;

      if (data.kind === 'offer' && data.sdp) {
        var pc = currentPeer.pc;
        var offerCollision = currentPeer.makingOffer || pc.signalingState !== 'stable';
        currentPeer.ignoreOffer = !currentPeer.polite && offerCollision;
        if (currentPeer.ignoreOffer) {
          return;
        }
        var desc = new global.RTCSessionDescription(data.sdp);
        var setRemote = offerCollision && currentPeer.polite
          ? pc.setLocalDescription({ type: 'rollback' }).then(function () { return pc.setRemoteDescription(desc); })
          : pc.setRemoteDescription(desc);

        setRemote
          .then(function () { return flushCandidates(currentPeer); })
          .then(function () {
            if (peer !== currentPeer) return null;
            return pc.createAnswer();
          })
          .then(function (answer) {
            if (!answer || peer !== currentPeer) return null;
            return pc.setLocalDescription(answer);
          })
          .then(function () {
            if (peer !== currentPeer) return;
            if (typeof opts.sendSignal === 'function') {
              opts.sendSignal(fromPeerId, {
                kind: 'answer',
                sdp: pc.localDescription
              });
            }
          })
          .catch(function (err) {
            emitLog('WebRTC answer error: ' + (err && err.message ? err.message : 'unknown'));
          });
        return;
      }

      if (data.kind === 'answer' && data.sdp) {
        if (currentPeer.pc.signalingState === 'have-local-offer') {
          currentPeer.pc.setRemoteDescription(new global.RTCSessionDescription(data.sdp))
            .then(function () { return flushCandidates(currentPeer); })
            .catch(function (err) {
              emitLog('WebRTC remote answer error: ' + (err && err.message ? err.message : 'unknown'));
            });
        }
        return;
      }

      if (data.kind === 'ice' && data.candidate) {
        if (currentPeer.ignoreOffer) return;
        if (!currentPeer.pc.remoteDescription) {
          currentPeer.pendingCandidates.push(data.candidate);
          return;
        }
        currentPeer.pc.addIceCandidate(new global.RTCIceCandidate(data.candidate)).catch(function () {
          /* ignore invalid or late ICE candidate */
        });
      }
    }

    function pingPeer() {
      return sendControl({ type: 'dc-ping', ts: Date.now() });
    }

    function restartIce() {
      if (!peer || !peer.pc) return;
      if (typeof peer.pc.restartIce === 'function') {
        peer.pc.restartIce();
      }
      if (peer.dc || peer.pc.signalingState === 'stable') {
        createOfferForPeer(peer);
      }
    }

    return {
      connectToPeer: connectToPeer,
      handleSignal: handleSignal,
      disconnect: disconnect,
      pingPeer: pingPeer,
      restartIce: restartIce,
      sendControl: sendControl,
      getDataChannel: function () { return peer ? peer.dc : null; },
      getRemotePeerId: function () { return peer ? peer.remotePeerId : null; }
    };
  }

  var api = {
    DEFAULT_STUN_URLS: DEFAULT_STUN_URLS,
    parseIceUrls: parseIceUrls,
    validateSettings: validateSettings,
    buildRtcConfig: buildRtcConfig,
    createPeerManager: createPeerManager
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.NepWebRTC = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
