/** Clustering is visual only. The owning map projection retains exact coordinate identity. */
export type GalleryScreenPoint<T> = { value: T; x: number; y: number }

/** Partition visible marker centers into non-overlapping hit areas, merging transitively. */
export function clusterGalleryScreenPoints<T>(points: readonly GalleryScreenPoint<T>[], spacing = 48): T[][] {
  const groups = points.map(point => ({ items: [point.value], x: point.x, y: point.y, size: 1 }))
  for (let index = 0; index < groups.length; index++) {
    const a = groups[index]
    for (let next = index + 1; next < groups.length; next++) {
      const b = groups[next]
      if (Math.abs(a.x - b.x) >= spacing || Math.abs(a.y - b.y) >= spacing) continue
      const size = a.size + b.size
      const items = [...a.items, ...b.items]
      groups.splice(next, 1)
      groups[index] = { x: (a.x * a.size + b.x * b.size) / size, y: (a.y * a.size + b.y * b.size) / size, items, size }
      // A changed center can now overlap an earlier cluster. Start over.
      index = -1
      break
    }
  }
  return groups.map(group => group.items)
}
