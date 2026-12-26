import { geoEquirectangular, geoGraticule10, geoPath, type GeoContext, type GeoPermissibleObjects } from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { COLS, CORE, EDGE, SIZE } from './tiles.ts';

const WIDTH = COLS * CORE;
/** 線を分ける長さ（点の数）。画像の範囲に入る部分だけを描くため。 */
const STEP = 64;

interface Run { points: number[]; closed: boolean; box: [number, number, number, number] }
interface Part { color: string; width: number; runs: Run[] }

/** 描く代わりに、線の座標を集める。fill が false のときは、短い線に分ける。 */
class Recorder implements GeoContext {
  readonly runs: Run[] = [];
  readonly #fill: boolean;
  #run: Run | null = null;

  constructor(fill: boolean) { this.#fill = fill; }

  beginPath(): void {}
  arc(): void {}
  moveTo(x: number, y: number): void {
    this.#run = { points: [], closed: false, box: [Infinity, Infinity, -Infinity, -Infinity] };
    this.runs.push(this.#run);
    this.lineTo(x, y);
  }
  lineTo(x: number, y: number): void {
    const run = this.#run!;
    run.points.push(x, y);
    const { box } = run;
    [box[0], box[1], box[2], box[3]] = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
    if (!this.#fill && run.points.length >= STEP * 2) this.moveTo(x, y);
  }
  closePath(): void { this.#run!.closed = true; }
}

/** 拡大したときの、陸の範囲（赤）、海岸線と国境（緑）、経緯線（青）。src/globe.ts の drawMap を、細かい画像の1枚ずつの範囲で描く。 */
export class Lines {
  readonly #canvas = document.createElement('canvas');
  readonly #world: Topology;
  readonly #parts: Part[] = [];

  constructor(world: Topology) {
    this.#world = world;
    this.#canvas.width = SIZE;
    this.#canvas.height = SIZE;
  }

  /** 線の座標の計算を、種類ごとに1つ進める。残りがあれば true。 */
  prepare(): boolean {
    const make = [
      (): Part => ({ color: '#f00', width: 0, runs: this.#record(feature(this.#world, this.#world.objects.land), true) }),
      (): Part => ({ color: '#0f0', width: 1.6, runs: this.#record(mesh(this.#world, this.#world.objects.countries as GeometryCollection), false) }),
      (): Part => ({ color: '#00f', width: 1.2, runs: this.#record(geoGraticule10(), false) }),
    ];
    if (this.#parts.length < make.length) this.#parts.push(make[this.#parts.length]());
    return this.#parts.length < make.length;
  }

  #record(shape: GeoPermissibleObjects, fill: boolean): Run[] {
    const projection = geoEquirectangular().translate([WIDTH / 2, WIDTH / 4]).scale(WIDTH / (2 * Math.PI)).precision(0.4);
    const recorder = new Recorder(fill);
    geoPath(projection, recorder)(shape);
    return recorder.runs;
  }

  draw(tile: number): Promise<ImageBitmap> {
    while (this.prepare());
    const [left, top] = [tile % COLS * CORE - EDGE, Math.floor(tile / COLS) * CORE - EDGE];
    const context = this.#canvas.getContext('2d')!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalCompositeOperation = 'source-over';
    context.fillStyle = '#000';
    context.fillRect(0, 0, SIZE, SIZE);
    context.globalCompositeOperation = 'lighter';
    context.setTransform(1, 0, 0, 1, -left, -top);
    for (const { color, width, runs } of this.#parts) {
      context.beginPath();
      for (const { points, closed, box } of runs) {
        if (box[0] > left + SIZE + 2 || box[2] < left - 2 || box[1] > top + SIZE + 2 || box[3] < top - 2) continue;
        context.moveTo(points[0], points[1]);
        for (let at = 2; at < points.length; at += 2) context.lineTo(points[at], points[at + 1]);
        if (closed) context.closePath();
      }
      context.fillStyle = context.strokeStyle = color;
      context.lineWidth = width;
      if (width === 0) context.fill();
      else context.stroke();
    }
    return createImageBitmap(this.#canvas, { imageOrientation: 'flipY' });
  }
}
