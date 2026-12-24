// OPFS holds only public binaries. No document, prompt or response is passed
// to the installer, included in a path, cached or persisted by this module.
import { FILES, CHUNK } from './manifest.js';
export const SCOPE = 'offline-camera-translator-ai-v1';
export const BYTES = FILES.reduce((s, f) => s + f.size, 0);
export const MB = Math.ceil(BYTES / 1e6);
export async function directory(create = false, scope = SCOPE) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(scope, { create });
}
export async function valid(bytes, expected) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('') === expected;
}
export async function stored(signal, verify = false, onprogress = () => {}, pack) {
  try {
    const dir = await directory(false, pack?.scope);
    const files = [];
    let checked = 0;
    for (const asset of pack?.files ?? FILES) {
      signal?.throwIfAborted();
      const handle = await dir.getFileHandle(asset.name);
      const file = await handle.getFile();
      if (file.size !== asset.size) return null;
      if (verify) {
        for (let i = 0; i < asset.blocks.length; i++) {
          signal?.throwIfAborted();
          const data = await file.slice(i * CHUNK, (i + 1) * CHUNK).arrayBuffer();
          if (!(await valid(data, asset.blocks[i]))) return null;
          checked += data.byteLength;
          onprogress(checked / (pack?.bytes ?? BYTES));
        }
      }
      files.push(file);
    }
    return files;
  } catch (e) {
    if (e.name === 'NotFoundError') return null;
    throw e;
  }
}
export async function removeModel(scope = SCOPE) {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(scope, { recursive: true });
  } catch (e) {
    if (e.name !== 'NotFoundError') throw e;
  }
}
