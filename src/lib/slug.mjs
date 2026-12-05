// src/lib/slug.mjs
export function nextSlug(date, existingItems) {
  const prefix = `${date}-`;
  let max = 0;
  for (const it of existingItems) {
    if (typeof it.slug === 'string' && it.slug.startsWith(prefix)) {
      const n = parseInt(it.slug.slice(prefix.length), 10);
      if (Number.isInteger(n) && n > max) max = n;
    }
  }
  return `${prefix}${String(max + 1).padStart(2, '0')}`;
}
