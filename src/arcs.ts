import { geoInterpolate } from 'd3-geo';
import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, LineSegments, SRGBColorSpace, ShaderMaterial, Vector3 } from 'three';
import type { Item } from './model.ts';

const STEPS = 48;

/** 送信地点から受信地点へ、最短の経路の上に架かる弧。光が送信側から受信側へ動く。 */
export class Arcs {
  readonly object: LineSegments<BufferGeometry, ShaderMaterial>;
  readonly #points = new WeakMap<Item, Vector3[]>();
  readonly #still: boolean;

  constructor(still: boolean) {
    this.#still = still;
    this.object = new LineSegments(new BufferGeometry(), new ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uStill: { value: still ? 1 : 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute vec3 aLook;
        varying vec3 vColor;
        varying vec3 vLook;
        void main() { vColor = aColor; vLook = aLook; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uStill;
        varying vec3 vColor;
        varying vec3 vLook;
        void main() {
          float head = fract(uTime * 0.16 + vLook.y) * 1.5 - 0.1;
          float behind = head - vLook.x;
          float pulse = behind < 0.0 ? 0.0 : exp(-behind * 9.0);
          float light = mix(0.24 + pulse * 1.1, 0.5, uStill) + vLook.z * 0.8;
          vec3 color = mix(vColor, vec3(1.0), clamp(pulse * 0.55 * (1.0 - uStill) + vLook.z * 0.5, 0.0, 1.0));
          gl_FragColor = vec4(color, min(light, 1.0));
        }`,
      transparent: true, depthWrite: false, blending: AdditiveBlending,
    }));
    this.object.frustumCulled = false;
    this.object.renderOrder = 4;
  }

  points(item: Item): Vector3[] {
    let points = this.#points.get(item);
    if (!points) {
      const { from, to, km } = item.path!;
      const between = geoInterpolate([from.lon, from.lat], [to.lon, to.lat]);
      points = Array.from({ length: STEPS + 1 }, (_, step) => {
        const [lon, lat] = between(step / STEPS).map((value) => value * Math.PI / 180);
        const r = 100.4 + Math.sin(step / STEPS * Math.PI) * (4 + km / 20_000 * 38);
        return new Vector3(Math.cos(lat) * Math.sin(lon) * r, Math.sin(lat) * r, Math.cos(lat) * Math.cos(lon) * r);
      });
      this.#points.set(item, points);
    }
    return points;
  }

  set(items: Item[], chosen: string | null): void {
    const size = items.length * STEPS * 6;
    const [position, aColor, aLook] = [new Float32Array(size), new Float32Array(size), new Float32Array(size)];
    let at = 0;
    items.forEach((item, index) => {
      const { r, g, b } = new Color(item.color).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace);
      const points = this.points(item);
      for (let step = 0; step < STEPS; step += 1) for (const each of [step, step + 1]) {
        points[each].toArray(position, at);
        aColor.set([r, g, b], at);
        aLook.set([each / STEPS, (index * 0.618) % 1, item.id === chosen ? 1 : 0], at);
        at += 3;
      }
    });
    const geometry = new BufferGeometry();
    for (const [name, array] of Object.entries({ position, aColor, aLook })) geometry.setAttribute(name, new BufferAttribute(array, 3));
    this.object.geometry.dispose();
    this.object.geometry = geometry;
    this.object.visible = items.length > 0;
  }

  step(now: number): void { if (!this.#still) this.object.material.uniforms.uTime.value = now / 1000 % 10_000; }
}
