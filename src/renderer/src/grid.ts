/**
 * Where an arrow, Home or End takes the focus in a grid of `count` tiles; null for other keys.
 */
export function nextIndex(
  key: string,
  index: number,
  count: number,
  columns: number,
): number | null {
  const row = (i: number) => Math.floor(i / columns);
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, index - 1);
    case 'ArrowRight':
      return Math.min(count - 1, index + 1);
    case 'ArrowUp':
      return index >= columns ? index - columns : index;
    case 'ArrowDown':
      if (index + columns < count) return index + columns;
      // Onto a last row that is shorter.
      return row(index) < row(count - 1) ? count - 1 : index;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
