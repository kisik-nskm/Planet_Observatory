import { BufferAttribute, BufferGeometry, Color, LineBasicMaterial, LineSegments, SRGBColorSpace } from 'three';

type Place = { x: number; y: number; z: number };

/** 地表の上の、色の付いた細い線の集まり。すべての線を1回の描画で描く。 */
export class Trails {
  readonly object: LineSegments<BufferGeometry, LineBasicMaterial>;

  constructor(opacity: number) {
    this.object = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false }));
    this.object.frustumCulled = false;
    this.object.renderOrder = 4;
    this.object.visible = false;
  }

  set(lines: { color: string; places: Place[] }[]): void {
    const count = lines.reduce((sum, { places }) => sum + Math.max(places.length - 1, 0) * 2, 0);
    const [position, color] = [new Float32Array(count * 3), new Float32Array(count * 3)];
    let at = 0;
    for (const line of lines) {
      const { r, g, b } = new Color().setStyle(line.color, SRGBColorSpace);
      for (let index = 1; index < line.places.length; index += 1) for (const { x, y, z } of [line.places[index - 1], line.places[index]]) {
        position.set([x, y, z], at);
        color.set([r, g, b], at);
        at += 3;
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setAttribute('color', new BufferAttribute(color, 3));
    this.object.geometry.dispose();
    this.object.geometry = geometry;
    this.object.visible = count > 0;
  }
}
