// Minimal read-only ZIP reader.
//
// It reads the central directory at the end of the archive, then pulls out
// only the entries you ask for with Blob.slice(). A 5 GB export is never
// loaded into memory, and the big Activity/ dumps are never decompressed.
// Decompression uses the browser's built-in DecompressionStream, so there is
// no third-party code involved.

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX_U32 = 0xffffffff;

async function view(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

function u64(dv, offset) {
  return Number(dv.getBigUint64(offset, true));
}

async function findEndRecord(file) {
  // The EOCD record is 22 bytes plus a comment of up to 65535 bytes.
  // Read 20 extra bytes so the ZIP64 locator in front of it is included.
  const tailLength = Math.min(file.size, 22 + 65535 + 20);
  const tailStart = file.size - tailLength;
  const tail = await view(file, tailStart, file.size);

  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) !== SIG_EOCD) continue;

    let count = tail.getUint16(i + 10, true);
    let cdSize = tail.getUint32(i + 12, true);
    let cdOffset = tail.getUint32(i + 16, true);

    const locator = i - 20;
    if (locator >= 0 && tail.getUint32(locator, true) === SIG_EOCD64_LOCATOR) {
      const eocd64Offset = u64(tail, locator + 8);
      const z = await view(file, eocd64Offset, eocd64Offset + 56);
      if (z.getUint32(0, true) !== SIG_EOCD64) {
        throw new Error("This zip looks damaged. Download it again from Discord's email and try again.");
      }
      count = u64(z, 32);
      cdSize = u64(z, 40);
      cdOffset = u64(z, 48);
    }
    return { count, cdSize, cdOffset };
  }
  throw new Error("That isn't a zip file. Pick the .zip Discord emailed you.");
}

function readZip64Extra(dv, start, length, entry) {
  let p = start;
  const end = start + length;
  while (p + 4 <= end) {
    const id = dv.getUint16(p, true);
    const size = dv.getUint16(p + 2, true);
    if (id === 0x0001) {
      let q = p + 4;
      // Only the fields that overflowed in the fixed header are present, in this order.
      if (entry.size === MAX_U32) { entry.size = u64(dv, q); q += 8; }
      if (entry.compressedSize === MAX_U32) { entry.compressedSize = u64(dv, q); q += 8; }
      if (entry.localOffset === MAX_U32) { entry.localOffset = u64(dv, q); q += 8; }
      return;
    }
    p += 4 + size;
  }
}

export async function openZip(file) {
  const { count, cdSize, cdOffset } = await findEndRecord(file);
  const cd = await view(file, cdOffset, cdOffset + cdSize);
  const utf8 = new TextDecoder('utf-8');
  const entries = new Map();

  let p = 0;
  for (let n = 0; n < count; n++) {
    if (cd.getUint32(p, true) !== SIG_CENTRAL) {
      throw new Error("This zip looks damaged. Download it again from Discord's email and try again.");
    }
    const method = cd.getUint16(p + 10, true);
    const nameLength = cd.getUint16(p + 28, true);
    const extraLength = cd.getUint16(p + 30, true);
    const commentLength = cd.getUint16(p + 32, true);
    const entry = {
      method,
      compressedSize: cd.getUint32(p + 20, true),
      size: cd.getUint32(p + 24, true),
      localOffset: cd.getUint32(p + 42, true),
    };
    const nameBytes = new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLength);
    const name = utf8.decode(nameBytes).replace(/\\/g, '/');
    readZip64Extra(cd, p + 46 + nameLength, extraLength, entry);

    if (!name.endsWith('/')) entries.set(name, entry);
    p += 46 + nameLength + extraLength + commentLength;
  }

  async function stream(name) {
    const entry = entries.get(name);
    if (!entry) throw new Error(`Not in archive: ${name}`);
    const local = await view(file, entry.localOffset, entry.localOffset + 30);
    if (local.getUint32(0, true) !== SIG_LOCAL) {
      throw new Error(`This zip looks damaged. Download it again from Discord's email and try again. (Couldn't read ${name}.)`);
    }
    const dataStart = entry.localOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    const raw = file.slice(dataStart, dataStart + entry.compressedSize);

    if (entry.method === 0) return raw.stream();
    if (entry.method === 8) return raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    throw new Error(`Your browser can't unpack ${name} (compression type ${entry.method}). Extract the zip yourself and choose the folder instead.`);
  }

  return {
    paths: () => entries.keys(),
    size: (name) => entries.get(name)?.size ?? 0,
    text: async (name) => new Response(await stream(name)).text(),
    blob: async (name, type) => {
      const data = await new Response(await stream(name)).arrayBuffer();
      return new Blob([data], { type });
    },
  };
}
