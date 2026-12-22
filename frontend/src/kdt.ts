// Двійкові стовпці двійника (.kdt): файл стиснуто gzip уже під час збирання, бо GitHub Pages не стискає
// невідомі типи. Якщо сервер розпакував його сам (Content-Encoding), браузер отримує звичайні байти.
export async function fetchKdt(path: string, signal?: AbortSignal): Promise<Uint8Array> {
  const r = await fetch(`${import.meta.env.BASE_URL}${path}`, { signal });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  const raw = new Uint8Array(await r.arrayBuffer());
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw;
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
