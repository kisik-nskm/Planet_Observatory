import { request } from './task.ts';

const STORE = 'https://audio-orcasound-net.s3.amazonaws.com';
export const latestUrl = (node: string): string => `${STORE}/${node}/latest.txt`;
export const pieceUrl = (node: string, playlist: number, index: number): string => `${STORE}/${node}/hls/${playlist}/live${String(index).padStart(3, '0')}.ts`;
/** 音のファイル1つの長さ（秒） */
const PIECE = 10;
/** ファイルの境目で音が途切れないように、前のファイルの終わりの AAC フレームを付けてから展開し、付けた分を捨てる。 */
const OVERLAP = 3;
const FRAME = 1024;

/** MPEG-TS から音の部分（ADTS 形式の AAC）だけを取り出す。 */
export function extractAac(ts: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [];
  let pid = -1;
  for (let at = 0; at + 188 <= ts.length; at += 188) {
    if (ts[at] !== 0x47) throw new Error('音のファイルの形式が想定と違います');
    const start = (ts[at + 1] & 0x40) !== 0;
    const id = (ts[at + 1] & 0x1f) << 8 | ts[at + 2];
    const control = ts[at + 3] >> 4 & 3;
    let from = at + 4 + (control & 2 ? ts[at + 4] + 1 : 0);
    if (!(control & 1) || from >= at + 188) continue;
    if (start && ts[from] === 0 && ts[from + 1] === 0 && ts[from + 2] === 1 && (ts[from + 3] & 0xe0) === 0xc0) {
      pid = id;
      from += 9 + ts[from + 8];
    }
    if (id === pid) parts.push(ts.subarray(from, at + 188));
  }
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let to = 0;
  for (const part of parts) { whole.set(part, to); to += part.length; }
  const frames: Uint8Array[] = [];
  for (let at = 0; at + 7 <= whole.length;) {
    if (whole[at] !== 0xff || (whole[at + 1] & 0xf0) !== 0xf0) { at += 1; continue; }
    const size = (whole[at + 3] & 3) << 11 | whole[at + 4] << 3 | whole[at + 5] >> 5;
    if (size < 7 || at + size > whole.length) break;
    frames.push(whole.subarray(at, at + size));
    at += size;
  }
  if (frames.length === 0) throw new Error('音のファイルに音がありません');
  return frames;
}

export interface Playing { node: string; name: string; label: string; live: boolean; phase: 'loading' | 'playing' | 'error' | 'ended' }

/** 水中の音の再生。利用者が押したときだけ始める。 */
export class SeaSound {
  now: Playing | null = null;
  analyser: AnalyserNode | null = null;
  readonly #changed: () => void;
  #context: AudioContext | null = null;
  #controller: AbortController | null = null;

  constructor(changed: () => void) { this.#changed = changed; }

  playLive(node: string, name: string): void {
    void this.#play({ node, name, label: 'いまの音', live: true, phase: 'loading' }, async (signal) => {
      const playlist = Number(await (await request(latestUrl(node), signal)).text());
      if (!Number.isInteger(playlist)) throw new Error('配信の場所を読めません');
      return { playlist, first: Math.max(Math.floor((Date.now() / 1000 - playlist) / PIECE) - 3, 0), count: Infinity };
    });
  }

  /** 報告の20秒前から80秒間を再生する。 */
  playPast(node: string, name: string, label: string, playlist: number, at: number): void {
    void this.#play({ node, name, label, live: false, phase: 'loading' }, async () =>
      ({ playlist, first: Math.max(Math.floor((at / 1000 - playlist) / PIECE) - 2, 0), count: 8 }));
  }

  stop(): void {
    this.#controller?.abort();
    void this.#context?.close();
    this.#context = null;
    this.analyser = null;
    if (this.now) { this.now = null; this.#changed(); }
  }

  async #play(playing: Playing, find: (signal: AbortSignal) => Promise<{ playlist: number; first: number; count: number }>): Promise<void> {
    this.stop();
    const { signal } = this.#controller = new AbortController();
    const context = this.#context = new AudioContext();
    const analyser = this.analyser = new AnalyserNode(context, { fftSize: 2048, smoothingTimeConstant: 0.3 });
    analyser.connect(context.destination);
    this.now = playing;
    this.#changed();
    const wait = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
    try {
      const { playlist, first, count } = await find(signal);
      let tail: Uint8Array[] = [];
      let until = 0;
      for (let index = first; index < first + count; index += 1) {
        const frames = extractAac(await this.#piece(playing.node, playlist, index, signal));
        const joined = await new Blob([...tail, ...frames] as BlobPart[]).arrayBuffer();
        const buffer = await context.decodeAudioData(joined);
        if (signal.aborted) return;
        const skip = tail.length * FRAME / (buffer.length / buffer.duration) * (buffer.length / ((tail.length + frames.length) * FRAME));
        tail = frames.slice(-OVERLAP);
        const source = new AudioBufferSourceNode(context, { buffer });
        source.connect(analyser);
        const start = Math.max(until, context.currentTime + 0.1);
        source.start(start, skip);
        until = start + buffer.duration - skip;
        if (playing.phase !== 'playing') { playing.phase = 'playing'; this.#changed(); }
        while (!signal.aborted && until - context.currentTime > 12) await wait(500);
        if (signal.aborted) return;
      }
      while (!signal.aborted && until > context.currentTime) await wait(300);
      if (!signal.aborted) { playing.phase = 'ended'; this.#changed(); }
    } catch (error) {
      if (signal.aborted) return;
      console.warn(error);
      playing.phase = 'error';
      this.#changed();
    }
  }

  /** まだできていないファイルは 403 になる。少し待って、6回まで取り直す。 */
  async #piece(node: string, playlist: number, index: number, signal: AbortSignal): Promise<Uint8Array> {
    for (let tries = 1; ; tries += 1) {
      try {
        return new Uint8Array(await (await request(pieceUrl(node, playlist, index), signal)).arrayBuffer());
      } catch (error) {
        if (signal.aborted || tries >= 6) throw error;
        await new Promise((done) => { setTimeout(done, 5000); });
      }
    }
  }
}
