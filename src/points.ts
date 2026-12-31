import { BufferAttribute, BufferGeometry, Color, CustomBlending, OneFactor, OneMinusSrcAlphaFactor, Points, SRGBColorSpace, ShaderMaterial, Vector2, Vector3, Matrix4, type Camera } from 'three';
import type { Shape } from './model.ts';
import { CHOSEN_REACH, LEAST, MOST, REACH, spread, type Dot } from './apart.ts';

const GLOBE = 100;
/** 地表の点の高さ（地球の半径を1とする）。近づいたときは、点と地面のずれが目立たないように低くする。 */
export function lower<T extends Vector3>(point: T, far: number): T {
  const length = point.length();
  return length > 100.41 || far >= 118 ? point : point.setLength(GLOBE + Math.max((length - GLOBE) * (far - GLOBE) / 18, 0.002));
}
/** 点が地球の手前の側にあるとみなす、向きの差の下限。 */
export const edgeOf = (far: number): number => GLOBE / far + Math.min(0.1, (1 - GLOBE / far) * 0.65);
/** 重ならない位置へ動かすとき、残りの距離が約37%になるまでの時間（ミリ秒） */
const EASE = 120;
/** 点か見る向きが変わってから、重ならない位置を計算し続けるコマの数。その後は、次に変わるまで動かさない。 */
const BUSY = 60;
const SHAPES: Record<Shape, number> = { orb: 0, ring: 1, diamond: 2, target: 3, square: 4, speck: 5, arc: 0, triangle: 6, plus: 7, drift: 8, dish: 9, disc: 10, block: 11 };

/** 色の文字列から赤・緑・青の値を求める。同じ色は計算し直さない。 */
const known = new Map<string, [number, number, number]>();
function channels(color: string): [number, number, number] {
  let values = known.get(color);
  if (!values) {
    const { r, g, b } = new Color(color).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
    known.set(color, values = [r, g, b]);
  }
  return values;
}

export interface Light {
  key: string;
  position: { x: number; y: number; z: number };
  /** 動く点の、次の位置。mix で position との間を動かす。 */
  next?: { x: number; y: number; z: number };
  color: string;
  shape: Shape;
  /** 円の中の色の割合。shape が ring のときに使う。 */
  shares?: { color: string; count: number }[];
  /** 点の半径（地球の半径を100とする長さ） */
  radius: number;
  /** 画面での半径の最小（ピクセル）。無いときは、形ごとの値を使う。 */
  least?: number;
  chosen: boolean;
  /** ほかの点と重ならないように動かす点 */
  apart: boolean;
  /** いま画面でずらしている、右と下へのピクセル数 */
  shift: { x: number; y: number };
}

const vertexShader = /* glsl */ `
  attribute vec3 aColor;
  attribute vec3 aSecond;
  attribute vec3 aThird;
  attribute vec2 aSplit;
  attribute vec4 aLook;
  attribute vec3 aNext;
  // 画面で右と下へずらすピクセル数と、半径の最小のピクセル数。
  attribute vec3 aShift;
  uniform vec2 uSize;
  uniform float uMix;
  uniform float uPixel;
  uniform float uRatio;
  uniform float uTime;
  varying vec3 vColor;
  varying vec3 vSecond;
  varying vec3 vThird;
  varying vec2 vSplit;
  varying float vShape;
  varying float vGlow;
  varying float vChosen;
  varying float vBreath;
  varying float vShow;
  const float REACH = 4.6;
  void main() {
    vColor = aColor;
    vSecond = aSecond;
    vThird = aThird;
    vSplit = aSplit;
    vShape = aLook.x;
    vGlow = aLook.y;
    vChosen = aLook.z;
    vBreath = 0.5 + 0.5 * sin(uTime * 1.3 + position.x * 1.7 + position.y * 2.3);

    // カメラから点までの線が地球を通るときは、裏側なので描かない。
    vec3 place = mix(position, aNext, uMix);
    vec3 ray = place - cameraPosition;
    float nearest = clamp(-dot(cameraPosition, ray) / dot(ray, ray), 0.0, 1.0);
    float gap = length(cameraPosition + ray * nearest) - ${GLOBE.toFixed(1)};
    vShow = smoothstep(-0.5, 0.35, gap);

    float far = length(cameraPosition);
    float high = length(place);
    if (high < 100.41 && far < 118.0) { place *= (100.0 + max((high - 100.0) * (far - 100.0) / 18.0, 0.002)) / high; ray = place - cameraPosition; }
    gl_Position = projectionMatrix * viewMatrix * vec4(place, 1.0);
    gl_Position.xy += vec2(aShift.x, -aShift.y) * 2.0 / uSize * gl_Position.w;
    float size = clamp(aLook.w * uPixel / length(ray), aShift.z, ${MOST.toFixed(1)}) * (1.0 + vGlow * 1.15) * (1.0 + vChosen * 0.35);
    gl_PointSize = 2.0 * size * REACH * uRatio;
    if (vShow < 0.01) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  varying vec3 vColor;
  varying vec3 vSecond;
  varying vec3 vThird;
  varying vec2 vSplit;
  varying float vShape;
  varying float vGlow;
  varying float vChosen;
  varying float vBreath;
  varying float vShow;
  const float REACH = 4.6;
  void main() {
    vec2 at = (gl_PointCoord * 2.0 - 1.0) * vec2(REACH, -REACH);
    float r = length(at);
    if (r > REACH) discard;
    float soft = max(fwidth(at.x), 0.02) * 1.2;
    bool ring = vShape > 0.5 && vShape < 1.5;
    bool drift = vShape > 7.5 && vShape < 8.5;
    bool dish = vShape > 8.5 && vShape < 9.5;
    bool disc = vShape > 9.5 && vShape < 10.5;
    bool block = vShape > 10.5;
    bool diamond = drift || vShape > 1.5 && vShape < 2.5;
    bool target = vShape > 2.5 && vShape < 3.5;
    bool square = vShape > 3.5 && vShape < 4.5;
    bool speck = vShape > 4.5 && vShape < 5.5;
    bool triangle = vShape > 5.5 && vShape < 6.5;
    bool plus = vShape > 6.5 && vShape < 7.5;
    bool plain = square || speck || triangle || plus || drift || dish || disc || block;

    float edge = diamond ? (abs(at.x) + abs(at.y)) * 0.80 + r * 0.06 : square || block ? max(abs(at.x), abs(at.y)) * 1.12
      : triangle ? max(abs(at.x) * 0.866 + at.y * 0.5, -at.y) * 1.55
      : plus ? min(max(abs(at.x), abs(at.y) * 2.6), max(abs(at.y), abs(at.x) * 2.6)) * 0.92
      // 上に開いたお椀。下半分の円を、点の中心へ寄せる。
      : dish ? max(length(at + vec2(0.0, -0.42)), 1.0 + (at.y - 0.42) * 1.4) : r;
    float body = 1.0 - smoothstep(1.0 - soft, 1.0 + soft, edge);
    vec3 color = vColor;
    if (ring) {
      float turn = fract(atan(at.x, at.y) / 6.2831853);
      color = turn < vSplit.x ? vColor : turn < vSplit.y ? vSecond : vThird;
    }

    // 左上から光を受ける、つやのある玉。中心ほど明るい。
    float bulge = sqrt(max(1.0 - edge * edge, 0.0));
    float light = 0.70 + 0.30 * dot(vec3(at, bulge), normalize(vec3(-0.5, 0.6, 0.62)));
    float shine = exp(-dot(at - vec2(-0.30, 0.34), at - vec2(-0.30, 0.34)) * 9.0);
    vec3 face = mix(color * light, vec3(1.0), ring || plain ? 0.0 : 0.42 * exp(-r * r * 2.0) + 0.55 * shine);
    if (ring) {
      float hole = 1.0 - smoothstep(0.50 - soft, 0.50 + soft, r);
      float ridge = exp(-pow((r - 0.76) * 5.0, 2.0));
      face = mix(color * 0.80 + ridge * 0.24, vec3(0.03, 0.06, 0.08), hole);
      face += mix(color, vec3(1.0), 0.75) * vGlow * exp(-r * r * 11.0);
    }
    float line = target ? exp(-pow((r - 1.75) / max(soft * 0.9, 0.10), 2.0)) * 0.75 : 0.0;
    float mark = vChosen * exp(-pow((r - 2.05) / max(soft, 0.14), 2.0));

    // 明るい地面の上でも見えるように、点のすぐ外側を暗くしてから光を重ねる。
    float shade = (1.0 - body) * exp(-max(edge - 1.0, 0.0) * 3.2) * 0.42;
    float fall = pow(max(1.0 - r / REACH, 0.0), 2.0);
    float halo = (1.0 - body) * fall * exp(-max(r - 1.0, 0.0) * mix(1.25, 0.55, vGlow)) * mix(speck ? 0.06 : plain ? 0.12 : 0.34 + 0.16 * vBreath, 1.25, vGlow);
    vec3 glow = mix(color, vec3(1.0), 0.18 * vGlow);
    vec3 lit = face * body + glow * (halo + line) + vec3(mark);
    float alpha = clamp(body + shade + halo * 0.45 + line + mark, 0.0, 1.0);
    // 人工衛星は数が多いので、ほかのレイヤーの点より暗くする。三角と十字、漂流ブイのひし形、アンテナのお椀も、球の点より目立たないように少し暗くする。選んだ点と、吹き出しを出した点は元の明るさにする。
    float calm = plain ? mix(square || speck ? 0.58 : disc || block ? 1.0 : 0.8, 1.0, max(vGlow, vChosen)) : 1.0;
    gl_FragColor = vec4(lit, alpha) * vShow * calm;
  }
`;

/** 地球儀の光る点。すべての点を1回の描画で描く。 */
export class Lights {
  readonly object: Points<BufferGeometry, ShaderMaterial>;
  readonly #index = new Map<string, number>();
  readonly #glow = new Map<string, number>();
  #lights: Light[] = [];
  /** 点ごとの、重ならない位置までの距離。画面では、この距離へなめらかに近づける。 */
  readonly #goals = new Map<string, Dot>();
  readonly #still: boolean;
  readonly #spot = new Vector3();
  readonly #view = new Matrix4();
  #size = 0;
  #busy = 0;
  #tick = 0;
  /** 最後に描いたときのカメラ、点の大きさの倍率、画面の大きさ。 */
  #seen: { camera: Camera; pixel: number; width: number; height: number } | null = null;

  constructor(still: boolean) {
    this.#still = still;
    const material = new ShaderMaterial({
      vertexShader, fragmentShader, uniforms: { uPixel: { value: 1 }, uRatio: { value: 1 }, uTime: { value: 0 }, uMix: { value: 0 }, uSize: { value: new Vector2(1, 1) } },
      transparent: true, depthTest: false, depthWrite: false,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    });
    this.object = new Points(new BufferGeometry(), material);
    this.object.frustumCulled = false;
    this.object.renderOrder = 5;
    this.object.onBeforeRender = (renderer, _scene, camera): void => {
      const { uPixel, uRatio, uTime, uSize } = material.uniforms;
      const canvas = renderer.domElement;
      uRatio.value = renderer.getPixelRatio();
      uPixel.value = canvas.clientHeight / 2 * camera.projectionMatrix.elements[5];
      uSize.value.set(canvas.clientWidth, canvas.clientHeight);
      this.#seen = { camera, pixel: uPixel.value, width: canvas.clientWidth, height: canvas.clientHeight };
      this.#arrange();
      if (!still) uTime.value = performance.now() / 1000;
    };
  }

  /** 点どうしが画面で重ならないように、重なる点を動かす。 */
  #arrange(): void {
    if (!this.#seen || !this.#lights.some(({ apart }) => apart)) return;
    const { camera, pixel, width, height } = this.#seen;
    const view = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!view.equals(this.#view) || width * height !== this.#size) this.#busy = BUSY;
    this.#view.copy(view);
    this.#size = width * height;
    if (this.#busy === 0) return;
    this.#busy -= 1;
    const tick = performance.now();
    const rest = this.#still || this.#busy === 0 ? 0 : Math.exp(-(tick - this.#tick) / EASE);
    this.#tick = tick;
    const far = camera.position.length();
    const first = this.#goals.size === 0;
    const dots: Dot[] = [];
    for (const { key, apart, position, shape, radius, least, chosen } of this.#lights) {
      if (!apart) continue;
      const spot = this.#spot.set(position.x, position.y, position.z);
      // 地球の裏側と縁の近くの点は選べないので、計算に入れない。
      if (spot.dot(camera.position) / (spot.length() * far) < edgeOf(far)) { this.#goals.delete(key); continue; }
      const size = Math.min(Math.max(radius * pixel / spot.distanceTo(camera.position), least ?? LEAST[shape]), MOST) * (1 + (this.#glow.get(key) ?? 0) * 1.15) * (chosen ? 1.35 : 1);
      lower(spot, far).applyMatrix4(view);
      const { dx, dy } = this.#goals.get(key) ?? { dx: 0, dy: 0 };
      const dot = { x: (spot.x + 1) / 2 * width, y: (1 - spot.y) / 2 * height, half: size * (chosen ? CHOSEN_REACH : REACH[shape]), dx, dy };
      this.#goals.set(key, dot);
      dots.push(dot);
    }
    spread(dots, first ? 80 : 2);
    const shifts = this.object.geometry.getAttribute('aShift') as BufferAttribute;
    for (const { key, apart, shift } of this.#lights) {
      if (!apart) continue;
      const { dx, dy } = this.#goals.get(key) ?? { dx: 0, dy: 0 };
      const keep = first ? 0 : rest;
      shift.x = dx + (shift.x - dx) * keep;
      shift.y = dy + (shift.y - dy) * keep;
      shifts.setXY(this.#index.get(key)!, shift.x, shift.y);
    }
    shifts.needsUpdate = true;
  }

  /** 大きい点から順に描き、小さい点が隠れないようにする。 */
  set(lights: Light[]): void {
    const sorted = [...lights].sort((a, b) => Number(a.chosen) - Number(b.chosen) || b.radius - a.radius);
    const count = sorted.length;
    const data = { position: new Float32Array(count * 3), aNext: new Float32Array(count * 3), aColor: new Float32Array(count * 3), aSecond: new Float32Array(count * 3), aThird: new Float32Array(count * 3), aSplit: new Float32Array(count * 2), aLook: new Float32Array(count * 4), aShift: new Float32Array(count * 3) };
    // 取得し直して作り直した点は、ずらしている位置から続ける。
    const before = new Map(this.#lights.map(({ key, shift }) => [key, shift]));
    for (const light of lights) Object.assign(light.shift, before.get(light.key));
    this.#lights = lights;
    this.#busy = BUSY;
    const keys = new Set(lights.map(({ key }) => key));
    for (const key of this.#goals.keys()) if (!keys.has(key)) this.#goals.delete(key);
    this.#index.clear();
    sorted.forEach((light, at) => {
      this.#index.set(light.key, at);
      const shares = light.shares ?? [];
      const total = shares.reduce((sum, share) => sum + share.count, 0);
      const colors = [0, 1, 2].map((index) => shares[index]?.color ?? light.color);
      data.position.set([light.position.x, light.position.y, light.position.z], at * 3);
      data.aShift.set([light.shift.x, light.shift.y, light.least ?? LEAST[light.shape]], at * 3);
      const next = light.next ?? light.position;
      data.aNext.set([next.x, next.y, next.z], at * 3);
      [data.aColor, data.aSecond, data.aThird].forEach((array, index) => array.set(channels(colors[index]), at * 3));
      const first = total > 0 ? shares[0].count / total : 1;
      data.aSplit.set([first, total > 0 ? first + (shares[1]?.count ?? 0) / total : 1], at * 2);
      data.aLook.set([SHAPES[light.shape], this.#glow.get(light.key) ?? 0, Number(light.chosen), light.radius], at * 4);
    });
    const geometry = new BufferGeometry();
    for (const [name, array] of Object.entries(data)) geometry.setAttribute(name, new BufferAttribute(array, name === 'aSplit' ? 2 : name === 'aLook' ? 4 : 3));
    this.object.geometry.dispose();
    this.object.geometry = geometry;
    // three は、描く直前に変えた値を次のコマから使う。入れ替えた直後のコマで点が重ならないように、ここでも動かす。
    this.#arrange();
  }

  mix(value: number): void { this.object.material.uniforms.uMix.value = value; }

  /** 吹き出しが出ている点を光らせる。value は0から1。 */
  glow(key: string, value: number): void {
    this.#busy = BUSY;
    if (value > 0) this.#glow.set(key, value);
    else this.#glow.delete(key);
    const at = this.#index.get(key);
    const look = this.object.geometry.getAttribute('aLook') as BufferAttribute | undefined;
    if (at === undefined || !look) return;
    look.setY(at, value);
    look.needsUpdate = true;
  }
}
