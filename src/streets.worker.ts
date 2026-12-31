import { PbfReader } from 'pbf';
import { VectorTile, type VectorTileLayer } from '@mapbox/vector-tile';
import { latOf, lngOf } from './mercator.ts';

export interface Place { name: string; rank: number; lat: number; lng: number; water: boolean }
export interface Order { key: string; url: string; z: number; x: number; y: number; size: number; pen: number }

const LAND = '#1b282e';
const WATER = '#174a66';
const PARK = '#1d3b30';
/** 道の種類ごとの色と太さ（画面の画素）。先に書いたものを下に描く。 */
const ROADS: [string, string, number][] = [['minor_road', '#33434a', 0.8], ['rail', '#59516b', 0.9], ['major_road', '#56666d', 1.3], ['highway', '#8b8263', 2]];

function trace(context: OffscreenCanvasRenderingContext2D, layer: VectorTileLayer | undefined, size: number, type: number, wants: (kind: unknown) => boolean = () => true): boolean {
  context.beginPath();
  if (!layer) return false;
  const scale = size / layer.extent;
  let any = false;
  for (let at = 0; at < layer.length; at += 1) {
    const shape = layer.feature(at);
    if (shape.type !== type || !wants(shape.properties.kind)) continue;
    any = true;
    for (const line of shape.loadGeometry()) {
      line.forEach(({ x, y }, index) => (index === 0 ? context.moveTo(x * scale, y * scale) : context.lineTo(x * scale, y * scale)));
      if (type === 3) context.closePath();
    }
  }
  return any;
}

function placesOf(layer: VectorTileLayer | undefined, { z, x, y }: Order, water: boolean): Place[] {
  const places: Place[] = [];
  for (let at = 0; at < (layer?.length ?? 0); at += 1) {
    const shape = layer!.feature(at);
    const { name, rank, kind } = shape.properties;
    if (!name || /\bbras\b/i.test(String(name)) || shape.type === 3 || shape.type === 2 && kind !== 'river') continue;
    const parts = shape.loadGeometry();
    // 川の名前は、1枚の中でいちばん長い部分の中ほどに出す。
    const part = parts.reduce((a, b) => (b.length > a.length ? b : a));
    const { x: px, y: py } = part[Math.floor(part.length / 2)];
    // 隣の1枚と重なる部分にあるものは、隣で数える。
    if (px < 0 || py < 0 || px >= layer!.extent || py >= layer!.extent) continue;
    places.push({ name: String(name), rank: Number(rank ?? (kind === 'river' ? 8.5 : 0)), lat: latOf(y + py / layer!.extent, z), lng: lngOf(x + px / layer!.extent, z), water });
  }
  return places;
}

// 1枚に数千本の線があるため、画面の動きを止めないように別のスレッドで描く。
addEventListener('message', async ({ data: order }: MessageEvent<Order>) => {
  const { key, url, size, pen } = order;
  try {
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`${url}：${response.status}`);
    const bytes = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const { layers } = new VectorTile(new PbfReader(bytes));
    const canvas = new OffscreenCanvas(size, size);
    const context = canvas.getContext('2d')!;
    context.fillStyle = WATER;
    context.fillRect(0, 0, size, size);
    context.lineJoin = context.lineCap = 'round';
    context.fillStyle = LAND;
    trace(context, layers.earth, size, 3);
    context.fill();
    context.fillStyle = PARK;
    trace(context, layers.landuse, size, 3);
    context.fill();
    context.fillStyle = context.strokeStyle = WATER;
    trace(context, layers.water, size, 3);
    context.fill();
    context.lineWidth = 1.2 * pen;
    trace(context, layers.water, size, 2, (kind) => kind === 'river' || kind === 'canal');
    context.stroke();
    for (const [name, color, width] of ROADS) {
      if (!trace(context, layers.roads, size, 2, (kind) => kind === name)) continue;
      context.strokeStyle = color;
      context.lineWidth = width * pen;
      context.stroke();
    }
    context.strokeStyle = '#a9b6bb';
    context.lineWidth = pen;
    context.setLineDash([5 * pen, 4 * pen]);
    trace(context, layers.boundaries, size, 2);
    context.stroke();
    const bitmap = await createImageBitmap(canvas, { imageOrientation: 'flipY' });
    postMessage({ key, bitmap, places: [...placesOf(layers.places, order, false), ...placesOf(layers.water, order, true)] }, { transfer: [bitmap] });
  } catch (error) {
    postMessage({ key, error: String(error) });
  }
});
