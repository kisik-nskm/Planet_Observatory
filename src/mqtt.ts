// MQTT 3.1.1 のうち、WebSocket での接続・購読・受信（QoS 0）に必要な部分だけ。
// 仕様： https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/mqtt-v3.1.1.html

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface Packet { type: number; payload: Uint8Array }

const text = (value: string): Uint8Array => {
  const bytes = encoder.encode(value);
  return new Uint8Array([bytes.length >> 8, bytes.length & 0xff, ...bytes]);
};

export function packet(header: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const length: number[] = [];
  let rest = size;
  do {
    length.push(rest > 127 ? (rest % 128) | 0x80 : rest);
    rest = Math.floor(rest / 128);
  } while (rest > 0);
  const bytes = new Uint8Array(1 + length.length + size);
  bytes.set([header, ...length]);
  let at = 1 + length.length;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/** 届いたバイト列をためて、そろったパケットから取り出す。 */
export class PacketReader {
  #buffer = new Uint8Array(0);

  push(chunk: Uint8Array): Packet[] {
    const joined = new Uint8Array(this.#buffer.length + chunk.length);
    joined.set(this.#buffer);
    joined.set(chunk, this.#buffer.length);
    const packets: Packet[] = [];
    let start = 0;
    for (;;) {
      let at = start + 1;
      let size = 0;
      let scale = 1;
      let more = true;
      while (more && at < joined.length) {
        size += (joined[at] & 0x7f) * scale;
        scale *= 128;
        more = (joined[at] & 0x80) !== 0;
        at += 1;
      }
      if (more || at + size > joined.length) break;
      packets.push({ type: joined[start] >> 4, payload: joined.subarray(at, at + size) });
      start = at + size;
    }
    this.#buffer = joined.slice(start);
    return packets;
  }
}

export function readPublish(payload: Uint8Array): { topic: string; body: string } {
  const size = (payload[0] << 8) | payload[1];
  return { topic: decoder.decode(payload.subarray(2, 2 + size)), body: decoder.decode(payload.subarray(2 + size)) };
}

const PING = 30_000;

/** 接続して topics を購読する。closed は、切れたときに失敗、signal で止めたときに成功として終わる。 */
export class MqttConnection {
  readonly closed: Promise<void>;
  readonly #socket: WebSocket;
  readonly #topics: Set<string>;
  #ready = false;
  #packetId = 0;
  #heardAt = Date.now();

  constructor(url: string, clientId: string, topics: Iterable<string>, signal: AbortSignal, onReady: () => void, onMessage: (topic: string, body: string) => void) {
    this.#topics = new Set(topics);
    const socket = this.#socket = new WebSocket(url, 'mqtt');
    socket.binaryType = 'arraybuffer';
    const reader = new PacketReader();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.closed = promise;
    const ping = setInterval(() => {
      if (Date.now() - this.#heardAt > PING * 2.5) finish(new Error('MQTT の応答がありません'));
      else if (this.#ready) this.#send(packet(0xc0));
    }, PING);
    const finish = (error?: Error): void => {
      clearInterval(ping);
      this.#ready = false;
      if (socket.readyState === WebSocket.OPEN) this.#send(packet(0xe0));
      socket.close();
      if (error) reject(error);
      else resolve();
    };
    signal.addEventListener('abort', () => finish(), { once: true });
    socket.addEventListener('error', () => finish(new Error('MQTT に接続できません')));
    socket.addEventListener('close', () => finish(new Error('MQTT の接続が切れました')));
    socket.addEventListener('open', () => this.#send(packet(0x10, text('MQTT'), new Uint8Array([4, 2, 0, 60]), text(clientId))));
    socket.addEventListener('message', ({ data }) => {
      this.#heardAt = Date.now();
      for (const { type, payload } of reader.push(new Uint8Array(data as ArrayBuffer))) {
        if (type === 2) {
          if (payload[1] !== 0) return finish(new Error(`MQTT の接続が拒否されました（${payload[1]}）`));
          this.#ready = true;
          for (const topic of this.#topics) this.#subscribe(topic);
          onReady();
        } else if (type === 3) {
          const { topic, body } = readPublish(payload);
          onMessage(topic, body);
        }
      }
    });
  }

  get ready(): boolean { return this.#ready; }

  add(topic: string): void {
    this.#topics.add(topic);
    if (this.#ready) this.#subscribe(topic);
  }

  remove(topic: string): void {
    this.#topics.delete(topic);
    if (this.#ready) this.#send(packet(0xa2, this.#nextId(), text(topic)));
  }

  #subscribe(topic: string): void {
    this.#send(packet(0x82, this.#nextId(), text(topic), new Uint8Array([0])));
  }

  #nextId(): Uint8Array {
    this.#packetId = (this.#packetId % 65_535) + 1;
    return new Uint8Array([this.#packetId >> 8, this.#packetId & 0xff]);
  }

  #send(bytes: Uint8Array<ArrayBuffer>): void {
    this.#socket.send(bytes);
  }
}
