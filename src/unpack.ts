const inflate = async (bytes: BufferSource, format: CompressionFormat): Promise<string> =>
  new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format))).text();

export const gunzip = (bytes: ArrayBuffer): Promise<string> => inflate(bytes, 'gzip');

/** ファイルが1つだけ入った ZIP を展開する。形式は APPNOTE.TXT の 4.3.12 と 4.3.16。 */
export async function unzipSingle(bytes: ArrayBuffer): Promise<string> {
  const view = new DataView(bytes);
  let end = bytes.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('ZIP として読めません');
  const central = view.getUint32(end + 16, true);
  const method = view.getUint16(central + 10, true);
  const size = view.getUint32(central + 20, true);
  const local = view.getUint32(central + 42, true);
  const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
  const body = new Uint8Array(bytes, start, size);
  if (method === 0) return new TextDecoder().decode(body);
  if (method !== 8) throw new Error(`ZIP の圧縮方式 ${method} には対応していません`);
  return inflate(body, 'deflate-raw');
}
