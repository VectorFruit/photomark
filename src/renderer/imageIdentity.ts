/**
 * Stable numeric identity for a decoded <img> element.
 *
 * Cache keys must not embed `img.src`: preview sources are large base64 data
 * URLs, so using them as map keys makes every lookup compare hundreds of KB
 * and pins the whole string for as long as the cache entry lives. Element
 * identity is enough — the viewport caches one <img> per photo path.
 */
const ids = new WeakMap<HTMLImageElement, number>();
let nextId = 0;

export function imageIdentity(img: HTMLImageElement): number {
  let id = ids.get(img);
  if (id === undefined) {
    id = ++nextId;
    ids.set(img, id);
  }
  return id;
}
