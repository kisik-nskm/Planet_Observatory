import Globe, { type GlobeInstance } from 'globe.gl';
import { geoEquirectangular, geoGraticule10, geoPath } from 'd3-geo';
import {
  BufferGeometry, CanvasTexture, DataTexture, Line, LineBasicMaterial, LinearFilter, RedFormat, RepeatWrapping,
  ShaderMaterial, UnsignedByteType, Vector3, Vector4, type Camera, type PerspectiveCamera,
} from 'three';
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { SONDE_EXAGGERATION, layerInfo, type Aurora, type Item, type Spot } from './model.ts';
import { Arcs } from './arcs.ts';
import { auroraPulse } from './pulse.ts';
import { Wind } from './flow.ts';
import { locate, shown, squash } from './orbit.ts';
import { flight, type View } from './flight.ts';
import { Lights, edgeOf, lower, type Light } from './points.ts';
import { Trails } from './trails.ts';
import { Sky } from './sky.ts';
import { Streets } from './streets.ts';
import { Surface } from './surface.ts';
import { monthOf, subsolarPoint } from './time.ts';
import { Touch } from './touch.ts';
import { FAR, NEAR, approach, limitOf, setLow, zoomed, type Zoom } from './zoom.ts';

const EARTH_RADIUS_KM = 6371;
/** 人工衛星の位置を計算し直す間隔（ミリ秒） */
const STEP = 5000;
const HOME = { lat: 24, lng: 138, altitude: 2.4 };
/** 自動回転の速さ。1周は約2分50秒。 */
const SPEED = 0.35;
const TOKYO = { lat: 35.68, lng: 139.77, altitude: 0.55 };

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

// uMap の赤は陸、緑は海岸線と国境、青は経緯線。uDay と uNight は NASA の画像で、読み込むまでは uMap だけで描く。
// uRect と uNightRect は、画像が表す範囲（左下の位置、幅と高さ）。地球全体の画像では 0, 0, 1, 1。
const fragmentShader = /* glsl */ `
  uniform sampler2D uMap;
  uniform sampler2D uDay;
  uniform sampler2D uNight;
  uniform float uPhoto;
  uniform vec4 uRect;
  uniform vec4 uNightRect;
  uniform float uAlpha;
  uniform sampler2D uAurora;
  uniform float uAuroraOn;
  uniform float uAuroraPulse;
  uniform vec3 uSunDirection;
  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vWorld;
  void main() {
    vec2 place = (vUv - uRect.xy) / uRect.zw;
    vec3 map = texture2D(uMap, place).rgb;
    vec3 normal = normalize(vNormalWorld);
    vec3 view = normalize(cameraPosition - vWorld);
    float sun = dot(normal, uSunDirection);
    float facing = max(dot(normal, view), 0.0);

    vec3 ground = mix(vec3(0.012, 0.045, 0.085), vec3(0.16, 0.19, 0.12), map.r);
    ground = mix(ground, texture2D(uDay, place).rgb, uPhoto);

    // 太陽が低いほど光が大気を長く通り、青が減って赤みが残る。
    float path = 1.0 / (max(sun, 0.0) + 0.05);
    vec3 sunlight = exp(-vec3(0.020, 0.058, 0.135) * path) * max(sun, 0.0) * 1.55;
    vec3 skylight = vec3(0.050, 0.085, 0.150) * smoothstep(-0.18, 0.25, sun);
    vec3 color = ground * (sunlight + skylight);

    // 海面に映る太陽。
    vec3 half3 = normalize(uSunDirection + view);
    float gloss = max(dot(normal, half3), 0.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(view, half3), 0.0), 5.0);
    float glint = (pow(gloss, 260.0) * 7.0 + pow(gloss, 44.0) * 0.40) * fresnel * 2.6;
    color += sunlight * glint * (1.0 - map.r);

    // 夜側は、月明かりほどの地面と街の明かり。
    float night = 1.0 - smoothstep(-0.16, 0.04, sun);
    // 街の広さまで近づくと、街の明かりの画像が画面いっぱいに広がって点が見えなくなるので、暗くする。
    float close = 1.0 - smoothstep(101.5, 112.0, length(cameraPosition));
    vec3 lamps = max(texture2D(uNight, (vUv - uNightRect.xy) / uNightRect.zw).rgb - vec3(0.018, 0.026, 0.052), 0.0) * uPhoto * mix(1.0, 0.04, close);
    color += night * (ground * vec3(0.050, 0.066, 0.100) + map.r * vec3(0.0045, 0.0065, 0.0100) + lamps * vec3(1.75, 1.35, 0.85));

    color += map.g * mix(vec3(0.030, 0.045, 0.055), vec3(0.10, 0.12, 0.12), smoothstep(-0.1, 0.2, sun));
    color += map.b * 0.010;

    // 縁に近いほど厚く見える大気。
    float rim = pow(1.0 - facing, 3.2);
    vec3 air = mix(vec3(0.62, 0.27, 0.13), vec3(0.20, 0.44, 0.95), smoothstep(-0.04, 0.20, sun));
    color += rim * air * smoothstep(-0.12, 0.24, sun) * 0.6 + pow(1.0 - facing, 2.0) * vec3(0.02, 0.05, 0.11) * smoothstep(0.0, 0.6, sun);
    color = 1.0 - exp(-color * 1.65);

    float aurora = texture2D(uAurora, vUv).r * 255.0 / 100.0 * uAuroraOn;
    float glow = smoothstep(0.02, 0.45, aurora);
    color = mix(color, mix(vec3(0.10, 0.62, 0.42), vec3(0.78, 1.0, 0.62), glow), min(glow * 1.5, 0.85) * min(uAuroraPulse, 1.0));
    color += mix(vec3(0.05, 0.55, 0.32), vec3(0.45, 0.8, 0.4), glow) * glow * max(uAuroraPulse - 1.0, 0.0);
    gl_FragColor = vec4(color, uAlpha);
    #include <colorspace_fragment>
  }
`;

function drawMap(world: Topology): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4096;
  canvas.height = 2048;
  const context = canvas.getContext('2d')!;
  const projection = geoEquirectangular().translate([2048, 1024]).scale(4096 / (2 * Math.PI)).precision(0.1);
  const path = geoPath(projection, context);
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.globalCompositeOperation = 'lighter';
  context.fillStyle = '#f00';
  context.beginPath();
  path(feature(world, world.objects.land));
  context.fill();
  context.strokeStyle = '#0f0';
  context.lineWidth = 1.6;
  context.beginPath();
  path(mesh(world, world.objects.countries as GeometryCollection));
  context.stroke();
  context.strokeStyle = '#00f';
  context.lineWidth = 1.2;
  context.beginPath();
  path(geoGraticule10());
  context.stroke();
  const texture = new CanvasTexture(canvas);
  texture.anisotropy = 8;
  return texture;
}

interface Mark {
  lat: number;
  lng: number;
  color: string;
  radius: number;
  altitude: number;
}

export class GlobeView {
  readonly #globe: GlobeInstance;
  readonly #material: ShaderMaterial;
  readonly #surface: Surface;
  readonly #streets: Streets;
  readonly #still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  readonly #element: HTMLElement;
  readonly #ringMarks = new Map<string, Mark>();
  readonly #spots = new WeakMap<Item, Light>();
  readonly #point = new Vector3();
  readonly #label = document.createElement('div');
  readonly #strings = new WeakMap<Item, Mark>();
  readonly #sky = new Sky();
  readonly #lights = new Lights(this.#still);
  readonly #sats = new Lights(true);
  readonly #arcs = new Arcs(this.#still);
  readonly #trails = new Trails(0.7);
  readonly #month = new Trails(0.9);
  /** 受信局から、電波を受信した衛星への線。#beam は選んだもの。 */
  readonly #beams = new Trails(0.45);
  readonly #beam = new Trails(1);
  readonly #tops = new WeakMap<Item, Light>();
  #beamed: Item[] = [];
  #beamOf: Item | null = null;
  #trailed: Item[] = [];
  #monthOf: Spot[] = [];
  readonly #wind = new Wind(this.#sky.direction, this.#still);
  readonly #orbit = new Line(new BufferGeometry(), new LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.55 }));
  #flying: Item[] = [];
  #flight = { from: 0, to: 0, ready: 0 };
  readonly #after = new WeakMap<Item, Vector3 | null>();
  #orbitOf = '';
  #slow = 0;
  /** 「東京付近へ」などで動いている間の、動き終わる時刻と、地表までの距離。 */
  #trip = { until: 0, altitude: 0 };
  /** 拡大縮小で目指している、地表までの距離。 */
  #goal: number | null = null;
  #zoomAt = 0;
  #limit: Zoom | null = null;
  /** それ以上拡大か縮小ができない向きが変わったとき。 */
  onLimit: (limit: Zoom | null) => void = () => {};
  /** 地球の向きを変える操作が始まったとき。 */
  onTouch: () => void = () => {};
  /** 出ている昼の画像の月（01 から 12）が変わったとき。 */
  onMonth: (month: string) => void = () => {};
  /** 街の地図が見えているか、届かなかったかが変わったとき。 */
  onMap: (state: '' | 'shown' | 'failed') => void = () => {};
  #placed: Item[] = [];
  /** 点を1つにまとめるものは、いちばん新しい1件だけを点として出し、選べるようにする。 */
  #dots: Item[] = [];
  #selected: Item | null = null;

  constructor(element: HTMLElement, world: Topology, onPick: (item: Item) => void) {
    this.#element = element;
    const empty = new DataTexture(new Uint8Array(1), 1, 1, RedFormat, UnsignedByteType);
    empty.needsUpdate = true;
    this.#material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uMap: { value: drawMap(world) },
        uAurora: { value: empty },
        uAuroraOn: { value: 0 },
        uAuroraPulse: { value: 1 },
        uDay: { value: empty },
        uNight: { value: empty },
        uPhoto: { value: 0 },
        uRect: { value: new Vector4(0, 0, 1, 1) },
        uNightRect: { value: new Vector4(0, 0, 1, 1) },
        uAlpha: { value: 1 },
        uSunDirection: { value: this.#sky.direction },
      },
    });
    this.#surface = new Surface(this.#material, world, () => this.#globe.renderer());
    this.#surface.onMonth = (month) => this.onMonth(month);

    this.#globe = new Globe(element, { animateIn: false, waitForGlobeReady: false })
      .backgroundColor('#00000000')
      .globeMaterial(this.#material)
      .showAtmosphere(false)
      .enablePointerInteraction(false)
      .pointLat('lat').pointLng('lng').pointColor('color').pointRadius('radius').pointAltitude('altitude')
      .pointResolution(6).pointsTransitionDuration(0)
      .pathPointLat((item: Item) => item.lat!).pathPointLng((item: Item) => item.lon!).pathPointAlt((item: Item) => this.#altitude(item))
      .pathColor(() => '#ffffff').pathTransitionDuration(0)
      .ringLat('lat').ringLng('lng').ringAltitude(0.003).ringMaxRadius('radius')
      .ringPropagationSpeed(1.6).ringRepeatPeriod(1500)
      .ringColor((mark: object) => {
        // 色の値は整数、透明度は小数点以下2桁で書く。それ以外は three-globe が読めず、描画が止まる。
        const value = Number.parseInt((mark as Mark).color.slice(1), 16);
        const rgb = [value >> 16, (value >> 8) & 255, value & 255].join(',');
        return (t: number) => `rgba(${rgb},${(Math.max(1 - t, 0) * 0.9).toFixed(2)})`;
      });

    // three-globe は要素の中を空にするので、その後に加える。
    this.#streets = new Streets(element, () => this.#globe.renderer());
    this.#streets.onState = (state) => this.onMap(state);
    this.#orbit.visible = false;
    this.#globe.renderer().domElement.addEventListener('webglcontextrestored', () => { this.#surface.restore(); this.#streets.restore(); });
    this.#globe.scene().add(this.#surface.object, this.#streets.object, this.#sky.group, this.#wind.object, this.#orbit, this.#arcs.object, this.#trails.object, this.#month.object, this.#beams.object, this.#beam.object, this.#sats.object, this.#lights.object);
    this.#animate();
    setTimeout(() => this.#streets.warm(this.#globe.scene(), this.#globe.camera()), 1000);
    this.#listen(onPick);
    const controls = this.#globe.controls();
    controls.autoRotateSpeed = SPEED;
    controls.minDistance = NEAR;
    controls.maxDistance = FAR;
    // ホイール、2本指、ドラッグの操作を始めたら、ボタンとキーによる拡大縮小の残りの動きはやめる。
    controls.addEventListener('start', () => { this.#goal = null; this.#land(); });
    this.#globe.pointOfView(HOME, 0);
    new ResizeObserver(() => {
      this.#globe.width(element.clientWidth).height(element.clientHeight);
    }).observe(element);
  }

  readonly #animate = (): void => {
    requestAnimationFrame(this.#animate);
    const tick = performance.now();
    this.#material.uniforms.uAuroraPulse.value = this.#still ? 1 : auroraPulse(tick);
    this.#wind.step(tick);
    this.#stepFlight(tick);
    this.#arcs.step(tick);
    this.#stepZoom(tick);
    this.#surface.step(tick, this.#globe.camera(), this.#sky.direction, this.#streets.covers(this.view));
    this.#streets.step(tick, this.#globe.camera(), this.view, this.#element.clientHeight, this.#element.clientWidth);
    if (this.#flying.length === 0) return;
    const now = Date.now() + shown.shift;
    if (now < this.#flight.from || now >= this.#flight.to + STEP) this.#fly(now);
    else if (now >= this.#flight.to) this.#advance();
    this.#prepare(Math.ceil(this.#flying.length / 120));
    this.#sats.mix((now - this.#flight.from) / STEP);
  };

  /** 人工衛星の、いまと STEP 後の位置を計算する。間は直線で動かす。 */
  #fly(now: number): void {
    this.#flight = { from: now, to: now + STEP, ready: 0 };
    for (const item of this.#flying) {
      const spot = this.#spot(item);
      const [here, next] = [this.#locate(item, now), this.#locate(item, now + STEP)];
      spot.radius = here && next ? item.radius : 0;
      if (here && next) Object.assign(spot, { position: here, next });
    }
    this.#showFlight();
  }

  /** 次の区間の終わりの位置を、フレームごとに少しずつ計算しておく。まとめて計算すると、画面が一瞬止まるため。 */
  #prepare(count: number): void {
    const until = Math.min(this.#flight.ready + count, this.#flying.length);
    for (; this.#flight.ready < until; this.#flight.ready += 1) {
      const item = this.#flying[this.#flight.ready];
      this.#after.set(item, this.#locate(item, this.#flight.to + STEP));
    }
  }

  #advance(): void {
    this.#prepare(Infinity);
    this.#flight = { from: this.#flight.to, to: this.#flight.to + STEP, ready: 0 };
    for (const item of this.#flying) {
      const spot = this.#spot(item);
      const after = this.#after.get(item);
      if (after && spot.next) Object.assign(spot, { position: spot.next, next: after });
      else spot.radius = 0;
    }
    this.#showFlight();
  }

  #showFlight(): void {
    this.#sats.set(this.#flying.map((item) => this.#spot(item)).filter(({ radius }) => radius > 0));
    this.#sats.mix(0);
  }

  #locate(item: Item, at: number): Vector3 | null {
    const fix = locate(item.orbit!.rec, at);
    return fix && new Vector3(fix.x, fix.y, fix.z).multiplyScalar(100 * (1 + squash(fix.km)));
  }

  /** 選んだ衛星が、これから1周の間に通る場所。 */
  #drawOrbit(): void {
    const chosen = this.#selected?.orbit ? this.#selected : null;
    const key = chosen ? `${chosen.id}:${Math.floor((Date.now() + shown.shift) / 60_000)}` : '';
    if (key === this.#orbitOf) return;
    this.#orbitOf = key;
    this.#orbit.visible = chosen !== null;
    if (!chosen) return;
    const now = Date.now() + shown.shift;
    const points = Array.from({ length: 241 }, (_, step) => locate(chosen.orbit!.rec, now + step / 240 * chosen.orbit!.minutes * 60_000)).filter((fix) => fix !== null)
      .map(({ x, y, z, km }) => new Vector3(x, y, z).multiplyScalar(100 * (1 + squash(km))));
    this.#orbit.geometry.dispose();
    this.#orbit.geometry = new BufferGeometry().setFromPoints(points);
  }

  setWind(wind: { speed: number; density: number } | null): void { this.#wind.set(wind); }

  #key(item: Item): string {
    return `${item.layer}:${item.point ?? item.id}`;
  }

  /** 点を選べるようにする。引きずって地球を回したときは選ばない。 */
  #listen(onPick: (item: Item) => void): void {
    const element = this.#element;
    this.#label.className = 'globe-label';
    this.#label.hidden = true;
    element.append(this.#label);
    let from: { x: number; y: number } | null = null;
    element.addEventListener('pointermove', ({ clientX, clientY, pointerType, buttons }) => {
      const item = pointerType === 'mouse' && buttons === 0 ? this.#nearest(clientX, clientY, 12) : null;
      element.classList.toggle('over', item !== null);
      this.#label.hidden = item === null;
      if (!item) return;
      const { left, top, width } = element.getBoundingClientRect();
      this.#label.textContent = item.title;
      this.#label.style.translate = clientX - left > width / 2 ? '-100% 0' : '';
      this.#label.style.left = `${clientX - left}px`;
      this.#label.style.top = `${clientY - top + 22}px`;
    });
    element.addEventListener('pointerleave', () => { this.#label.hidden = true; });
    element.addEventListener('pointerdown', ({ clientX, clientY }) => { from = { x: clientX, y: clientY }; this.#label.hidden = true; });
    element.addEventListener('click', ({ clientX, clientY, pointerType }) => {
      if (!from || Math.hypot(clientX - from.x, clientY - from.y) > 6) return;
      const item = this.#nearest(clientX, clientY, pointerType === 'touch' ? 22 : 12);
      if (item) onPick(item);
    });
    const touch = new Touch();
    element.addEventListener('pointerdown', (event) => { if (touch.down(event, this.#onEarth(event.clientX, event.clientY))) this.onTouch(); });
    element.addEventListener('pointermove', (event) => { if (touch.move(event)) this.onTouch(); });
    element.addEventListener('pointerup', (event) => touch.up(event));
    element.addEventListener('pointercancel', (event) => touch.up(event));
  }

  /** 画面上の位置が地球の上か。点や線のある宇宙の部分は含まない。 */
  #onEarth(clientX: number, clientY: number): boolean {
    const { left, top, width, height } = this.#element.getBoundingClientRect();
    const camera = this.#globe.camera();
    const ray = this.#point.set((clientX - left) / width * 2 - 1, 1 - (clientY - top) / height * 2, 0.5).unproject(camera).sub(camera.position).normalize();
    return Math.sqrt(Math.max(camera.position.lengthSq() - camera.position.dot(ray) ** 2, 0)) <= 100;
  }

  /** 画面上の位置から reach ピクセル以内で、最も近い点。地球の裏側の点は選ばない。 */
  #nearest(clientX: number, clientY: number, reach: number): Item | null {
    const { left, top, width, height } = this.#element.getBoundingClientRect();
    const camera = this.#globe.camera();
    let best: Item | null = null;
    let closest = reach;
    for (const item of this.#dots) {
      if (item.path) {
        for (const point of this.#arcs.points(item).filter((_, at) => at % 4 === 0)) {
          const seen = this.#see(point, camera, width, height);
          const distance = seen ? Math.hypot(seen.x - (clientX - left), seen.y - (clientY - top)) + 3 : Infinity;
          if (distance <= closest) [best, closest] = [item, distance];
        }
        continue;
      }
      const point = this.#project(item, camera, width, height);
      const distance = point ? Math.hypot(point.x - (clientX - left), point.y - (clientY - top)) : Infinity;
      if (distance <= closest) [best, closest] = [item, distance];
    }
    return best;
  }

  /** 指定した幅の中で、地球の左右が切れない高さ。 */
  #wholeAltitude(width: number): number {
    const aspect = width / Math.max(this.#element.clientHeight, 1);
    const half = Math.atan(Math.tan(25 * Math.PI / 180) * aspect);
    return Math.max(HOME.altitude, 1.08 / Math.sin(half) - 1);
  }

  /** 左右の画面部品を除いた範囲の中央に地球を出す。 */
  offset(x: number, y: number): void {
    this.#streets.shift(x, y);
    this.#globe.globeOffset([x, y]);
    // globe.gl がカメラへ伝えるのは少し後になる。すぐ後に点の位置を調べられるように、同じ値を直接伝える。
    const { clientWidth, clientHeight } = this.#element;
    (this.#globe.camera() as PerspectiveCamera).setViewOffset(clientWidth, clientHeight, -x, -y, clientWidth, clientHeight);
  }

  setSun(at: number): void {
    const { lat, lon } = subsolarPoint(at);
    this.#sky.setDirection(this.#globe.getCoords(lat, lon, 0));
    shown.shift = at - Date.now();
    this.#surface.setMonth(monthOf(at));
  }

  /** 太陽が画面のどこにあるか。画面の後ろ側にあるときは null。 */
  sunPoint(): { x: number; y: number } | null {
    const sun = this.#sky.sunPosition;
    const camera = this.#globe.camera().position;
    if (sun.clone().sub(camera).dot(camera) > 0) return null;
    const { lat, lng, altitude } = this.#globe.toGeoCoords(sun);
    return this.#globe.getScreenCoords(lat, lng, altitude);
  }

  #altitude(item: Item): number {
    return item.altitudeKm === undefined ? 0.004 : Math.max(item.altitudeKm, 0) / EARTH_RADIUS_KM * SONDE_EXAGGERATION;
  }

  /** 点が画面のどこにあるか。地球の裏側と縁の近くは null。 */
  screenPoint(item: Item): { x: number; y: number } | null {
    return item.lat === null || item.lon === null ? null : this.#project(item, this.#globe.camera(), this.#element.clientWidth, this.#element.clientHeight);
  }

  #project(item: Item, camera: Camera, width: number, height: number): { x: number; y: number } | null {
    if (item.path) return this.#see(this.#arcs.points(item)[24], camera, width, height);
    if (item.orbit) {
      const { position, next, radius } = this.#spot(item);
      if (radius === 0) return null;
      const point = this.#point.copy(position as Vector3);
      if (next) point.lerp(next as Vector3, Math.min(Math.max((Date.now() + shown.shift - this.#flight.from) / STEP, 0), 1));
      return this.#see(point, camera, width, height);
    }
    const spot = this.#spot(item);
    const point = this.#point.copy(spot.position as Vector3);
    const distance = camera.position.length();
    if (point.dot(camera.position) / (point.length() * distance) < edgeOf(distance)) return null;
    lower(point, distance).project(camera);
    return { x: (point.x + 1) / 2 * width + spot.shift.x, y: (1 - point.y) / 2 * height + spot.shift.y };
  }

  /** 地球から離れた点が画面のどこにあるか。地球の陰と、カメラの後ろは null。 */
  #see(place: Vector3, camera: Camera, width: number, height: number): { x: number; y: number } | null {
    const ray = place.clone().sub(camera.position);
    const nearest = Math.min(Math.max(-camera.position.dot(ray) / ray.lengthSq(), 0), 1);
    if (camera.position.clone().addScaledVector(ray, nearest).length() < 99.9) return null;
    const point = place.clone().project(camera);
    return point.z > 1 ? null : { x: (point.x + 1) / 2 * width, y: (1 - point.y) / 2 * height };
  }

  /** 吹き出しが出ている点を光らせる。value は0から1。 */
  glow(item: Item, value: number): void {
    (item.orbit ? this.#sats : this.#lights).glow(this.#key(item), value);
  }

  setAurora(aurora: Aurora | null): void {
    this.#material.uniforms.uAuroraOn.value = aurora ? 1 : 0;
    if (!aurora) return;
    const shifted = new Uint8Array(aurora.grid.length);
    for (let row = 0; row < 181; row += 1) {
      for (let lon = 0; lon < 360; lon += 1) shifted[row * 360 + ((lon + 180) % 360)] = aurora.grid[row * 360 + lon];
    }
    const texture = new DataTexture(shifted, 360, 181, RedFormat, UnsignedByteType);
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearFilter;
    texture.wrapS = RepeatWrapping;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
    this.#material.uniforms.uAurora.value.dispose();
    this.#material.uniforms.uAurora.value = texture;
  }

  setItems(items: Item[], selected: Item | null): void {
    this.#placed = items.filter((item) => item.lat !== null && item.lon !== null);
    const keys = new Set<string>();
    this.#dots = this.#placed.filter((item) => item.point === undefined || !keys.has(item.point) && keys.add(item.point));
    this.#selected = selected;
    const chosenSat = selected?.layer === 'satellite' ? selected.id : null;
    const flying = this.#placed.filter((item) => item.orbit);
    const changed = flying.length !== this.#flying.length || flying.some((item, at) => item !== this.#flying[at]);
    this.#flying = flying;
    for (const item of flying) this.#spot(item).chosen = item.id === chosenSat;
    if (changed) this.#fly(Date.now() + shown.shift);
    if (flying.length === 0) this.#sats.set([]);
    else if (!changed) this.#sats.set(flying.map((item) => this.#spot(item)).filter(({ radius }) => radius > 0));
    this.#arcs.set(this.#placed.filter((item) => item.path), selected?.layer === 'radio' ? selected.id : null);
    this.#drawTrails();
    this.#drawBeams();
    this.#drawOrbit();
    this.#draw();
  }

  /** 点の位置と色。同じ item では計算し直さない。 */
  #spot(item: Item): Light {
    let spot = this.#spots.get(item);
    if (!spot) {
      spot = {
        key: this.#key(item), color: item.color, shape: item.orbit?.kind === 'debris' ? 'speck' : layerInfo(item.layer).shape, shares: item.shares, least: item.least, chosen: false,
        apart: layerInfo(item.layer).mode === 'humanity' && item.weight === undefined, shift: { x: 0, y: 0 },
        position: this.#globe.getCoords(item.lat!, item.lon!, this.#altitude(item)),
        radius: item.altitudeKm === undefined ? 100 * item.radius * Math.PI / 180 : 0.9,
      };
      this.#spots.set(item, spot);
    }
    return spot;
  }

  /** 風船の高さを示す、地表からの細い線。同じ item には同じオブジェクトを渡す。渡し直すと、three-globe が作り直すため。 */
  #string(item: Item): Mark {
    let string = this.#strings.get(item);
    if (!string) {
      string = { lat: item.lat!, lng: item.lon!, color: '#6f9fb2', radius: 0.055, altitude: this.#altitude(item) };
      this.#strings.set(item, string);
    }
    return string;
  }

  #draw(): void {
    const chosen = this.#selected && this.#key(this.#selected);
    this.#lights.set([...this.#dots.filter((item) => !item.orbit && !item.path).map((item) => {
      const spot = this.#spot(item);
      spot.chosen = spot.key === chosen;
      return spot;
    }), ...this.#placed.flatMap((item) => (item.above ? this.#top(item) : []))]);
    const rings: Mark[] = [];
    for (const item of this.#placed) {
      if (item.magnitude === undefined || this.#still) continue;
      const key = this.#key(item);
      const ring = this.#ringMarks.get(key)
        ?? { lat: item.lat!, lng: item.lon!, color: item.color, radius: Math.min(2 + Math.max(item.magnitude, 0) * 1.3, 11), altitude: 0 };
      this.#ringMarks.set(key, ring);
      rings.push(ring);
    }
    this.#globe.pointsData(this.#placed.filter((item) => item.altitudeKm !== undefined).map((item) => this.#string(item))).ringsData(rings);
    // three-globe は、データから外した輪も描き終わるまで残す。表示しない輪はすぐに隠す。
    const shown = new Set<unknown>(rings);
    for (const [key, ring] of this.#ringMarks) if (!shown.has(ring)) this.#ringMarks.delete(key);
    this.#globe.scene().traverse((object) => {
      const { __globeObjType: type, __data: mark } = object as typeof object & { __globeObjType?: string; __data?: unknown };
      if (type === 'ring') object.visible = shown.has(mark);
    });
  }

  #places(trail: Spot[]): { x: number; y: number; z: number }[] {
    return trail.map(({ lat, lon }) => this.#globe.getCoords(lat, lon, 0.004));
  }

  /** 漂流ブイが3日間に通った位置。ブイが変わったときだけ作り直す。 */
  #drawTrails(): void {
    const trailed = this.#placed.filter((item) => item.trail);
    if (trailed.length === this.#trailed.length && trailed.every((item, at) => item === this.#trailed[at])) return;
    this.#trailed = trailed;
    this.#trails.set(trailed.map((item) => ({ color: item.color, places: this.#places(item.trail!) })));
  }

  #high({ lat, lon, km }: NonNullable<Item['above']>): { x: number; y: number; z: number } {
    return this.#globe.getCoords(lat, lon, squash(km));
  }

  /** 受信局から見えた衛星の、小さな点。 */
  #top(item: Item): Light {
    let top = this.#tops.get(item);
    if (!top) {
      top = { key: `${item.layer}-top:${item.id}`, color: item.color, shape: 'orb', least: 1.4, chosen: false, apart: false, shift: { x: 0, y: 0 }, position: this.#high(item.above!), radius: 0.35 };
      this.#tops.set(item, top);
    }
    return top;
  }

  /** 受信局から衛星への線。選んだものは、明るい線を重ねる。 */
  #drawBeams(): void {
    const beamed = this.#placed.filter((item) => item.above);
    const line = (item: Item, color: string) => ({ color, places: [this.#globe.getCoords(item.lat!, item.lon!, 0.004), this.#high(item.above!)] });
    if (beamed.length !== this.#beamed.length || beamed.some((item, at) => item !== this.#beamed[at])) {
      this.#beamed = beamed;
      this.#beams.set(beamed.map((item) => line(item, item.color)));
    }
    const chosen = this.#selected?.above ? this.#selected : null;
    if (chosen === this.#beamOf) return;
    this.#beamOf = chosen;
    this.#beam.set(chosen ? [line(chosen, '#ffffff')] : []);
  }

  /** 選んだ漂流ブイの、30日間の動き。 */
  setMonth(trail: Spot[]): void {
    if (trail === this.#monthOf) return;
    this.#monthOf = trail;
    this.#month.set([{ color: '#ffffff', places: this.#places(trail) }]);
  }

  /** 選んだ風船の軌跡。 */
  setTrack(items: Item[]): void {
    this.#globe.pathsData(items.length > 1 ? [items] : []);
  }

  setAutoRotate(on: boolean): void {
    cancelAnimationFrame(this.#slow);
    this.#globe.controls().autoRotateSpeed = SPEED;
    this.#globe.controls().autoRotate = on;
  }

  /** ゆっくり回り始め、しだいにいつもの速さにする。 */
  #startSlowly(delay: number): void {
    const controls = this.#globe.controls();
    const start = performance.now() + delay;
    const step = (): void => {
      const passed = Math.min(Math.max((performance.now() - start) / 16_000, 0), 1);
      controls.autoRotateSpeed = SPEED * (0.16 + 0.84 * passed ** 2);
      if (passed < 1) this.#slow = requestAnimationFrame(step);
    };
    step();
  }

  get prefersStill(): boolean {
    return this.#still;
  }

  /** 地域を選んだときと、選択をやめたときの動き。 */
  #move: { at: (passed: number) => View; start: number; long: number; near: number } | null = null;

  get view(): View { return this.#globe.pointOfView(); }
  get flying(): boolean { return this.#move !== null; }

  /** 地域へ動くか（area）、選ぶ前の位置へ戻る（null）。いちばん近づける距離は、離れるときは動き終わってから変える。 */
  fly(view: View, near: number, area: string | null): void {
    this.#streets.set(area, view);
    this.#goal = null;
    // 自動回転やドラッグの後に残る動きを消す。街の広さでは、わずかな動きでも画面の外へ出るため。
    const controls = this.#globe.controls();
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = true;
    // 着くまでの間は、ホイールやドラッグで途中に止まらないようにする。
    controls.enabled = false;
    const long = this.#still ? 0 : 1800;
    if (near < this.#globe.controls().minDistance) this.#setNear(near);
    this.#trip = { until: performance.now() + long, altitude: view.altitude };
    this.#move = { at: flight(this.view, view), start: performance.now(), long, near };
  }

  #setNear(near: number): void { this.#globe.controls().minDistance = near; setLow(near); }

  #stepFlight(tick: number): void {
    if (!this.#move) return;
    const { at, start, long } = this.#move;
    const passed = long === 0 ? 1 : Math.min(Math.max((tick - start) / long, 0), 1);
    this.#globe.pointOfView(at(passed), 0);
    if (passed === 1) this.#land();
  }

  #land(): void {
    if (!this.#move) return;
    this.#globe.controls().enabled = true;
    this.#streets.arrive();
    this.#setNear(this.#move.near);
    this.#move = null;
    this.#trip.until = 0;
  }

  /** 範囲 box（南、西、北、東）を、幅と高さが open の中に収める見え方。 */
  viewOf([south, west, north, east]: [number, number, number, number], open: { width: number; height: number }): View {
    const lat = (south + north) / 2;
    const rad = Math.PI / 180;
    const tall = (north - south) * rad / open.height;
    const wide = (east - west) * rad * Math.cos(lat * rad) / open.width;
    return { lat, lng: (west + east) / 2, altitude: Math.max(tall, wide) * this.#element.clientHeight / (2 * Math.tan(25 * rad)) * 1.08 };
  }

  #go(view: { lat: number; lng: number; altitude: number }, duration: number): void {
    this.#goal = null;
    this.#land();
    this.#trip = { until: performance.now() + duration, altitude: view.altitude };
    this.#globe.pointOfView(view, duration);
  }

  /** 画面の中心の場所を変えずに、1段階だけ拡大か縮小をする。 */
  zoom(zoom: Zoom): void {
    const tick = performance.now();
    const from = this.#goal ?? (tick < this.#trip.until ? this.#trip.altitude : this.#globe.pointOfView().altitude);
    this.#goal = zoomed(from, zoom);
    this.#zoomAt = tick;
  }

  /** カメラと地球の中心の距離だけを変える。向きは変えないので、自動回転と一緒に動く。 */
  #stepZoom(tick: number): void {
    const { position } = this.#globe.camera();
    if (this.#goal !== null && tick >= this.#trip.until) {
      const passed = this.#still ? Infinity : Math.max(tick - Math.max(this.#zoomAt, this.#trip.until), 0);
      const altitude = approach(position.length() / 100 - 1, this.#goal, passed);
      position.setLength(100 * (1 + altitude));
      if (altitude === this.#goal) this.#goal = null;
      this.#zoomAt = tick;
    }
    const limit = limitOf(position.length() / 100 - 1);
    if (limit === this.#limit) return;
    this.#limit = limit;
    this.onLimit(limit);
  }

  goTokyo(): void {
    this.#go(TOKYO, this.#still ? 0 : 900);
  }

  /** 幅 width の中に地球全体を収める。 */
  goWhole(width: number, first = false): void {
    const { lat, lng } = this.#globe.pointOfView();
    this.#go({ lat, lng, altitude: this.#wholeAltitude(width) }, this.#still || first ? 0 : 900);
  }

  /**
   * 太陽が地球の左の縁から出た直後の場所へ動く。自動回転では左から昼の地域が広がる。
   * open は、左右の欄などに隠れない範囲の大きさ。太陽と昼の縁が隠れないように、地球をこの範囲に収め、
   * 縦長のときは太陽を上寄りにする。
   */
  goSunrise(at: number, open: { width: number; height: number }): void {
    const sun = subsolarPoint(at);
    const altitude = this.#wholeAltitude(open.width);
    const tall = open.height > open.width;
    const apart = Math.asin(1 / (1 + altitude)) * 180 / Math.PI + 0.7;
    const up = apart * (tall ? 0.8 : 0.4);
    const side = apart * (tall ? 0.6 : 0.917);
    const lat = -sun.lat + up;
    this.#go({ lat, lng: sun.lon + 180 - side / Math.cos(lat * Math.PI / 180), altitude }, this.#still ? 0 : 1500);
    if (!this.#still) this.#startSlowly(1500);
  }

  /** most は、地域のレイヤーの点を選んだときの、いちばん遠い高さ。 */
  focus(item: Item, most?: number): void {
    if (item.lat === null || item.lon === null) return;
    if (most !== undefined) return this.#go({ lat: item.lat, lng: item.lon, altitude: Math.min(this.view.altitude, most) }, this.#still ? 0 : 900);
    const altitude = item.mic ? 0.32 : item.orbit || item.path ? Math.max(Math.min(this.#globe.pointOfView().altitude, 2.4), 1.6) : Math.max(Math.min(this.#globe.pointOfView().altitude, 1.6), NEAR / 100 - 1);
    const fix = item.orbit && locate(item.orbit.rec, Date.now() + shown.shift);
    this.#go({ lat: fix ? fix.lat : item.lat, lng: fix ? fix.lon : item.lon, altitude }, this.#still ? 0 : 900);
  }
}
