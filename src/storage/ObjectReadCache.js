const ObjectReadCacheSymbol = Symbol('ObjectReadCache')

const MAX_CACHE_BYTES = 64 * 1024 * 1024
const MAX_CACHED_OBJECT_BYTES = 8 * 1024 * 1024

export class ObjectReadCache {
  constructor(maxBytes = MAX_CACHE_BYTES) {
    this.maxBytes = maxBytes
    this.bytes = 0
    this.map = new Map()
  }

  get(oid) {
    const result = this.map.get(oid)
    if (result === undefined) return undefined
    this.map.delete(oid)
    this.map.set(oid, result)
    return result
  }

  set(oid, result) {
    const size = result.object?.byteLength ?? 0
    if (
      size === 0 ||
      size > MAX_CACHED_OBJECT_BYTES ||
      size > this.maxBytes / 4
    ) {
      return
    }

    const existing = this.map.get(oid)
    if (existing !== undefined) {
      this.bytes -= existing.object?.byteLength ?? 0
    }
    this.map.set(oid, result)
    this.bytes += size

    while (this.bytes > this.maxBytes && this.map.size > 0) {
      const [oldOid, oldResult] = this.map.entries().next().value
      this.map.delete(oldOid)
      this.bytes -= oldResult.object?.byteLength ?? 0
    }
  }
}

export function getObjectReadCache(cache) {
  if (cache === null || typeof cache !== 'object') return undefined
  let objectCache = cache[ObjectReadCacheSymbol]
  if (objectCache === undefined) {
    objectCache = new ObjectReadCache()
    cache[ObjectReadCacheSymbol] = objectCache
  }
  return objectCache
}
