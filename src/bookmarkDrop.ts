export type BookmarkRect = { id: string; left: number; right: number; top: number; bottom: number };

// Pick the nearest visual row first, then the insertion edge within that row.
// This also covers column gaps, row gaps and unused cells in the last row.
export function bookmarkDropTarget(items: BookmarkRect[], x: number, y: number) {
  if (!items.length) return null;
  const rows: BookmarkRect[][] = [];
  for (const item of items) {
    const row = rows[rows.length - 1];
    if (row && item.top < Math.min(...row.map(cell => cell.bottom))) row.push(item);
    else rows.push([item]);
  }
  const distance = (row: BookmarkRect[]) => {
    const top = Math.min(...row.map(item => item.top));
    const bottom = Math.max(...row.map(item => item.bottom));
    return Math.max(top - y, y - bottom, 0);
  };
  const row = rows.reduce((nearest, candidate) => distance(candidate) < distance(nearest) ? candidate : nearest);
  const before = row.find(item => x < (item.left + item.right) / 2);
  return { id: (before ?? row[row.length - 1]).id, edge: before ? 'before' as const : 'after' as const };
}
