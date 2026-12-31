import {
  Group, Mesh, RepeatWrapping, SRGBColorSpace, ShaderMaterial, SphereGeometry, Texture, Vector3, Vector4,
  type Camera, type WebGLRenderer,
} from 'three';
import type { Topology } from 'topojson-specification';
import { Lines } from './lines.ts';
import { COLS, CORE, EDGE, LIMIT, ROWS, SIZE, START, STOP, visibleTiles } from './tiles.ts';

/** 届かなかった画像を、次に取得するまでの時間（ミリ秒） */
const RETRY = 60_000;
/** 細かい画像に替わるまでの時間（ミリ秒） */
const FADE = 250;
/** 見えている範囲を調べ直す間隔（ミリ秒） */
const CHECK = 200;

function textureOf(bitmap: ImageBitmap, color: boolean): Texture {
  const texture = new Texture(bitmap);
  // 上下は、ImageBitmap を作るときに反転してある。
  texture.flipY = false;
  if (color) texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

async function load(url: string, signal?: AbortSignal): Promise<Texture> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${url}：${response.status}`);
  return textureOf(await createImageBitmap(await response.blob(), { imageOrientation: 'flipY' }), true);
}

interface Tile {
  mesh: Mesh<SphereGeometry, ShaderMaterial>;
  center: Vector3;
  stop: AbortController;
  textures: Texture[];
  /** 夜の画像を求めたか */
  night: boolean;
  seen: number;
}

/**
 * 地表の画像。ふだんは昼と夜の1枚ずつを出し、拡大したときだけ、見えている範囲に細かい画像を重ねる。
 * 届かない画像があるときは、すでに出ているものを出し続ける。
 */
export class Surface {
  readonly object = new Group();
  readonly #base: ShaderMaterial;
  readonly #renderer: () => WebGLRenderer;
  readonly #lines: Lines;
  readonly #tiles = new Map<number, Tile>();
  readonly #failed = new Map<number, number>();
  /** 届いた画像を、1コマに1枚ずつ画面へ送る。まとめて送ると、画面が一瞬止まるため。 */
  #ready: (() => void)[] = [];
  #night: Promise<Texture> | null = null;
  #wanted = '';
  #shown = '';
  #retryAt = 0;
  #checkAt = 0;
  #tick = 0;
  /** 出ている昼の画像の月が変わったとき。 */
  onMonth: (month: string) => void = () => {};

  constructor(base: ShaderMaterial, world: Topology, renderer: () => WebGLRenderer) {
    this.#base = base;
    this.#lines = new Lines(world);
    this.#renderer = renderer;
  }

  /** month は 01 から 12。 */
  setMonth(month: string): void {
    if (month === this.#wanted && (month === this.#shown || performance.now() < this.#retryAt)) return;
    this.#wanted = month;
    this.#retryAt = Infinity;
    if (month !== this.#shown) void this.#loadMonth(month);
  }

  async #loadMonth(month: string): Promise<void> {
    const night = this.#night ??= load('/surface/night.webp');
    try {
      const [day, dark] = await Promise.all([load(`/surface/${month}.webp`), night]);
      if (month !== this.#wanted) return day.dispose();
      const { uDay, uNight, uPhoto } = this.#base.uniforms;
      day.wrapS = dark.wrapS = RepeatWrapping;
      if (!this.#shown) this.#prepare();
      const old = uDay.value as Texture;
      [uDay.value, uNight.value] = [day, dark];
      if (this.#shown) old.dispose();
      uPhoto.value = 1;
      this.#shown = month;
      this.#clear();
      this.onMonth(month);
    } catch {
      console.warn('地球の画像を読み込めませんでした');
      if (month === this.#wanted) this.#retryAt = performance.now() + RETRY;
      night.catch(() => { if (this.#night === night) this.#night = null; });
    }
  }

  /** 拡大したときに画面が止まらないように、線の座標を先に少しずつ計算しておく。 */
  #prepare(): void {
    setTimeout(() => { if (this.#lines.prepare()) this.#prepare(); }, 500);
  }

  /** 画面のコマごとに呼ぶ。sun は太陽の方向。hidden は、地域の地図に隠れて見えないか。 */
  step(tick: number, camera: Camera, sun: Vector3, hidden: boolean): void {
    const passed = Math.min(tick - this.#tick, 100);
    this.#tick = tick;
    const distance = camera.position.length();
    const leaving = distance > STOP;
    this.#ready.shift()?.();
    for (const [id, { mesh, textures }] of this.#tiles) {
      if (textures.length === 0 && !leaving) continue;
      const { uAlpha } = mesh.material.uniforms;
      uAlpha.value = Math.min(Math.max(uAlpha.value + (leaving ? -passed : mesh.visible ? passed : 0) / FADE, 0), 1);
      if (leaving && uAlpha.value === 0) this.#drop(id);
    }
    if (!this.#shown || distance > (this.#tiles.size > 0 ? STOP : START) || tick < this.#checkAt || hidden) return;
    this.#checkAt = tick + CHECK;
    const seen = visibleTiles(camera).slice(0, LIMIT);
    for (const id of seen) {
      const tile = this.#tiles.get(id);
      if (tile) tile.seen = tick;
    }
    for (const [id, tile] of this.#tiles) if (!tile.mesh.visible && tile.seen < tick) this.#drop(id);
    for (const id of seen) {
      if (!this.#tiles.has(id) && (this.#failed.get(id) ?? 0) <= tick) this.#open(id, tick);
      const tile = this.#tiles.get(id);
      // 1枚の範囲に夜の部分が無いときは、夜の画像を取得しない。
      if (tile && !tile.night && tile.center.dot(sun) < 0.32) void this.#addNight(id, tile);
    }
  }

  #open(id: number, tick: number): void {
    if (this.#tiles.size >= LIMIT) this.#drop([...this.#tiles].reduce((a, b) => (b[1].seen < a[1].seen ? b : a))[0]);
    const [col, row] = [id % COLS, Math.floor(id / COLS)];
    const [across, down] = [2 * Math.PI / COLS, Math.PI / ROWS];
    // 元の球よりわずかに大きくして、手前に描く。
    const geometry = new SphereGeometry(100.05, 16, 16, col * across, across, row * down, down);
    // 1枚の範囲の中の位置を、地球全体での位置に直す。
    const uv = geometry.attributes.uv;
    for (let at = 0; at < uv.count; at += 1) uv.setXY(at, (col + uv.getX(at)) / COLS, 1 - (row + 1 - uv.getY(at)) / ROWS);
    const { uniforms, vertexShader, fragmentShader } = this.#base;
    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      uniforms: {
        ...uniforms,
        uMap: { value: null },
        uDay: { value: null },
        uNight: { value: uniforms.uNight.value },
        uRect: { value: this.#rect(col, row) },
        uNightRect: { value: new Vector4(0, 0, 1, 1) },
        uAlpha: { value: 0 },
      },
    });
    const mesh = new Mesh(geometry, material);
    mesh.rotation.y = -Math.PI / 2;
    mesh.renderOrder = -1;
    mesh.visible = false;
    const [turn, tilt] = [(col + 0.5) * across - Math.PI, (row + 0.5) * down];
    const center = new Vector3(Math.sin(tilt) * Math.sin(turn), Math.cos(tilt), Math.sin(tilt) * Math.cos(turn));
    const tile: Tile = { mesh, center, stop: new AbortController(), textures: [], night: false, seen: tick };
    this.#tiles.set(id, tile);
    this.object.add(mesh);
    void this.#fill(id, tile);
  }

  /** 1枚の画像が表す範囲。左下の位置と、幅と高さ。周りの重なりを含む。 */
  #rect(col: number, row: number): Vector4 {
    const edge = EDGE / CORE;
    return new Vector4((col - edge) / COLS, 1 - (row + 1 + edge) / ROWS, SIZE / CORE / COLS, SIZE / CORE / ROWS);
  }

  #url(name: string, id: number): string {
    return `/surface/${name}/${id % COLS}-${Math.floor(id / COLS)}.webp`;
  }

  async #fill(id: number, tile: Tile): Promise<void> {
    try {
      const day = await load(this.#url(this.#shown, id), tile.stop.signal);
      this.#send(id, tile, day, (uniforms) => { uniforms.uDay.value = day; });
      this.#ready.push(() => {
        if (this.#tiles.get(id) !== tile) return;
        void this.#lines.draw(id).then((bitmap) => {
          const map = textureOf(bitmap, false);
          this.#send(id, tile, map, (uniforms) => { uniforms.uMap.value = map; tile.mesh.visible = true; });
        });
      });
    } catch {
      if (this.#tiles.get(id) !== tile) return;
      this.#failed.set(id, performance.now() + RETRY);
      this.#drop(id);
    }
  }

  async #addNight(id: number, tile: Tile): Promise<void> {
    tile.night = true;
    try {
      const night = await load(this.#url('night', id), tile.stop.signal);
      this.#send(id, tile, night, (uniforms) => {
        uniforms.uNight.value = night;
        uniforms.uNightRect.value = uniforms.uRect.value;
      });
    } catch {
      // 地球全体の夜の画像を出し続ける。
      setTimeout(() => { tile.night = false; }, RETRY);
    }
  }

  #send(id: number, tile: Tile, texture: Texture, use: (uniforms: ShaderMaterial['uniforms']) => void): void {
    const close = (): void => (texture.image as ImageBitmap).close();
    this.#ready.push(() => {
      if (this.#tiles.get(id) !== tile) return close();
      this.#renderer().initTexture(texture);
      close();
      tile.textures.push(texture);
      use(tile.mesh.material.uniforms);
    });
  }

  #drop(id: number): void {
    const tile = this.#tiles.get(id);
    if (!tile) return;
    this.#tiles.delete(id);
    tile.stop.abort();
    this.object.remove(tile.mesh);
    tile.mesh.geometry.dispose();
    tile.mesh.material.dispose();
    for (const texture of tile.textures) texture.dispose();
  }

  #clear(): void {
    for (const id of [...this.#tiles.keys()]) this.#drop(id);
    this.#failed.clear();
    this.#ready = [];
    this.#checkAt = 0;
  }

  /** 描画の仕組みが作り直されたとき。送った後の細かい画像は残していないので、取得し直す。 */
  restore(): void { this.#clear(); }
}
