import { parseGkg } from './gdelt.ts';
import { unzipSingle } from './unpack.ts';

// 展開と解析は約15MBの文字列を扱うため、画面の動きを止めないように別のスレッドで行う。
addEventListener('message', async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    postMessage({ articles: parseGkg(await unzipSingle(data)) });
  } catch (error) {
    postMessage({ error: String(error) });
  }
});
