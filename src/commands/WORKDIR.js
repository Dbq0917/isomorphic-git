// @ts-check
import '../typedefs.js'

import { GitWalkerFs } from '../models/GitWalkerFs.js'
import { GitWalkSymbol } from '../utils/symbols.js'

/**
 * @param {object} [opts]
 * @param {boolean} [opts.refresh=true] - When false, suppress the stat-cache
 *   refresh that would rewrite `.git/index` when a working-tree file's stat
 *   info has drifted but its content still matches the staged blob.
 * @param {boolean} [opts.retainContent=true] - Keep a file's contents on its
 *   walker entry after `oid()` hashes it. `statusMatrix` turns this off
 *   because it never asks for the contents.
 * @returns {Walker}
 */
export function WORKDIR({ refresh = true, retainContent = true } = {}) {
  const o = Object.create(null)
  Object.defineProperty(o, GitWalkSymbol, {
    value: function ({ fs, dir, gitdir, cache }) {
      return new GitWalkerFs({
        fs,
        dir,
        gitdir,
        cache,
        refresh,
        retainContent,
      })
    },
  })
  Object.freeze(o)
  return o
}
