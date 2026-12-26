import { gather } from './fires.ts';

// 2つのファイルで約6MBの文字列を扱うため、画面の動きを止めないように別のスレッドで行う。
addEventListener('message', ({ data }: MessageEvent<{ files: string[]; from: number }>) => {
  try {
    postMessage({ cells: gather(data.files, data.from) });
  } catch (error) {
    postMessage({ error: String(error) });
  }
});
