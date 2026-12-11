/**
 * Stable numeric identity for a decoded <img> element.
 *
 * Cache keys must not embed `img.src`: preview sources are large base64 data
 * URLs, so using them as map keys makes every lookup compare hundreds of KB
 * and pins the whole string for as long as the cache entry lives. Element
 * identity is enough — the viewport caches one <img> per photo path.
 */
import type { PhotoSource } from '../types';

const ids = new WeakMap<PhotoSource, number>();
let nextId = 0;

export function imageIdentity(img: PhotoSource): number {
  let id = ids.get(img);
  if (id === undefined) {
    id = ++nextId;
    ids.set(img, id);
  }
  return id;
}
