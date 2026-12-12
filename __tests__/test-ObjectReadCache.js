/* eslint-env node, jest */
import {
  ObjectReadCache,
  getObjectReadCache,
} from '../src/storage/ObjectReadCache.js'

describe('ObjectReadCache', () => {
  it('evicts the least recently used entries when the byte budget is exceeded', () => {
    const cache = new ObjectReadCache(32)

    cache.set('a', { object: Buffer.alloc(8) })
    cache.set('b', { object: Buffer.alloc(8) })
    cache.set('c', { object: Buffer.alloc(8) })
    cache.set('d', { object: Buffer.alloc(8) })

    expect(cache.get('a')).toBeDefined()
    cache.set('e', { object: Buffer.alloc(8) })

    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBeDefined()
    expect(cache.get('c')).toBeDefined()
    expect(cache.get('d')).toBeDefined()
    expect(cache.get('e')).toBeDefined()
    expect(cache.bytes).toBe(32)
  })

  it('stores one cache instance on an ordinary cache object', () => {
    const cache = {}
    expect(getObjectReadCache(cache)).toBe(getObjectReadCache(cache))
    expect(getObjectReadCache(undefined)).toBeUndefined()
  })
})
