import ReactNativeBlobUtil from 'react-native-blob-util';
import {Inflate, strFromU8} from 'fflate';
import {decodeBase64} from '../network/bytes';
import {statReadable} from '../utils/fileBytes';

type ZipEntryInfo = {method: number; flags: number; packedSize: number; size: number; offset: number; nameLen: number; extraLen: number};

export interface ZipReader {
  names: string[];
  has: (name: string) => boolean;
  read: (name: string) => Promise<Uint8Array | undefined>;
}

type RangeReader = (start: number, end: number) => Promise<Uint8Array>;

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const TAIL_BYTES = 65557;
const MAX32 = 0xffffffff;
const MAX_ENTRY_BYTES = 512 * 1024 * 1024;
const RATIO_FLOOR = 1024 * 1024;
const MAX_RATIO = 200;
const INFLATE_SLICE = 16384;

const inflateExactly = (data: Uint8Array, size: number): Uint8Array => {
  const out = new Uint8Array(size);
  let at = 0;
  const stream = new Inflate(chunk => {
    if (at + chunk.length > size) throw new Error('zip entry larger than stated');
    out.set(chunk, at);
    at += chunk.length;
  });
  if (data.length === 0) stream.push(data, true);
  for (let i = 0; i < data.length; i += INFLATE_SLICE) stream.push(data.subarray(i, i + INFLATE_SLICE), i + INFLATE_SLICE >= data.length);
  if (at !== size) throw new Error('bad zip entry');
  return out;
};

const u16 = (b: Uint8Array, i: number): number => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number): number => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u64 = (b: Uint8Array, i: number): number => u32(b, i) + u32(b, i + 4) * 4294967296;

export const openZip = async (size: number, readRange: RangeReader): Promise<ZipReader> => {
  const tailStart = Math.max(0, size - TAIL_BYTES);
  const tail = await readRange(tailStart, size);
  const within = (offset: number, length: number): Uint8Array | null =>
    offset >= tailStart && offset + length <= size ? tail.subarray(offset - tailStart, offset - tailStart + length) : null;
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) === EOCD) { end = i; break; }
  }
  if (end < 0) throw new Error('not a zip file');
  let count = u16(tail, end + 10);
  let dirSize = u32(tail, end + 12);
  let dirOffset = u32(tail, end + 16);
  if (count === 0xffff || dirSize === MAX32 || dirOffset === MAX32) {
    const locator = end - 20;
    if (locator < 0 || u32(tail, locator) !== LOCATOR64) throw new Error('bad zip64 locator');
    const recordOffset = u64(tail, locator + 8);
    const record = within(recordOffset, 56) || await readRange(recordOffset, recordOffset + 56);
    if (u32(record, 0) !== EOCD64) throw new Error('bad zip64 record');
    count = u64(record, 32);
    dirSize = u64(record, 40);
    dirOffset = u64(record, 48);
  }
  const dir = within(dirOffset, dirSize) || await readRange(dirOffset, dirOffset + dirSize);
  const entries = new Map<string, ZipEntryInfo>();
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (u32(dir, p) !== CENTRAL) throw new Error('bad zip directory');
    const flags = u16(dir, p + 8);
    const method = u16(dir, p + 10);
    let packedSize = u32(dir, p + 20);
    let fullSize = u32(dir, p + 24);
    const nameLen = u16(dir, p + 28);
    const extraLen = u16(dir, p + 30);
    const commentLen = u16(dir, p + 32);
    let offset = u32(dir, p + 42);
    const name = strFromU8(dir.subarray(p + 46, p + 46 + nameLen), !(flags & 0x800));
    if (fullSize === MAX32 || packedSize === MAX32 || offset === MAX32) {
      let x = p + 46 + nameLen;
      const stop = x + extraLen;
      while (x + 4 <= stop) {
        const id = u16(dir, x);
        const len = u16(dir, x + 2);
        if (id === 1) {
          let q = x + 4;
          if (fullSize === MAX32) { fullSize = u64(dir, q); q += 8; }
          if (packedSize === MAX32) { packedSize = u64(dir, q); q += 8; }
          if (offset === MAX32) offset = u64(dir, q);
          break;
        }
        x += 4 + len;
      }
    }
    entries.set(name, {method, flags, packedSize, size: fullSize, offset, nameLen, extraLen});
    p += 46 + nameLen + extraLen + commentLen;
  }
  const read = async (name: string): Promise<Uint8Array | undefined> => {
    const entry = entries.get(name);
    if (!entry) return undefined;
    if (entry.flags & 1) throw new Error('encrypted zip entry');
    if (entry.size > MAX_ENTRY_BYTES || entry.packedSize > MAX_ENTRY_BYTES) throw new Error('zip entry too large');
    if (entry.size > RATIO_FLOOR && entry.size > entry.packedSize * MAX_RATIO) throw new Error('zip entry too large');
    let chunk = await readRange(entry.offset, Math.min(size, entry.offset + 30 + entry.nameLen + entry.extraLen + entry.packedSize));
    if (u32(chunk, 0) !== LOCAL) throw new Error('bad zip entry');
    const start = 30 + u16(chunk, 26) + u16(chunk, 28);
    if (start + entry.packedSize > chunk.length) chunk = await readRange(entry.offset, entry.offset + start + entry.packedSize);
    const data = chunk.subarray(start, start + entry.packedSize);
    if (data.length !== entry.packedSize) throw new Error('bad zip entry');
    if (entry.method === 0) {
      if (entry.packedSize !== entry.size) throw new Error('bad zip entry');
      return data;
    }
    if (entry.method === 8) return inflateExactly(data, entry.size);
    throw new Error('unsupported zip compression');
  };
  return {names: [...entries.keys()], has: name => entries.has(name), read};
};

const slicePath = (): string => `${ReactNativeBlobUtil.fs.dirs.CacheDir}/ps_zip_part.bin`;

export const openZipFile = async (...paths: (string | undefined)[]): Promise<ZipReader> => {
  const {path, size} = await statReadable(...paths);
  let queue: Promise<unknown> = Promise.resolve();
  const readRange: RangeReader = (start, end) => {
    const job = queue.then(async () => {
      const dest = slicePath();
      await ReactNativeBlobUtil.fs.slice(path, dest, start, end);
      try {
        return decodeBase64(await ReactNativeBlobUtil.fs.readFile(dest, 'base64'));
      } finally {
        await ReactNativeBlobUtil.fs.unlink(dest).catch(() => undefined);
      }
    });
    queue = job.catch(() => undefined);
    return job;
  };
  return openZip(size, readRange);
};

export const zipText = async (zip: ZipReader, name: string): Promise<string | undefined> => {
  const bytes = await zip.read(name);
  return bytes ? strFromU8(bytes) : undefined;
};
