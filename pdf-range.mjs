export function normalizePageRange(startPage, endPage, pageCount) {
  const total = Math.max(1, Math.floor(Number(pageCount) || 1));
  const clamp = value => Math.min(total, Math.max(1, Math.floor(Number(value) || 1)));
  const first = clamp(startPage);
  const last = clamp(endPage || total);
  const start = Math.min(first, last);
  const end = Math.max(first, last);
  return { start, end, count: end - start + 1, total };
}
