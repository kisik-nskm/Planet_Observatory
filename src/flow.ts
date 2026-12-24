import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, LineSegments, ShaderMaterial, Vector3 } from 'three';

const RADIUS = 100;
const EARTH_KM = 6371;
/** 粒が太陽の側から流れ去るまでの長さ（地球の半径を100とする） */
const LENGTH = 760;
const MOST = 700;

/**
 * 太陽風の流れの模式図。粒は太陽の側から来て、地球の手前で左右に分かれる。
 * 速さは地球の大きさに対して実際と同じ縮尺、粒の数は密度に比例する。
 */
export class Wind {
  readonly object: LineSegments<BufferGeometry, ShaderMaterial>;
  #travel = 0;
  #before = 0;
  #speed = 0;
  readonly #still: boolean;

  constructor(sun: Vector3, still: boolean) {
    this.#still = still;
    const seed = new Float32Array(MOST * 6);
    const end = new Float32Array(MOST * 2);
    for (let at = 0; at < MOST; at += 1) {
      const values = [Math.sqrt(Math.random()) * 330, Math.random() * Math.PI * 2, Math.random()];
      seed.set([...values, ...values], at * 6);
      end[at * 2 + 1] = 1;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(MOST * 6), 3));
    geometry.setAttribute('aSeed', new BufferAttribute(seed, 3));
    geometry.setAttribute('aEnd', new BufferAttribute(end, 1));
    this.object = new LineSegments(geometry, new ShaderMaterial({
      uniforms: { uSun: { value: sun }, uTravel: { value: 0 }, uColor: { value: new Color('#ffb98a') } },
      vertexShader: /* glsl */ `
        attribute vec3 aSeed;
        attribute float aEnd;
        uniform vec3 uSun;
        uniform float uTravel;
        varying float vLight;
        void main() {
          float along = mod(aSeed.z * ${LENGTH.toFixed(1)} + uTravel, ${LENGTH.toFixed(1)});
          float x = 380.0 - along + aEnd * 17.0;
          float wide = sqrt(aSeed.x * aSeed.x + 230.0 * max(150.0 - x, 0.0));
          vec3 side = normalize(cross(uSun, vec3(0.0, 1.0, 0.0)));
          vec3 up = cross(side, uSun);
          vec3 place = uSun * x + (side * cos(aSeed.y) + up * sin(aSeed.y)) * wide;
          float gone = along / ${LENGTH.toFixed(1)};
          float close = distance(place, cameraPosition);
          vLight = smoothstep(0.0, 0.12, gone) * (1.0 - smoothstep(0.75, 1.0, gone)) * smoothstep(40.0, 140.0, close) * (1.0 - aEnd * 0.9);
          gl_Position = projectionMatrix * viewMatrix * vec4(place, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vLight;
        void main() { gl_FragColor = vec4(uColor, vLight); }`,
      transparent: true, depthWrite: false, blending: AdditiveBlending,
    }));
    this.object.frustumCulled = false;
    this.object.visible = false;
  }

  set(wind: { speed: number; density: number } | null): void {
    this.object.visible = wind !== null;
    if (!wind) return;
    this.#speed = wind.speed / EARTH_KM * RADIUS;
    this.object.geometry.setDrawRange(0, 2 * Math.round(Math.min(Math.max(wind.density * 45, 60), MOST)));
  }

  step(now: number): void {
    if (!this.#still) this.#travel += Math.min((now - this.#before) / 1000, 0.1) * this.#speed;
    this.#before = now;
    this.object.material.uniforms.uTravel.value = this.#travel;
  }
}
