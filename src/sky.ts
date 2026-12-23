import {
  AdditiveBlending, BackSide, CanvasTexture, Color, Group, Mesh, MeshBasicMaterial, ShaderMaterial, SphereGeometry, Sprite,
  SpriteMaterial, Vector3,
} from 'three';

const GLOBE = 100;
/** 太陽までの距離。視差が目立たないよう、地球の半径の480倍の距離に描く。 */
const DISTANCE = 48_000;
/** 地球から見た太陽の視半径（度）。円盤は実際と同じ見かけの大きさで描く。 */
const SUN_RADIUS = 0.2666;
const DEGREE = Math.PI / 180;

const airVertex = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

// 視線が地球の縁にいちばん近づく点の高さと、その点での太陽の高さから、大気の明るさと色を決める。
const airFragment = /* glsl */ `
  uniform vec3 uSunDirection;
  varying vec3 vWorld;
  void main() {
    vec3 ray = normalize(vWorld - cameraPosition);
    vec3 nearest = cameraPosition - ray * dot(cameraPosition, ray);
    float height = max(length(nearest) - ${GLOBE.toFixed(1)}, 0.0);
    float sun = dot(normalize(nearest), uSunDirection);
    float toward = max(dot(ray, uSunDirection), 0.0);
    float lit = smoothstep(-0.24, 0.16, sun);
    float density = exp(-height / 0.62);
    float haze = exp(-height / 0.22);
    vec3 blue = vec3(0.16, 0.42, 1.0) * density * smoothstep(-0.20, 0.30, sun);
    vec3 dusk = vec3(1.0, 0.36, 0.10) * haze * lit * (1.0 - smoothstep(0.02, 0.30, sun));
    vec3 forward = vec3(1.0, 0.62, 0.34) * haze * lit * pow(toward, 28.0) * 2.4;
    vec3 color = blue * 0.95 + dusk * 0.55 + forward + vec3(0.02, 0.05, 0.08) * density;
    float edge = 1.0 - smoothstep(2.4, 3.4, height);
    color = (1.0 - exp(-color * 1.5)) * edge;
    gl_FragColor = vec4(color, max(max(color.r, color.g), color.b));
    #include <colorspace_fragment>
  }
`;

function glareTexture(): CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(size, size);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const r = Math.hypot(x - size / 2 + 0.5, y - size / 2 + 0.5) / (size / 2);
    const fade = Math.max(1 - r, 0) ** 2;
    const light = Math.min((0.0032 / (r * r + 0.0016) + 0.3 * Math.exp(-r * 5)) * fade, 1);
    const at = (y * size + x) * 4;
    image.data.set([255, 255, 255, Math.round(light * 255)], at);
  }
  context.putImageData(image, 0, 0);
  return new CanvasTexture(canvas);
}

/** 太陽と大気。太陽は、表示している時刻の実際の方向に描く。 */
export class Sky {
  readonly group = new Group();
  readonly direction = new Vector3(0, 0, 1);
  readonly #sun = new Group();

  constructor() {
    const air = new Mesh(new SphereGeometry(GLOBE * 1.035, 128, 64), new ShaderMaterial({
      vertexShader: airVertex, fragmentShader: airFragment, uniforms: { uSunDirection: { value: this.direction } },
      side: BackSide, blending: AdditiveBlending, transparent: true, depthWrite: false,
    }));
    const discMaterial = new MeshBasicMaterial({ color: 0xffffff });
    const disc = new Mesh(new SphereGeometry(DISTANCE * Math.tan(SUN_RADIUS * DEGREE), 32, 16), discMaterial);
    const glareMaterial = new SpriteMaterial({ map: glareTexture(), blending: AdditiveBlending, transparent: true, depthWrite: false, depthTest: false });
    const glare = new Sprite(glareMaterial);
    glare.scale.setScalar(2 * DISTANCE * Math.tan(9 * DEGREE));
    glare.renderOrder = 10;

    // 太陽が地球の縁に隠れるときに、光を弱めて赤くする。
    const high = new Color(1, 0.96, 0.88);
    const low = new Color(1, 0.5, 0.2);
    const toSun = new Vector3();
    glare.onBeforeRender = (_renderer, _scene, camera): void => {
      const distance = camera.position.length();
      toSun.copy(this.#sun.position).sub(camera.position).normalize();
      const apart = Math.acos(Math.min(Math.max(-toSun.dot(camera.position) / distance, -1), 1)) / DEGREE;
      const edge = Math.asin(Math.min(GLOBE / distance, 1)) / DEGREE;
      const above = Math.min(Math.max((apart - edge + SUN_RADIUS) / (2 * SUN_RADIUS), 0), 1);
      const clear = Math.min(Math.max((apart - edge) / 1.6, 0), 1);
      glareMaterial.opacity = above * (0.55 + 0.45 * clear);
      glareMaterial.color.lerpColors(low, high, clear);
      discMaterial.color.lerpColors(low, high, clear).lerp(new Color(1, 1, 1), 0.6);
    };
    this.#sun.add(disc, glare);
    this.group.add(air, this.#sun);
  }

  get sunPosition(): Vector3 {
    return this.#sun.position;
  }

  setDirection(direction: { x: number; y: number; z: number }): void {
    this.direction.copy(direction as Vector3).normalize();
    this.#sun.position.copy(this.direction).multiplyScalar(DISTANCE);
  }
}
