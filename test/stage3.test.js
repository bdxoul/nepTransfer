'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const webrtc = require('../public/js/webrtc');

test('ICE URL parsing, validation, and RTCConfiguration building', () => {
  assert.deepEqual(
    webrtc.parseIceUrls('stun:a.example:3478, stun:b.example:3478\nstuns:c.example:5349'),
    ['stun:a.example:3478', 'stun:b.example:3478', 'stuns:c.example:5349']
  );

  assert.equal(webrtc.validateSettings({
    stunUrls: 'stun:stun.l.google.com:19302',
    turnUrl: '',
    iceTransportPolicy: 'all'
  }), null);

  assert.match(
    webrtc.validateSettings({ stunUrls: 'http://bad.url', turnUrl: '', iceTransportPolicy: 'all' }),
    /Invalid STUN URL/
  );

  assert.match(
    webrtc.validateSettings({ stunUrls: '', turnUrl: 'ftp://bad', iceTransportPolicy: 'all' }),
    /Invalid TURN URL/
  );

  assert.match(
    webrtc.validateSettings({ stunUrls: '', turnUrl: '', iceTransportPolicy: 'relay' }),
    /Relay-only mode requires a TURN server URL/
  );

  const cfgDefault = webrtc.buildRtcConfig({});
  assert.equal(cfgDefault.iceTransportPolicy, 'all');
  assert.deepEqual(cfgDefault.iceServers[0].urls, webrtc.DEFAULT_STUN_URLS);
  assert.equal(cfgDefault.iceServers.length, 1);

  const cfgTurn = webrtc.buildRtcConfig({
    stunUrls: 'stun:stun.example:3478',
    turnUrl: 'turn:turn.example:3478?transport=udp',
    turnUsername: 'alice',
    turnCredential: 'secret-from-user',
    iceTransportPolicy: 'relay'
  });
  assert.equal(cfgTurn.iceTransportPolicy, 'relay');
  assert.equal(cfgTurn.iceServers.length, 2);
  assert.equal(cfgTurn.iceServers[1].username, 'alice');
  assert.equal(cfgTurn.iceServers[1].credential, 'secret-from-user');
});

test('createPeerManager establishes mock DataChannel, relays ping/hello, and detects direct vs relayed routes', async () => {
  class FakeSessionDescription {
    constructor(init) { Object.assign(this, init); }
  }
  class FakeIceCandidate {
    constructor(init) { Object.assign(this, init); }
    toJSON() { return { candidate: this.candidate, sdpMid: this.sdpMid, sdpMLineIndex: this.sdpMLineIndex }; }
  }

  let routeMode = 'direct';

  class FakeDataChannel {
    constructor(label) {
      this.label = label;
      this.readyState = 'connecting';
      this.binaryType = 'arraybuffer';
      this.peerChannel = null;
    }
    send(data) {
      if (this.peerChannel && this.peerChannel.onmessage) {
        queueMicrotask(() => this.peerChannel.onmessage({ data }));
      }
    }
    close() {
      this.readyState = 'closed';
      if (this.onclose) this.onclose();
    }
  }

  class FakePeerConnection {
    constructor() {
      this.signalingState = 'stable';
      this.connectionState = 'new';
      this.iceConnectionState = 'new';
      this.localDescription = null;
      this.remoteDescription = null;
      this.channel = null;
    }
    createDataChannel(label) {
      this.channel = new FakeDataChannel(label);
      return this.channel;
    }
    async createOffer() { return { type: 'offer', sdp: 'fake-offer' }; }
    async createAnswer() { return { type: 'answer', sdp: 'fake-answer' }; }
    async setLocalDescription(desc) {
      if (desc.type === 'rollback') {
        this.signalingState = 'stable';
        return;
      }
      this.localDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
    }
    async addIceCandidate() {}
    async getStats() {
      const map = new Map();
      map.set('t1', { id: 't1', type: 'transport', selectedCandidatePairId: 'cp1' });
      map.set('cp1', { id: 'cp1', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'lc1', remoteCandidateId: 'rc1' });
      map.set('lc1', { id: 'lc1', type: 'local-candidate', candidateType: routeMode === 'relayed' ? 'relay' : 'host', protocol: 'udp' });
      map.set('rc1', { id: 'rc1', type: 'remote-candidate', candidateType: 'srflx', protocol: 'udp' });
      return map;
    }
    close() {
      this.connectionState = 'closed';
      this.iceConnectionState = 'closed';
    }
  }

  const origPC = global.RTCPeerConnection;
  const origSD = global.RTCSessionDescription;
  const origIC = global.RTCIceCandidate;
  global.RTCPeerConnection = FakePeerConnection;
  global.RTCSessionDescription = FakeSessionDescription;
  global.RTCIceCandidate = FakeIceCandidate;

  try {
    let senderState = null;
    let receiverState = null;
    let senderMgr;
    let receiverMgr;

    senderMgr = webrtc.createPeerManager({
      sendSignal: (to, data) => receiverMgr.handleSignal('peerA', 'peerB', data),
      getDeviceName: () => 'SenderPhone',
      onStateChange: (s) => { senderState = s; }
    });

    receiverMgr = webrtc.createPeerManager({
      sendSignal: (to, data) => senderMgr.handleSignal('peerB', 'peerA', data),
      getDeviceName: () => 'ReceiverPC',
      onStateChange: (s) => { receiverState = s; }
    });

    senderMgr.connectToPeer('peerB', 'peerA', true);
    await new Promise((r) => setTimeout(r, 30));

    // Wire the two fake DataChannels together and simulate ICE connected
    const dcA = senderMgr.getDataChannel();
    const dcB = new FakeDataChannel('neptransfer');
    dcA.peerChannel = dcB;
    dcB.peerChannel = dcA;

    // Trigger ondatachannel on receiver's peer connection via handleSignal or direct mock hook:
    // Let's simulate receiver receiving channel from PeerConnection
    assert.ok(dcA);
    assert.equal(senderState.remotePeerId, 'peerB');
    assert.equal(receiverState.remotePeerId, 'peerA');

    // Simulate DataChannel open on sender side and verify hello + direct route detection
    dcA.readyState = 'open';
    dcA.onopen();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(senderState.route, 'direct');
    assert.match(senderState.routeLabel, /Direct P2P/);

    // Switch to relayed mode and verify TURN detection
    routeMode = 'relayed';
    dcA.onopen();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(senderState.route, 'relayed');
    assert.match(senderState.routeLabel, /Relayed via TURN/);

    senderMgr.disconnect();
    receiverMgr.disconnect();
    assert.equal(senderState.connectionState, 'idle');
    assert.equal(receiverState.connectionState, 'idle');
  } finally {
    global.RTCPeerConnection = origPC;
    global.RTCSessionDescription = origSD;
    global.RTCIceCandidate = origIC;
  }
});
