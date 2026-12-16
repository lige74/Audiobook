import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { store, restoreBooks } from '../public/js/store.js';
import { inspectBackup, prepareRestore } from '../public/js/backup.js';
import { createZip } from '../public/js/zip.js';
import { findMatches } from '../public/js/reading.js';

const book = { id: 'b', title: '山谷', chapterRefs: [{ id: 'c' }], lastChapterId: 'c',
  marks: [{ chapterId: 'c', note: '山间' }], reading: { chapterId: 'c' },
  playback: { 'r:c': { chapterId: 'c', time: 4 } } };
const chapter = { id: 'c', bookId: 'b', chunks: [{}], blocks: [{ type: 'p', text: '山风山雨' }] };
const row = { key: 'r:c:0', renditionId: 'r', bookId: 'b', chapterId: 'c', index: 0, file: 'audio/a' };
async function pack({ missing, version = 1, chapters = [chapter] } = {}) {
  const manifest = { app: 'audiobook-reader', version, books: [book], chapters, audio: [row] };
  return createZip([{ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest)) },
    ...missing ? [] : [{ name: row.file, data: new Uint8Array([255, 22, 155, 219]) }]]);
}
const conflicts = new Set(['b']);

test('旧版清单可恢复，冲突默认跳过', async () => {
  const data = await inspectBackup(await pack());
  const skip = await prepareRestore(data, conflicts, 'skip');
  assert.deepEqual(skip, { books: [], chapters: [], audio: [] });
  const rows = await prepareRestore(data, new Set(), 'skip');
  await restoreBooks(rows);
  assert.equal((await store.audioOf('c'))[0].blob.size, 4);
});

test('副本重建章节、笔记、阅读、播放及音频关联', async () => {
  const rows = await prepareRestore(await inspectBackup(await pack()), conflicts, 'copy');
  const b = rows.books[0], id = b.lastChapterId;
  assert.notEqual(id, 'c');
  assert.equal(b.marks[0].chapterId, id);
  assert.equal(b.reading.chapterId, id);
  assert.equal(b.playback['r:' + id].time, 4);
  await restoreBooks(rows);
  assert.equal((await store.getChapter(id)).bookId, b.id);
  assert.equal((await store.audioKey('r', id, 0)).bookId, b.id);
});

test('缺音频、缺章节、未知版本拒绝恢复', async () => {
  for (const opts of [{ missing: true }, { version: 2 }, { chapters: [] }]) {
    await assert.rejects(inspectBackup(await pack(opts)));
  }
});

test('音频损坏被 CRC 检出', async () => {
  const file = await pack();
  const data = await inspectBackup({ arrayBuffer: () => file.arrayBuffer() });
  const off = data.zip.entries.get(row.file).localOff;
  data.zip.u8[off + 30 + row.file.length] ^= 1;
  await assert.rejects(prepareRestore(data, conflicts, 'overwrite'), /校验失败/);
});

test('模拟写入中断，删除和新写入一起回滚', async () => {
  const rows = await prepareRestore(await inspectBackup(await pack()), conflicts, 'overwrite');
  rows.books[0].title = '新书';
  rows.audio.push(rows.audio[0]);
  await assert.rejects(restoreBooks(rows, true));
  assert.equal((await store.getBook('b')).title, '山谷');
  assert.equal((await store.getChapter('c')).blocks[0].text, '山风山雨');
  assert.equal((await store.audioOf('c')).length, 1);
});

test('覆盖成功且不影响副本', async () => {
  const rows = await prepareRestore(await inspectBackup(await pack()), conflicts, 'overwrite');
  rows.books[0].title = '山河';
  await restoreBooks(rows, true);
  assert.equal((await store.getBook('b')).title, '山河');
  assert.equal((await store.listBooks()).length, 2);
});

test('旧页面保存进度不会覆盖其他改动或复活已删书', async () => {
  await store.savePosition(book);
  assert.equal((await store.getBook('b')).title, '山河');
  await store.deleteBook('b');
  await store.savePosition(book);
  assert.equal(await store.getBook('b'), undefined);
});

test('没有音频分块时仍可定位同段多处结果，支持分页', () => {
  const ch = { ...chapter, chunks: [] };
  assert.deepEqual(findMatches([ch], '山', 120).map(r => r.at), [0, 2]);
  assert.equal(findMatches([ch], '山', 1).length, 1);
});

test('超过 ZIP 尾部窗口的备份按条目读取，不整包加载', async () => {
  const file = await pack();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const original = await inspectBackup(file);
  const entry = original.zip.entries.get('manifest.json');
  const body = bytes.slice(30 + entry.name.length, 30 + entry.name.length + entry.size);
  const large = await createZip([
    { name: 'manifest.json', data: body },
    { name: row.file, data: new Uint8Array(100000) },
  ]);
  const data = await inspectBackup({ size: large.size, slice: large.slice.bind(large) });
  assert(data.zip.u8.length < 1000);
  assert.equal((await prepareRestore(data, new Set(), 'skip')).audio[0].blob.size, 100000);
});
