'use strict';

/**
 * nepTransfer - Stage 2 signalling.
 *
 * WebSocket signalling over the existing HTTP server.
 * - WS endpoint: /ws (override with options.path)
 * - Rooms: created via {"type":"createRoom"} and joined via {"type":"join","room":"<id>"}
 *   or by opening /ws?room=<id>
 * - Sharing link: <origin>/?room=<id>
 * - Rooms expire after `ttl` ms without room/signalling activity; empty rooms are removed immediately.
 */

const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const ROOM_ID_RE = /^[0-9a-f]{32,128}$/;

const DEFAULTS = {
  path: '/ws',
  ttl: 10 * 60 * 1000, // unused/idle room TTL in ms
  cleanupIntervalMs: 30 * 1000,
  heartbeatIntervalMs: 30 * 1000,
  maxConnections: 100,
  maxRooms: 100,
  maxPeersPerRoom: 10,
  maxMessageSize: 64 * 1024 // max signalling message size in bytes
};

function sanitizeDeviceName(value) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createSignaling(httpServer, options) {
  const opts = Object.assign({}, DEFAULTS, options || {});
  const wss = new WebSocketServer({ noServer: true, maxPayload: opts.maxMessageSize });

  const rooms = new Map();
  let connectionCount = 0;

  function createId() {
    return crypto.randomBytes(16).toString('hex');
  }

  function sendTo(ws, payload) {
    if (ws && ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function sendError(ws, error) {
    sendTo(ws, { type: 'error', error: error });
  }

  function getPeerSummary(peer) {
    return {
      peerId: peer.peerId,
      deviceName: peer.deviceName || ''
    };
  }

  function getRoomPeers(room, excludePeerId) {
    const list = [];
    for (const peer of room.peers) {
      if (peer.peerId !== excludePeerId) {
        list.push(getPeerSummary(peer));
      }
    }
    return list;
  }

  function broadcastToRoom(room, payload, excludePeerId) {
    for (const peer of room.peers) {
      if (peer.peerId !== excludePeerId) {
        sendTo(peer, payload);
      }
    }
  }

  function createRoom() {
    const id = createId();
    const now = Date.now();
    const room = { id: id, createdAt: now, lastSeen: now, peers: new Set() };
    rooms.set(id, room);
    return room;
  }

  function getRoom(id) {
    if (typeof id !== 'string' || !ROOM_ID_RE.test(id)) {
      return null;
    }
    return rooms.get(id) || null;
  }

  function touchRoom(room) {
    room.lastSeen = Date.now();
  }

  function addPeer(ws, room) {
    room.peers.add(ws);
    ws.room = room;
  }

  function removePeer(ws) {
    if (!ws || !ws.room) {
      return;
    }
    const room = ws.room;
    room.peers.delete(ws);
    ws.room = null;
    if (room.peers.size === 0) {
      rooms.delete(room.id);
      return;
    }
    broadcastToRoom(room, {
      type: 'peerLeft',
      room: room.id,
      peerId: ws.peerId,
      peerCount: room.peers.size
    }, ws.peerId);
  }

  function validateMessage(msg) {
    if (!isPlainObject(msg)) {
      return 'Message must be a JSON object';
    }
    switch (msg.type) {
      case 'createRoom':
        if (msg.deviceName !== undefined && typeof msg.deviceName !== 'string') {
          return 'Invalid device name';
        }
        return null;
      case 'join':
        if (typeof msg.room !== 'string' || !ROOM_ID_RE.test(msg.room)) {
          return 'Invalid room id';
        }
        if (msg.deviceName !== undefined && typeof msg.deviceName !== 'string') {
          return 'Invalid device name';
        }
        return null;
      case 'leave':
        return null;
      case 'ping':
        return null;
      case 'signal':
        if (typeof msg.to !== 'string' || !ROOM_ID_RE.test(msg.to)) {
          return 'Invalid target';
        }
        if (!isPlainObject(msg.data)) {
          return 'Invalid signal data';
        }
        return null;
      default:
        return 'Unknown message type';
    }
  }

  function joinRoom(ws, room, deviceName) {
    if (!room) {
      sendError(ws, 'Room not found or expired');
      return false;
    }
    if (ws.room && ws.room.id === room.id) {
      sendTo(ws, {
        type: 'joined',
        room: room.id,
        peerId: ws.peerId,
        peers: getRoomPeers(room, ws.peerId),
        ttl: opts.ttl,
        expiresAt: room.lastSeen + opts.ttl
      });
      return true;
    }
    if (room.peers.size >= opts.maxPeersPerRoom) {
      sendError(ws, 'Room full');
      return false;
    }
    if (deviceName !== undefined) {
      ws.deviceName = sanitizeDeviceName(deviceName);
    }
    removePeer(ws);
    addPeer(ws, room);
    touchRoom(room);

    sendTo(ws, {
      type: 'joined',
      room: room.id,
      peerId: ws.peerId,
      peers: getRoomPeers(room, ws.peerId),
      ttl: opts.ttl,
      expiresAt: room.lastSeen + opts.ttl
    });

    broadcastToRoom(room, {
      type: 'peerJoined',
      room: room.id,
      peer: getPeerSummary(ws),
      peerCount: room.peers.size
    }, ws.peerId);

    return true;
  }

  function handleMessage(ws, msg) {
    const validationError = validateMessage(msg);
    if (validationError !== null) {
      sendError(ws, validationError);
      return;
    }

    switch (msg.type) {
      case 'createRoom': {
        if (rooms.size >= opts.maxRooms && !ws.room) {
          sendError(ws, 'Too many active rooms');
          return;
        }
        if (msg.deviceName !== undefined) {
          ws.deviceName = sanitizeDeviceName(msg.deviceName);
        }
        removePeer(ws);
        const room = createRoom();
        addPeer(ws, room);
        touchRoom(room);
        sendTo(ws, {
          type: 'roomCreated',
          room: room.id,
          peerId: ws.peerId,
          ttl: opts.ttl,
          expiresAt: room.lastSeen + opts.ttl
        });
        break;
      }
      case 'join': {
        const room = getRoom(msg.room);
        joinRoom(ws, room, msg.deviceName);
        break;
      }
      case 'leave': {
        removePeer(ws);
        sendTo(ws, { type: 'left' });
        break;
      }
      case 'ping': {
        sendTo(ws, { type: 'pong', time: Date.now() });
        break;
      }
      case 'signal': {
        const room = ws.room;
        if (!room) {
          sendError(ws, 'Not in a room');
          return;
        }
        if (msg.to === ws.peerId) {
          sendError(ws, 'Cannot signal self');
          return;
        }
        let target = null;
        for (const peer of room.peers) {
          if (peer.peerId === msg.to) {
            target = peer;
            break;
          }
        }
        if (!target) {
          sendError(ws, 'Unknown target');
          return;
        }
        touchRoom(room);
        sendTo(target, { type: 'signal', from: ws.peerId, data: msg.data });
        sendTo(ws, { type: 'signalRelayed', to: msg.to });
        break;
      }
      default:
        sendError(ws, 'Unknown message type');
        break;
    }
  }

  function handleConnection(ws, url) {
    if (connectionCount >= opts.maxConnections) {
      sendError(ws, 'Too many connections');
      ws.close(4003, 'Too many connections');
      return;
    }

    connectionCount++;
    ws.peerId = createId();
    ws.deviceName = '';
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data, isBinary) => {
      ws.isAlive = true;
      if (isBinary) {
        sendError(ws, 'Binary messages are not supported');
        return;
      }
      let msg;
      try {
        msg = JSON.parse(data);
      } catch (err) {
        sendError(ws, 'Invalid JSON');
        return;
      }
      handleMessage(ws, msg);
    });

    ws.on('close', () => {
      connectionCount = Math.max(0, connectionCount - 1);
      removePeer(ws);
    });

    ws.on('error', () => {
      // Errors are followed by 'close'; swallow to prevent unhandled error crashes.
    });

    // Auto-join when the client opens /ws?room=<id>
    if (url.searchParams.has('room')) {
      const roomId = url.searchParams.get('room');
      const room = getRoom(roomId);
      if (!room) {
        sendError(ws, 'Room not found or expired');
        ws.close(4001, 'Unknown room');
        return;
      }
      if (!joinRoom(ws, room)) {
        ws.close(4002, 'Room full');
      }
    }
  }

  // HTTP upgrade handling: only the signalling path is accepted.
  function onUpgrade(req, socket, head) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (err) {
      socket.destroy();
      return;
    }
    if (url.pathname !== opts.path) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      handleConnection(ws, url);
    });
  }

  httpServer.on('upgrade', onUpgrade);

  // Periodically delete rooms that have had no signalling activity longer than TTL.
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, room] of Array.from(rooms.entries())) {
      if (now - room.lastSeen > opts.ttl) {
        for (const peer of Array.from(room.peers)) {
          peer.room = null;
          sendTo(peer, { type: 'roomExpired', room: id });
        }
        room.peers.clear();
        rooms.delete(id);
      }
    }
  }, opts.cleanupIntervalMs);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  // Heartbeat to drop dead half-open mobile sockets without extending idle room TTL.
  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch (err) {
        /* ignore */
      }
    }
  }, opts.heartbeatIntervalMs);
  if (typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  return {
    createRoom,
    getRoom,
    getStats: () => ({
      connections: connectionCount,
      rooms: rooms.size
    }),
    close: () => {
      clearInterval(cleanupTimer);
      clearInterval(heartbeatTimer);
      httpServer.removeListener('upgrade', onUpgrade);
      for (const room of Array.from(rooms.values())) {
        for (const peer of Array.from(room.peers)) {
          peer.room = null;
          try {
            peer.close();
          } catch (err) {
            /* ignore */
          }
        }
        room.peers.clear();
      }
      rooms.clear();
      wss.close();
    }
  };
}

module.exports = { createSignaling, ROOM_ID_RE };
