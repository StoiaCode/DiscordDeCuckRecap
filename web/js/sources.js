// A "source" is whatever the user handed us: the original .zip, or the
// already-extracted folder. Both end up with the same small interface:
//   paths()  -> iterable of file paths inside the package
//   size(p)  -> uncompressed size in bytes
//   text(p)  -> Promise<string>
//   blob(p)  -> Promise<Blob>
// Everything stays a File/Blob handle until a specific path is read.

import { openZip } from './zip.js';

export async function fromZip(file) {
  return openZip(file);
}

// files: array of { path, file }
export function fromFiles(files) {
  const map = new Map();
  for (const { path, file } of files) map.set(path.replace(/\\/g, '/').replace(/^\/+/, ''), file);
  return {
    paths: () => map.keys(),
    size: (p) => map.get(p)?.size ?? 0,
    text: (p) => map.get(p).text(),
    blob: async (p, type) => {
      const f = map.get(p);
      return type ? new Blob([f], { type }) : f;
    },
  };
}

// <input type="file" webkitdirectory> gives a flat FileList with relative paths.
export function fromFileList(fileList) {
  return fromFiles(Array.from(fileList, (file) => ({ path: file.webkitRelativePath || file.name, file })));
}

// Drag-and-drop of a folder hands us FileSystemEntry objects to walk.
export async function fromDroppedEntries(entries) {
  const out = [];

  async function readAll(reader) {
    const all = [];
    // readEntries returns results in batches until it returns an empty array.
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) return all;
      all.push(...batch);
    }
  }

  async function walk(entry) {
    if (entry.isFile) {
      // Skip what we never read. Keeps huge Activity/ folders from slowing the walk.
      if (!/\.(json|csv|png|gif|webp|jpe?g)$/i.test(entry.name)) return;
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ path: entry.fullPath, file });
    } else if (entry.isDirectory) {
      if (/^activit(y|ies)$/i.test(entry.name)) return;
      for (const child of await readAll(entry.createReader())) await walk(child);
    }
  }

  for (const entry of entries) await walk(entry);
  return fromFiles(out);
}
