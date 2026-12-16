// Anchor to the first visible paragraph, independently of speech chunk boundaries.
export function position(scroll, book, chapter) {
  const top = scroll.getBoundingClientRect().top;
  const nodes = scroll.querySelectorAll('[data-block]');
  let lo = 0, hi = nodes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (nodes[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  const node = nodes[Math.min(lo, nodes.length - 1)];
  const rect = node?.getBoundingClientRect();
  const block = Number(node?.dataset.block || 0);
  const max = scroll.scrollHeight - scroll.clientHeight;
  const ratio = max > 0 ? Math.min(1, Math.max(0, scroll.scrollTop / max)) : 1;
  const refs = book.chapterRefs;
  const weight = ref => ref.chars || 1;
  const total = refs.reduce((sum, r) => sum + weight(r), 0);
  const index = Math.max(0, refs.findIndex(r => r.id === chapter.id));
  const before = refs.slice(0, index).reduce((sum, r) => sum + weight(r), 0);
  const fraction = (before + ratio * weight(refs[index] || {})) / (total || 1);
  return { chapterId: chapter.id, block, text: chapter.blocks[block]?.text.slice(0, 32),
    offset: rect?.height ? (top - rect.top) / rect.height : 0,
    start: scroll.scrollTop <= 1, ratio, fraction };
}

export function restorePosition(scroll, chapter, pos) {
  if (!pos || pos.chapterId !== chapter.id || pos.start) { scroll.scrollTop = 0; return; }
  let i = Number(pos.block);
  if (pos.text && !chapter.blocks[i]?.text.startsWith(pos.text)) {
    i = chapter.blocks.findIndex(b => b.text.startsWith(pos.text));
  }
  const rect = scroll.querySelector('[data-block="' + i + '"]')?.getBoundingClientRect();
  if (rect) scroll.scrollTop += rect.top - scroll.getBoundingClientRect().top + rect.height * pos.offset;
  else scroll.scrollTop = (scroll.scrollHeight - scroll.clientHeight) * pos.ratio;
}

export function findMatches(chapters, q, limit) {
  const results = [];
  if (!q) return results;
  for (const ch of chapters) {
    for (const [block, b] of ch.blocks.entries()) {
      if (!['p', 'h'].includes(b.type)) continue;
      for (let at = b.text.indexOf(q); at >= 0; at = b.text.indexOf(q, at + q.length)) {
        results.push({ chapterId: ch.id, chapterTitle: ch.title, block, at, hit: q,
          before: b.text.slice(Math.max(0, at - 18), at), after: b.text.slice(at + q.length, at + q.length + 40) });
        if (results.length >= limit) return results;
      }
    }
  }
  return results;
}

// Skip note numbers when translating a plain-text offset to DOM text nodes.
export function revealMatch(node, result) {
  if (!node) return;
  const range = document.createRange();
  const walker = document.createTreeWalker(node, 4);
  let cursor = 0, start = false;
  const end = result.at + result.hit.length;
  for (let n; (n = walker.nextNode());) {
    if (n.parentElement.closest('sup')) continue;
    const next = cursor + n.length;
    if (!start && next > result.at) { range.setStart(n, result.at - cursor); start = true; }
    if (start && next >= end) {
      range.setEnd(n, end - cursor);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const scroll = document.getElementById('reader-scroll');
      if (range.getBoundingClientRect) {
        scroll.scrollTop += range.getBoundingClientRect().top - scroll.getBoundingClientRect().top - scroll.clientHeight / 3;
      }
      return;
    }
    cursor = next;
  }
  node.scrollIntoView?.({ block: 'center' });
}
