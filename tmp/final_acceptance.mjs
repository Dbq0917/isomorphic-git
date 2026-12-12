#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { FileSystem } from '../src/models/FileSystem.js'
import { GitPackIndex } from '../src/models/GitPackIndex.js'
import { log } from '../src/api/log.js'
import { resolveRef } from '../src/api/resolveRef.js'

const fixtureRoot = path.join(
  os.tmpdir(),
  'isomorphic-git-reczz28jqTbj7vC0',
  'repo'
)
const refs = ['main', 'ledger', 'reconcile-300']
const TIME_TARGET_MS = 6000
const TIME_HARD_LIMIT_MS = 9000
const FETCH_LIMIT = 900
const DECOMPRESSED_LIMIT_BYTES = 200 * 1024 * 1024
const MEMORY_LIMIT_MB = 180

const packMetrics = { reads: 0, resolvedBytes: 0 }
const originalReadSlice = GitPackIndex.prototype.readSlice
GitPackIndex.prototype.readSlice = async function (...args) {
  const result = await originalReadSlice.apply(this, args)
  packMetrics.reads += 1
  packMetrics.resolvedBytes += result.object?.byteLength ?? 0
  return result
}

function git(args, env = {}) {
  return execFileSync('git', ['-C', fixtureRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  }).trim()
}

function writeRecord(index) {
  const padding = 'x'.repeat(4096)
  fs.writeFileSync(
    path.join(fixtureRoot, 'ledger.txt'),
    `RECORD ${String(index).padStart(4, '0')}/300\n${padding}\n${index}\n`,
    'utf8'
  )
}

function createFixture() {
  fs.rmSync(path.dirname(fixtureRoot), { recursive: true, force: true })
  fs.mkdirSync(fixtureRoot, { recursive: true })

  git(['init', '-b', 'main', '--quiet'])
  git(['config', 'user.name', 'Night Ledger'])
  git(['config', 'user.email', 'night@example.com'])

  for (let index = 0; index < 240; index += 1) {
    writeRecord(index)
    git(['add', 'ledger.txt'])
    const timestamp = 1797000000 + index
    git(['commit', '--quiet', '-m', `main ledger record ${index + 1}/240`], {
      GIT_AUTHOR_DATE: `@${timestamp}`,
      GIT_COMMITTER_DATE: `@${timestamp}`,
    })
  }
  const mainHead = git(['rev-parse', 'main'])

  git(['branch', 'ledger'])
  git(['checkout', '--quiet', 'ledger'])
  for (let offset = 0; offset < 60; offset += 1) {
    const index = 240 + offset
    writeRecord(index)
    git(['add', 'ledger.txt'])
    const timestamp = 1797000000 + index
    git(
      [
        'commit',
        '--quiet',
        '-m',
        `ledger-only record ${offset + 1}/60 (global ${index + 1}/300)`,
      ],
      {
        GIT_AUTHOR_DATE: `@${timestamp}`,
        GIT_COMMITTER_DATE: `@${timestamp}`,
      }
    )
  }
  const ledgerHead = git(['rev-parse', 'ledger'])

  git(['tag', '-a', 'reconcile-300', '-m', 'Three reference reconciliation'], {
    GIT_AUTHOR_DATE: '@1797000300',
    GIT_COMMITTER_DATE: '@1797000300',
    GIT_COMMITTER_NAME: 'Night Ledger',
    GIT_COMMITTER_EMAIL: 'night@example.com',
    GIT_TAGGER_NAME: 'Night Ledger',
    GIT_TAGGER_EMAIL: 'night@example.com',
  })
  const tagObject = git(['rev-parse', 'reconcile-300'])
  git(['checkout', '--quiet', 'main'])
  git(['gc', '--quiet'])

  const objectCount = git([
    'cat-file',
    '--batch-all-objects',
    '--batch-check=%(objectname)',
  ]).split('\n').length
  const mainCount = Number(git(['rev-list', '--count', 'main']))
  const ledgerCount = Number(git(['rev-list', '--count', 'ledger']))
  const altOnlyCount = Number(git(['rev-list', '--count', 'main..ledger']))

  return {
    mainHead,
    ledgerHead,
    tagObject,
    objectCount,
    mainCount,
    ledgerCount,
    altOnlyCount,
  }
}

function resetMetrics() {
  packMetrics.reads = 0
  packMetrics.resolvedBytes = 0
}

async function runNaiveSeparateRefs(fsClient) {
  resetMetrics()
  const started = performance.now()
  const seen = new Set()
  let count = 0
  for (const ref of refs) {
    const commits = await log({
      fs: fsClient,
      dir: fixtureRoot,
      ref,
      cache: {},
    })
    for (const commit of commits) {
      if (!seen.has(commit.oid)) {
        seen.add(commit.oid)
        count += 1
      }
    }
  }
  return {
    ms: performance.now() - started,
    count,
    reads: packMetrics.reads,
    decompressedMB: packMetrics.resolvedBytes / 1024 / 1024,
  }
}

async function runSharedSeparateChanges(fsClient) {
  resetMetrics()
  const cache = {}
  const seen = new Set()
  const started = performance.now()
  for (const ref of refs) {
    const commits = await log({
      fs: fsClient,
      dir: fixtureRoot,
      ref,
      cache,
      includeChanges: true,
    })
    for (const commit of commits) {
      seen.add(commit.oid)
    }
  }
  return {
    ms: performance.now() - started,
    uniqueCommits: seen.size,
    reads: packMetrics.reads,
    decompressedMB: packMetrics.resolvedBytes / 1024 / 1024,
  }
}

function peakRssMB() {
  const status = fs.readFileSync('/proc/self/status', 'utf8')
  const match = /VmHWM:\s+(\d+)\s+kB/.exec(status)
  return Number(match[1]) / 1024
}

async function main() {
  const fixture = createFixture()
  const fsClient = new FileSystem(fs)
  const resolvedRefs = {}
  for (const ref of refs) {
    resolvedRefs[ref] = await resolveRef({
      fs: fsClient,
      dir: fixtureRoot,
      ref,
    })
  }

  const naive = await runNaiveSeparateRefs(fsClient)
  global.gc?.()
  const sharedSeparate = await runSharedSeparateChanges(fsClient)
  global.gc?.()

  resetMetrics()
  global.gc?.()
  const started = performance.now()
  const cache = {}
  const commits = await log({
    fs: fsClient,
    dir: fixtureRoot,
    ref: refs,
    cache,
    includeChanges: true,
  })
  const elapsedMs = performance.now() - started
  const peakMemoryMB = peakRssMB()
  const ids = commits.map(commit => commit.oid)
  const uniqueIds = new Set(ids)
  const altOnlyOids = new Set(git(['rev-list', 'main..ledger']).split('\n'))
  const missingAltOids = [...altOnlyOids].filter(oid => !uniqueIds.has(oid))

  const report = {
    fixture: {
      path: fixtureRoot,
      objects: fixture.objectCount,
      mainHistory: fixture.mainCount,
      ledgerHistory: fixture.ledgerCount,
      branchOnly: fixture.altOnlyCount,
      refs: resolvedRefs,
      expectedRefs: {
        main: fixture.mainHead,
        ledger: fixture.ledgerHead,
        'reconcile-300': fixture.tagObject,
      },
    },
    naiveThreeSeparateLogs: {
      elapsedMs: Number(naive.ms.toFixed(1)),
      uniqueCommits: naive.count,
      packReads: naive.reads,
      resolvedDecompressedMB: Number(naive.decompressedMB.toFixed(2)),
    },
    sharedCacheSeparateIncludeChanges: {
      elapsedMs: Number(sharedSeparate.ms.toFixed(1)),
      uniqueCommits: sharedSeparate.uniqueCommits,
      packReads: sharedSeparate.reads,
      fetchLimit: FETCH_LIMIT,
      resolvedDecompressedMB: Number(sharedSeparate.decompressedMB.toFixed(2)),
    },
    optimizedSingleMultiRefWalk: {
      elapsedMs: Number(elapsedMs.toFixed(1)),
      targetMs: TIME_TARGET_MS,
      hardLimitMs: TIME_HARD_LIMIT_MS,
      commits: commits.length,
      uniqueCommits: uniqueIds.size,
      duplicates: ids.length - uniqueIds.size,
      branchOnlyExpected: altOnlyOids.size,
      branchOnlyMissing: missingAltOids.length,
      packReads: packMetrics.reads,
      fetchLimit: FETCH_LIMIT,
      resolvedDecompressedMB: Number(
        (packMetrics.resolvedBytes / 1024 / 1024).toFixed(2)
      ),
      decompressedLimitMB: DECOMPRESSED_LIMIT_BYTES / 1024 / 1024,
      peakRssMB: Number(peakMemoryMB.toFixed(1)),
      memoryLimitMB: MEMORY_LIMIT_MB,
    },
  }

  console.log(JSON.stringify(report, null, 2))

  const failures = []
  if (fixture.objectCount !== 901)
    failures.push(`fixture objects ${fixture.objectCount} !== 901`)
  if (fixture.mainCount !== 240)
    failures.push(`main history ${fixture.mainCount} !== 240`)
  if (fixture.ledgerCount !== 300)
    failures.push(`ledger history ${fixture.ledgerCount} !== 300`)
  if (fixture.altOnlyCount !== 60)
    failures.push(`branch-only commits ${fixture.altOnlyCount} !== 60`)
  if (resolvedRefs.main !== fixture.mainHead)
    failures.push('main ref does not resolve')
  if (resolvedRefs.ledger !== fixture.ledgerHead)
    failures.push('ledger ref does not resolve')
  if (resolvedRefs['reconcile-300'] !== fixture.tagObject) {
    failures.push('annotated tag ref does not resolve to tag object')
  }
  if (commits.length !== 300 || uniqueIds.size !== 300) {
    failures.push(
      `history count ${commits.length}/${uniqueIds.size} !== 300 unique`
    )
  }
  if (sharedSeparate.uniqueCommits !== 300) {
    failures.push(
      `shared-cache separate logs returned ${sharedSeparate.uniqueCommits} !== 300`
    )
  }
  if (sharedSeparate.reads > FETCH_LIMIT) {
    failures.push(
      `shared-cache reads ${sharedSeparate.reads} exceed ${FETCH_LIMIT}`
    )
  }
  if (sharedSeparate.ms > TIME_TARGET_MS) {
    failures.push(
      `shared-cache elapsed ${sharedSeparate.ms.toFixed(1)}ms exceeds ${TIME_TARGET_MS}ms`
    )
  }
  if (ids.length !== uniqueIds.size)
    failures.push('duplicate commit ids in result')
  if (altOnlyOids.size !== 60 || missingAltOids.length !== 0) {
    failures.push(
      `branch-only coverage missing ${missingAltOids.length} of ${altOnlyOids.size}`
    )
  }
  if (elapsedMs > TIME_TARGET_MS) {
    failures.push(
      `elapsed ${elapsedMs.toFixed(1)}ms exceeds target ${TIME_TARGET_MS}ms`
    )
  }
  if (elapsedMs > TIME_HARD_LIMIT_MS) {
    failures.push(
      `elapsed ${elapsedMs.toFixed(1)}ms exceeds hard limit ${TIME_HARD_LIMIT_MS}ms`
    )
  }
  if (packMetrics.reads > FETCH_LIMIT) {
    failures.push(`object reads ${packMetrics.reads} exceed ${FETCH_LIMIT}`)
  }
  if (packMetrics.resolvedBytes > DECOMPRESSED_LIMIT_BYTES) {
    failures.push('decompressed bytes exceed 200 MB')
  }
  if (peakMemoryMB > MEMORY_LIMIT_MB) {
    failures.push(
      `peak RSS ${peakMemoryMB.toFixed(1)}MB exceeds ${MEMORY_LIMIT_MB}MB`
    )
  }

  if (failures.length > 0) {
    console.error('FINAL_ACCEPTANCE_FAILED')
    for (const failure of failures) console.error(`- ${failure}`)
    process.exit(1)
  }
  console.log(
    'FINAL_ACCEPTANCE_PASS: 300/300 commits, 60/60 branch-only, 3/3 refs, all resource gates passed'
  )
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
