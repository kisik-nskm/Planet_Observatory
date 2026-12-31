import { BufferAttribute, BufferGeometry, Group, Mesh, MeshBasicMaterial, SRGBColorSpace, type Scene, Texture, Vector3, type Camera, type WebGLRenderer } from 'three';
import type { View } from './flight.ts';
import maps from './assets/maps.json' with { type: 'json' };
import { column, latOf, line, lngOf, type Level } from './mercator.ts';
import type { Order, Place } from './streets.worker.ts';

const RAD = Math.PI / 180;
/** 地図を描く高さ。近づいたときの点の高さと同じにして、斜めから見ても点が道からずれないようにする。 */
const RADIUS = 100.002;
/** 1枚の画素数 */
const SIZE = 1024;
/** 同時に使う枚数の上限。端末のメモリーを使いすぎないため。 */
const LIMIT = 28;
const RETRY = 60_000;
const CHECK = 150;
const MOST_NAMES = 26;

/** three-globe は、経度0度を z 軸、東経90度を x 軸の向きに置く。 */
const spotOf = (lat: number, lng: number): Vector3 => new Vector3(Math.cos(lat * RAD) * Math.sin(lng * RAD), Math.sin(lat * RAD), Math.cos(lat * RAD) * Math.cos(lng * RAD)).multiplyScalar(RADIUS);

interface Tile { z: number; x: number; y: number; mesh: Mesh<BufferGeometry, MeshBasicMaterial> | null; places: Place[]; seen: number; born: number }
interface Name { element: HTMLElement; spot: Vector3 }

/** 選んだ地域に近づいたときに、地表に重ねる道・川・地名の地図。 */
export class Streets {
  readonly object = new Group();
  readonly #names = document.createElement('div');
  readonly #renderer: () => WebGLRenderer;
  readonly #tiles = new Map<string, Tile>();
  readonly #failed = new Map<string, number>();
  #ready: (() => void)[] = [];
  #worker: Worker | null = null;
  #area = '';
  #levels: Level[] = [];
  /** この高さより近いときに、地図だけを出す。 */
  #full = 0;
  #aim: View | null = null;
  #shift = { x: 0, y: 0 };
  #checkAt = 0;
  #labels: Name[] = [];
  #labelKey = '';
  #state = '';
  /** 選択をやめて、離れている途中か。 */
  #leaving = false;
  /** 地図が見えているか、届かなかったかが変わったとき。 */
  onState: (state: '' | 'shown' | 'failed') => void = () => {};

  constructor(element: HTMLElement, renderer: () => WebGLRenderer) {
    this.#renderer = renderer;
    this.#names.className = 'map-names';
    this.#names.setAttribute('aria-hidden', 'true');
    element.append(this.#names);
  }

  /** 左右と上下の欄を避けるための、地球儀のずれ（ピクセル）。 */
  shift(x: number, y: number): void { this.#shift = { x: Math.abs(x), y: Math.abs(y) }; }

  /** view は、地域の全体が入る見え方。null は、地域を選んでいないとき。 */
  set(area: string | null, view: View | null): void {
    if (area) [this.#full, this.#aim] = [view!.altitude * 1.6, view];
    else this.#aim = null;
    if ((area ?? '') === this.#area) return;
    // 選択をやめたときは、離れて見えなくなるまで地図を残す。
    if (!area) { this.#leaving = true; return; }
    this.#clear();
    this.#leaving = false;
    this.#area = area;
    this.#levels = ((maps as unknown as Record<string, Level[]>)[area] ?? []);
  }

  /** 地図を描く仕組みを先に用意しておく。使う瞬間に用意すると、画面が一瞬止まるため。用意したものは、捨てずに残す。 */
  warm(scene: Scene, camera: Camera): void {
    const canvas = new OffscreenCanvas(1, 1);
    canvas.getContext('2d');
    const texture = new Texture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.needsUpdate = true;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(6), 2));
    this.#warmed = new Mesh(geometry, new MeshBasicMaterial({ map: texture, transparent: true, opacity: 0, depthTest: false, depthWrite: false }));
    const renderer = this.#renderer();
    void renderer.compileAsync(this.#warmed, camera, scene);
  }
  #warmed: Mesh | null = null;

  /** 地表の画像が地図に隠れるか。地域へ動いている間も含む。 */
  covers({ altitude }: View): boolean {
    return this.#area !== '' && !this.#leaving && this.#failed.size === 0 && (this.#aim !== null || altitude < this.#full * 1.3);
  }

  /** 動き終わったとき。これより後は、見えている範囲に合わせて地図を取得する。 */
  arrive(): void { this.#aim = null; this.#checkAt = 0; }

  step(tick: number, camera: Camera, view: View, height: number, width: number): void {
    if (!this.#area) return;
    this.#ready.shift()?.();
    const strength = 1 - Math.min(Math.max((view.altitude / this.#full - 1) / 1.8, 0), 1);
    if (strength === 0 && this.#leaving) { this.#clear(); this.#area = ''; this.#leaving = false; return this.#tell(''); }
    if (tick >= this.#checkAt) {
      this.#checkAt = tick + CHECK;
      for (const [key, until] of this.#failed) if (until <= tick) this.#failed.delete(key);
      if (!this.#leaving && (strength > 0 || this.#aim)) this.#want(this.#aim ?? view, height, width, tick);
    }
    const level = this.#level(view, height);
    let any = false;
    for (const tile of this.#tiles.values()) {
      if (!tile.mesh) continue;
      tile.mesh.material.opacity = strength * Math.min((tick - tile.born) / 200, 1);
      tile.mesh.visible = strength > 0 && (tile.z <= level || !this.#covered(tile, level));
      any ||= tile.mesh.visible;
    }
    this.#tell(any ? 'shown' : strength > 0 && this.#failed.size > 0 ? 'failed' : '');
    this.#label(camera, view, level, width, height, any ? strength : 0);
  }

  #tell(state: '' | 'shown' | 'failed'): void {
    if (state === this.#state) return;
    this.#state = state;
    this.onState(state);
  }

  /** 1枚の画素が、画面の画素より粗くならない段階。 */
  #level({ altitude, lat }: View, height: number): number {
    const degrees = altitude * 2 * Math.tan(25 * RAD) / RAD / height;
    const sharp = Math.min(devicePixelRatio, 2);
    const z = Math.ceil(Math.log2(360 * Math.cos(lat * RAD) / (degrees * SIZE / sharp)) - 0.15);
    return Math.min(Math.max(z, this.#levels[0][0]), this.#levels.at(-1)![0]);
  }

  #covered(tile: Tile, level: number): boolean {
    const by = 2 ** (tile.z - level);
    return Boolean(this.#tiles.get(`${level}/${Math.floor(tile.x / by)}-${Math.floor(tile.y / by)}`)?.mesh);
  }

  #want(view: View, height: number, width: number, tick: number): void {
    const degrees = view.altitude * 2 * Math.tan(25 * RAD) / RAD / height;
    const [up, side] = [degrees * (height / 2 + this.#shift.y), degrees * (width / 2 + this.#shift.x) / Math.cos(view.lat * RAD)];
    const level = this.#level(view, height);
    const first = this.#levels[0][0];
    const keys: { key: string; z: number; x: number; y: number; far: number }[] = [];
    // いちばん広い1段と、画面に合う段と、その1つ手前の段。手前の段は、細かい地図の範囲の外で見える。
    for (const [z, west, south, east, north] of this.#levels.filter(([z]) => z === first || z === level || z === level - 1)) {
      const [x0, x1] = [Math.max(view.lng - side, west), Math.min(view.lng + side, east)].map((lng) => Math.floor(column(lng, z)));
      const [y0, y1] = [Math.min(view.lat + up, north), Math.max(view.lat - up, south)].map((lat) => Math.floor(line(lat, z)));
      for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) {
        const far = Math.hypot(x + 0.5 - column(view.lng, z), y + 0.5 - line(view.lat, z));
        keys.push({ key: `${z}/${x}-${y}`, z, x, y, far: far + (z === first ? -100 : z === level ? 0 : 50) });
      }
    }
    for (const { key, z, x, y } of keys.sort((a, b) => a.far - b.far).slice(0, LIMIT)) {
      const tile = this.#tiles.get(key);
      if (tile) { tile.seen = tick; continue; }
      if (this.#failed.has(key)) continue;
      this.#tiles.set(key, { z, x, y, mesh: null, places: [], seen: tick, born: 0 });
      this.#ask({ key, url: `/map/${this.#area}/${key}.bin`, z, x, y, size: SIZE, pen: 1.4 * Math.min(devicePixelRatio, 2) });
    }
    const old = [...this.#tiles].filter(([, { seen }]) => seen < tick).sort((a, b) => a[1].seen - b[1].seen);
    for (const [key] of old.slice(0, Math.max(this.#tiles.size - LIMIT, 0))) this.#drop(key);
  }

  #ask(order: Order): void {
    if (!this.#worker) {
      const worker = this.#worker = new Worker(new URL('./streets.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<{ key: string; bitmap?: ImageBitmap; places?: Place[]; error?: string }>) => {
        this.#ready.push(() => {
          const tile = worker === this.#worker ? this.#tiles.get(data.key) : undefined;
          if (!tile || !data.bitmap) {
            data.bitmap?.close();
            if (tile) this.#fail(data.key);
            return;
          }
          this.#show(tile, data.bitmap, data.places!);
        });
      };
      // 別のスレッドを始められなかったとき。待っているものをすべて失敗にし、次の取得で始め直す。
      worker.onerror = () => {
        if (worker !== this.#worker) return;
        worker.terminate();
        this.#worker = null;
        for (const [key, { mesh }] of [...this.#tiles]) if (!mesh) this.#fail(key);
      };
    }
    this.#worker.postMessage(order);
  }

  #fail(key: string): void {
    this.#tiles.delete(key);
    this.#failed.set(key, performance.now() + RETRY);
  }

  #show(tile: Tile, bitmap: ImageBitmap, places: Place[]): void {
    const texture = new Texture(bitmap);
    // 上下は、ImageBitmap を作るときに反転してある。
    texture.flipY = false;
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    this.#renderer().initTexture(texture);
    bitmap.close();
    const parts = tile.z < 8 ? 24 : 8;
    const [positions, uvs, index]: [number[], number[], number[]] = [[], [], []];
    for (let j = 0; j <= parts; j += 1) for (let i = 0; i <= parts; i += 1) {
      const { x, y, z } = spotOf(latOf(tile.y + j / parts, tile.z), lngOf(tile.x + i / parts, tile.z));
      positions.push(x, y, z);
      uvs.push(i / parts, 1 - j / parts);
      if (i === parts || j === parts) continue;
      const at = j * (parts + 1) + i;
      index.push(at, at + parts + 1, at + 1, at + 1, at + parts + 1, at + parts + 2);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
    geometry.setIndex(index);
    tile.mesh = new Mesh(geometry, new MeshBasicMaterial({ map: texture, transparent: true, opacity: 0, depthTest: false, depthWrite: false }));
    tile.mesh.renderOrder = -0.5 + tile.z * 0.01;
    tile.places = places;
    tile.born = performance.now();
    this.object.add(tile.mesh);
    this.#labelKey = '';
  }

  /** 地名は、大きな町から順に、重ならないものだけを出す。 */
  #label(camera: Camera, view: View, level: number, width: number, height: number, strength: number): void {
    this.#names.style.opacity = String(strength);
    if (strength === 0) { if (this.#labels.length > 0) this.#wipe(); return; }
    const point = new Vector3();
    const at = (spot: Vector3): [number, number] => { point.copy(spot).project(camera); return [(point.x + 1) / 2 * width, (1 - point.y) / 2 * height]; };
    const key = [level, Math.round(Math.log(view.altitude) * 12), ...[view.lat, view.lng].map((value) => Math.round(value / view.altitude / 12)), width].join();
    if (key !== this.#labelKey) {
      this.#labelKey = key;
      this.#wipe();
      const all = [...this.#tiles.values()].filter(({ mesh, z }) => mesh && z <= level && z >= level - 1).sort((a, b) => b.z - a.z).flatMap(({ places }) => places);
      const taken: [number, number, number][] = [];
      const known = new Set<string>();
      for (const { name, lat, lng, rank, water } of all.sort((a, b) => b.rank - a.rank)) {
        if (this.#labels.length >= MOST_NAMES) break;
        const spot = spotOf(lat, lng);
        const [x, y] = at(spot);
        const half = (/^[\x20-\u024f’]+$/.test(name) ? 3.6 : 6.4) * name.length + 14;
        if (known.has(name) || x < half || y < 20 || x > width - half || y > height - 20) continue;
        if (taken.some(([a, b, c]) => Math.abs(a - x) < c + half && Math.abs(b - y) < 30)) continue;
        taken.push([x, y, half]);
        known.add(name);
        const element = document.createElement('span');
        element.textContent = name;
        element.className = water ? 'water' : rank >= 9 ? 'big' : '';
        this.#names.append(element);
        this.#labels.push({ element, spot });
      }
    }
    for (const { element, spot } of this.#labels) {
      const [x, y] = at(spot);
      element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
    }
  }

  #wipe(): void { this.#names.replaceChildren(); this.#labels = []; }

  #drop(key: string): void {
    const mesh = this.#tiles.get(key)?.mesh;
    this.#tiles.delete(key);
    if (!mesh) return;
    this.object.remove(mesh);
    mesh.material.map?.dispose();
    mesh.material.dispose();
    mesh.geometry.dispose();
  }

  #clear(): void {
    for (const key of [...this.#tiles.keys()]) this.#drop(key);
    this.#failed.clear();
    this.#ready = [];
    this.#wipe();
    this.#labelKey = '';
    this.#checkAt = 0;
    this.#worker?.terminate();
    this.#worker = null;
  }

  /** 描画の仕組みが作り直されたとき。送った後の画像は残していないので、取得し直す。 */
  restore(): void { this.#clear(); }
}
