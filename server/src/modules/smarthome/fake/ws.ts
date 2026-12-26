/**
 * The smallest WebSocket server that Home Assistant's JSON protocol needs (RFC 6455, text
 * frames only, no extensions). Used only by the fake Home Assistant — Homewick itself is a
 * WebSocket *client* and uses Node's built-in one.
 */
import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
/** Home Assistant's commands are tiny: a connection sending anything near this is dropped. */
const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_FRAGMENTS = 100;

export interface WsConnection {
  send(text: string): void;
  close(): void;
  /** Cut the connection without a closing handshake (a crash, a pulled cable). */
  destroy(): void;
  onText: ((text: string) => void) | null;
  onClose: (() => void) | null;
}

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Answer an HTTP upgrade request and return the connection, or null when it is not a WebSocket request. */
export function acceptWebSocket(req: http.IncomingMessage, socket: Duplex): WsConnection | null {
  const key = req.headers['sec-websocket-key'];
  if (req.headers.upgrade?.toLowerCase() !== 'websocket' || typeof key !== 'string') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

  let buffer = Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let fragmentBytes = 0;
  let open = true;

  const conn: WsConnection = {
    send(text) {
      if (open) socket.write(frame(0x1, Buffer.from(text, 'utf8')));
    },
    close() {
      if (!open) return;
      open = false;
      socket.end(frame(0x8, Buffer.alloc(0)));
    },
    destroy() {
      open = false;
      socket.destroy();
    },
    onText: null,
    onClose: null,
  };

  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let len = buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buffer.length < 4) return;
        len = buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buffer.length < 10) return;
        len = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      // Refused from the declared length, before any of it is held.
      if (len + fragmentBytes > MAX_MESSAGE_BYTES || fragments.length >= MAX_FRAGMENTS) {
        buffer = Buffer.alloc(0);
        fragments = [];
        conn.destroy();
        return;
      }
      const maskAt = offset;
      if (masked) offset += 4;
      if (buffer.length < offset + len) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + len));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buffer[maskAt + (i % 4)];
      buffer = buffer.subarray(offset + len);

      if (opcode === 0x8) {
        conn.close();
        return;
      }
      if (opcode === 0x9) {
        if (open) socket.write(frame(0xa, payload));
        continue;
      }
      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);
        fragmentBytes += payload.length;
        if (fin) {
          const text = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          fragmentBytes = 0;
          conn.onText?.(text);
        }
      }
    }
  });
  const ended = () => {
    open = false;
    conn.onClose?.();
    conn.onClose = null;
  };
  socket.on('close', ended);
  socket.on('error', ended);
  return conn;
}
