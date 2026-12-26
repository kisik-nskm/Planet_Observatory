// NASA の昼（12か月）と夜の画像から、public/surface/ の地表の画像を作り直す。ふだんは使わない。
// 使い方： node scripts/make-surface.mjs <元の画像のフォルダ> [01 02 … 12 night]
//
// 元の画像は、名前を変えずにフォルダへ保存しておく。
//   昼： https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry
//        world.topo.bathy.2004MM.3x21600x10800.jpg（MM は月）
//   夜： https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps  BlackMarble_2016_3km.jpg
// 画像の変換に使う sharp 0.35.6 は、環境変数 AGENT_TOOLS のフォルダの sharp-0.35.6 に入れておく。

import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { COLS, CORE, EDGE, ROWS, SIZE } from '../src/tiles.ts';

const tools = process.env.AGENT_TOOLS ?? 'C:/Users/kazts/CodexProjects/_tools';
const sharp = createRequire(import.meta.url)(join(tools, 'sharp-0.35.6/node_modules/sharp'));
sharp.cache(false);
const free = { limitInputPixels: false };
const [folder, ...asked] = process.argv.slice(2);
if (!folder) throw new Error('元の画像のフォルダを指定してください');
const months = Array.from({ length: 12 }, (_, at) => String(at + 1).padStart(2, '0'));
const names = asked.length > 0 ? asked : [...months, 'night'];

for (const name of names) {
  const source = join(folder, name === 'night' ? 'BlackMarble_2016_3km.jpg' : `world.topo.bathy.2004${name}.3x21600x10800.jpg`);
  const out = join('public/surface', name);
  await mkdir(out, { recursive: true });
  await sharp(source, free).resize(4096, 2048).webp({ quality: 82 }).toFile(`${out}.webp`);
  const raw = (image) => image.raw().toBuffer({ resolveWithObject: true });
  // 隣の画像との境目が見えないように、周りの EDGE 画素を重ねて切り出す。左右は地球の反対側へつながる。
  const whole = await raw(sharp(source, free).resize(COLS * CORE, ROWS * CORE));
  const wide = await raw(sharp(whole.data, { raw: whole.info, ...free }).extend({ left: EDGE, right: EDGE, extendWith: 'repeat' }));
  const { data, info } = await raw(sharp(wide.data, { raw: wide.info, ...free }).extend({ top: EDGE, bottom: EDGE, extendWith: 'copy' }));
  let bytes = 0;
  for (let row = 0; row < ROWS; row += 1) {
    const files = await Promise.all(Array.from({ length: COLS }, (_, col) => sharp(data, { raw: info, ...free })
      .extract({ left: col * CORE, top: row * CORE, width: SIZE, height: SIZE })
      .webp({ quality: 75 }).toFile(join(out, `${col}-${row}.webp`))));
    bytes += files.reduce((sum, { size }) => sum + size, 0);
  }
  console.log(name, COLS * ROWS, bytes);
}
