// A worked example. Replace it with your own code.
export function paginate(total, page, size) {
  if (page < 1 || size < 1) throw new RangeError('page and size start at 1')
  const pages = Math.ceil(total / size)
  return { start: (page - 1) * size, pages, hasNext: page < pages, hasPrevious: page > 1 }
}
