/**
 * 极简 ZIP 读写（Store 方式，不压缩 —— 音频已经是压缩格式）
 *  - createZip(entries)  把若干 Blob/字节写成一个 zip Blob（流式计算 CRC，不占内存）
 *  - readZipEntries()    解析中央目录（和 parser.js 共用）
 *  - readZipEntry()      取出某个条目的字节（支持 store / deflate-raw）
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32Update(crc, bytes) {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c >>> 0;
}

function dosTime(date = new Date()) {
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | (date.getSeconds() >> 1);
  const day = (((date.getFullYear() - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, day };
}

/** 读取一个 Blob/ArrayBuffer 的字节数并算 CRC（流式，不整块驻留） */
async function crcOfBlob(blob) {
  let crc = 0xffffffff;
  let size = 0;
  if (blob.stream) {
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      crc = crc32Update(crc, value);
    }
  } else {
    const buf = new Uint8Array(await blob.arrayBuffer());
    size = buf.length;
    crc = crc32Update(crc, buf);
  }
  return { crc: (crc ^ 0xffffffff) >>> 0, size };
}

/**
 * @param {Array<{name:string, data:Blob|Uint8Array}>} entries
 * @param {{onProgress?:(done:number,total:number)=>void}} opts
 * @returns {Promise<Blob>}
 */
export async function createZip(entries, opts = {}) {
  if (entries.length >= 65535 || entries.reduce((n, e) => n + (e.data?.size ?? e.data?.byteLength ?? 0) + 1024, 0) >= 0xffffffff)
    throw new Error('超出 ZIP32 容量，请按单书或纯文字导出');
  const parts = [];
  const central = [];
  let offset = 0;
  const { time, day } = dosTime();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const data = entry.data instanceof Blob ? entry.data : new Blob([entry.data]);
    const nameBytes = new TextEncoder().encode(entry.name);
    const { crc, size } = await crcOfBlob(data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);   // UTF-8 文件名
    local.setUint16(8, 0, true);        // store
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);

    parts.push(local.buffer, nameBytes, data);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, day, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, size, true);
    cen.setUint32(24, size, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(cen.buffer, nameBytes);

    offset += 30 + nameBytes.length + size;
    opts.onProgress?.(i + 1, entries.length);
  }

  const centralSize = central.reduce((a, b) => a + (b.byteLength || b.length || 0), 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, centralSize, true);
  eocd.setUint32(16, offset, true);

  return new Blob([...parts, ...central, eocd.buffer], { type: 'application/zip' });
}

/* ------------------------------------------------------------------ */
/* 读取                                                                */
/* ------------------------------------------------------------------ */

function directory(buffer) {
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  if (u8.length < 22) throw new Error('文件太小，不是有效的 ZIP');
  let eocd = -1;
  const min = Math.max(0, u8.length - 66000);
  for (let i = u8.length - 22; i >= min; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('未找到 ZIP 目录结构');
  return { count: dv.getUint16(eocd + 10, true), offset: dv.getUint32(eocd + 16, true) };
}

// Keep the original File as the backing store. Read only the directory and requested entries.
export async function openBackupZip(file) {
  if (!file.slice) return readZipEntries(await file.arrayBuffer());
  const tail = await file.slice(Math.max(0, file.size - 66000)).arrayBuffer();
  const { offset } = directory(tail);
  const zip = readZipEntries(await file.slice(offset).arrayBuffer(), offset);
  return { ...zip, file };
}

export function readZipEntries(buffer, base = 0) {
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  const { count, offset } = directory(buffer);
  let off = offset - base;
  const decoder = new TextDecoder('utf-8');
  const entries = new Map();
  for (let k = 0; k < count; k++) {
    if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOff = dv.getUint32(off + 42, true);
    const name = decoder.decode(u8.subarray(off + 46, off + 46 + nameLen));
    if (entries.has(name)) throw new Error('ZIP 文件重名');
    entries.set(name, { name, method, compSize, localOff,
      crc: dv.getUint32(off + 16, true), size: dv.getUint32(off + 24, true) });
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (entries.size !== count) throw new Error('ZIP 目录不完整');
  return { entries, dv, u8 };
}

export async function readZipEntry(zip, entry) {
  const { file, u8 } = zip;
  const offset = entry.localOff;
  const dv = file ? new DataView(await file.slice(offset, offset + 30).arrayBuffer()) : zip.dv;
  const lo = file ? 0 : offset;
  if (dv.getUint32(lo, true) !== 0x04034b50) throw new Error('ZIP 局部头损坏');
  const nameLen = dv.getUint16(lo + 26, true);
  const extraLen = dv.getUint16(lo + 28, true);
  const start = offset + 30 + nameLen + extraLen;
  const end = start + entry.compSize;
  const data = file ? new Uint8Array(await file.slice(start, end).arrayBuffer()) : u8.subarray(start, end);
  if (data.length !== entry.compSize) throw new Error('ZIP 数据截断');
  let bytes = data;
  if (entry.method !== 0) {
    if (entry.method !== 8 || typeof DecompressionStream !== 'function') throw new Error('无法解压此备份');
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    bytes = new Uint8Array(entry.size);
    let at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > bytes.length) { await reader.cancel(); throw new Error('解压长度超限'); }
      bytes.set(value, at);
      at += value.length;
    }
    if (at !== bytes.length) throw new Error('解压长度不符');
  }
  if (bytes.length !== entry.size || ((crc32Update(0xffffffff, bytes) ^ 0xffffffff) >>> 0) !== entry.crc)
    throw new Error('ZIP 校验失败：' + entry.name);
  return bytes;
}
