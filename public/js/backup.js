import { newId } from './store.js';
import { openBackupZip, readZipEntry } from './zip.js';

function check(value, message = '备份结构或关联不完整') {
  if (!value) throw new Error(message);
}

export async function inspectBackup(file) {
  const zip = await openBackupZip(file);
  const entry = zip.entries.get('manifest.json');
  check(entry, '缺少 manifest.json');
  const size = [...zip.entries.values()].reduce((n, e) => n + e.size, 0);
  check(size < 0xffffffff && size <= (file.size ?? zip.u8.length) * 200 + 1048576, '解压体积异常');
  const data = JSON.parse(new TextDecoder().decode(await readZipEntry(zip, entry)));
  const { books, chapters, audio } = data;
  check(data.app === 'audiobook-reader' && data.version === 1, '不支持的备份版本');
  check(Array.isArray(books) && books.length && Array.isArray(chapters) && Array.isArray(audio));
  const owners = new Map();
  const ids = new Set();
  for (const b of books) {
    check(typeof b.id === 'string' && b.id && !ids.has(b.id) && typeof b.title === 'string');
    ids.add(b.id);
    check(Array.isArray(b.chapterRefs) && b.chapterRefs.length);
    for (const ref of b.chapterRefs) {
      check(typeof ref.id === 'string' && ref.id && !owners.has(ref.id));
      owners.set(ref.id, b.id);
    }
    check(!b.lastChapterId || owners.get(b.lastChapterId) === b.id);
  }
  const byId = new Map();
  for (const c of chapters) {
    check(ids.has(c.bookId) && owners.get(c.id) === c.bookId && !byId.has(c.id));
    check(Array.isArray(c.blocks) && c.blocks.every(b => typeof b.text === 'string') && Array.isArray(c.chunks));
    byId.set(c.id, c);
  }
  check(byId.size === owners.size);
  const keys = new Set(), files = new Set();
  for (const r of audio) {
    check(ids.has(r.bookId) && owners.get(r.chapterId) === r.bookId);
    const i = r.index ?? Number(r.key.split(':').pop());
    check(Number.isInteger(i) && i >= 0 && i < byId.get(r.chapterId).chunks.length);
    r.index = i;
    check(r.key === audioKey(r) && !keys.has(r.key) && !files.has(r.file));
    check(zip.entries.get(r.file)?.size && r.file !== 'manifest.json', '缺少音频：' + r.file);
    files.add(r.file);
    keys.add(r.key);
  }
  return { books, chapters, audio, zip, size, preferences: data.preferences };
}

function audioKey(r) {
  return [r.renditionId, r.chapterId, r.index].filter(x => x != null).join(':');
}

export async function prepareRestore(data, conflicts, mode) {
  const { zip } = data;
  const keep = id => mode !== 'skip' || !conflicts.has(id);
  const books = data.books.filter(b => keep(b.id));
  const chapters = data.chapters.filter(c => keep(c.bookId));
  const audio = [];
  for (const r of data.audio) {
    if (!keep(r.bookId)) continue;
    const bytes = await readZipEntry(zip, zip.entries.get(r.file));
    const blob = new Blob([bytes], { type: r.mime || 'audio/wav' });
    audio.push({ ...r, blob, size: blob.size, createdAt: Date.now() });
  }
  if (mode === 'copy') {
    for (const b of books) {
      if (!conflicts.has(b.id)) continue;
      const old = b.id;
      b.id = newId('bk');
      b.title += '（副本）';
      const map = new Map(b.chapterRefs.map((ref, i) => [ref.id, b.id + '_c' + i]));
      for (const ref of b.chapterRefs) ref.id = map.get(ref.id);
      b.lastChapterId = map.get(b.lastChapterId);
      if (b.playback) b.playback = Object.fromEntries(Object.entries(b.playback).map(([key, value]) =>
        [key.slice(0, -value.chapterId.length) + map.get(value.chapterId), value]));
      for (const item of [...(b.marks || []), b.reading, ...Object.values(b.playback || {})]) {
        if (item) item.chapterId = map.get(item.chapterId);
      }
      for (const c of chapters.filter(c => c.bookId === old)) {
        c.bookId = b.id;
        c.id = map.get(c.id);
      }
      for (const r of audio.filter(r => r.bookId === old)) {
        r.bookId = b.id;
        r.chapterId = map.get(r.chapterId);
        r.key = audioKey(r);
      }
    }
  }
  return { books, chapters, audio };
}
