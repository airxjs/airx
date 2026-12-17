/**
 * Benchmark Comparison Script
 *
 * Compares current benchmark results with the tracked baseline.
 * Bundle size regressions are blocking. Timing regressions are blocking too
 * unless ENFORCE_TIMING_REGRESSIONS is set to "false".
 *
 * Usage: node scripts/compare-benchmark.js
 */

import * as fs from 'fs'
import * as path from 'path'
import { pathToFileURL } from 'url'

const DEFAULT_RESULTS_FILE = './benchmark-results.json'
const DEFAULT_BASELINE_FILE = './benchmark-results-baseline.json'
export const DEFAULT_TIMING_THRESHOLD = 0.15
export const DEFAULT_BUNDLE_SIZE_THRESHOLD = 0.05

/**
 * Load benchmark results from a JSON file.
 */
export function loadResults(filepath) {
  try {
    if (fs.existsSync(filepath)) {
      return JSON.parse(fs.readFileSync(filepath, 'utf-8'))
    }
  } catch (error) {
    console.error(`Failed to load ${filepath}:`, error.message)
  }
  return null
}

/**
 * Calculate percentage change.
 */
export function calcChange(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) {
    return null
  }
  return ((current - previous) / previous) * 100
}

/**
 * Determine whether a metric regressed and identify how it should be compared.
 */
export function checkRegression(metricName, current, previous, threshold) {
  const isSize = metricName === 'Bundle Size' || current?.size != null || previous?.size != null

  if (isSize) {
    const change = calcChange(current?.size, previous?.size)
    return {
      metricType: 'size',
      change,
      isRegressed: change !== null && change > threshold * 100,
      isImprovement: change !== null && change < -1,
    }
  }

  if (Number.isFinite(current?.median) && Number.isFinite(previous?.median)) {
    const change = calcChange(current.median, previous.median)
    return {
      metricType: 'latency',
      change,
      isRegressed: change !== null && change > threshold * 100,
      isImprovement: change !== null && change < -1,
    }
  }

  if (Number.isFinite(current?.opsPerSec) && Number.isFinite(previous?.opsPerSec)) {
    const change = calcChange(current.opsPerSec, previous.opsPerSec)
    return {
      metricType: 'throughput',
      change,
      isRegressed: change !== null && change < -threshold * 100,
      isImprovement: change !== null && change > 1,
    }
  }

  return {
    metricType: 'unknown',
    change: null,
    isRegressed: false,
    isImprovement: false,
  }
}

function formatChange(change, isRegressed, isImprovement) {
  if (change === null) return 'N/A'
  const sign = change >= 0 ? '+' : ''
  const icon = isRegressed ? '🔴' : isImprovement ? '🟢' : '✅'
  return `${icon} ${sign}${change.toFixed(2)}%`
}

function formatMetricValue(metric, metricType) {
  if (metricType === 'size') {
    return `${metric.sizeKB ?? `${metric.size} bytes`} (${metric.size} bytes)`
  }
  if (metricType === 'throughput') {
    return `${metric.opsPerSec.toFixed(2)} ops/s`
  }
  return `${metric.median.toFixed(4)} ms (${metric.opsPerSec.toFixed(2)} ops/s)`
}

/**
 * Compare current results with a baseline.
 */
export function compareWithBaseline(
  currentResults,
  baseline,
  {
    timingThreshold = DEFAULT_TIMING_THRESHOLD,
    bundleSizeThreshold = DEFAULT_BUNDLE_SIZE_THRESHOLD,
  } = {},
) {
  const regressions = []
  const improvements = []
  const noChange = []
  const newMetrics = []

  for (const [name, current] of Object.entries(currentResults)) {
    const previous = baseline[name]

    if (!previous) {
      console.log(`\n⚠️  New metric: ${name} (no baseline)`)
      newMetrics.push({ name, current })
      continue
    }

    const isSize = name === 'Bundle Size' || current?.size != null || previous?.size != null
    const threshold = isSize ? bundleSizeThreshold : timingThreshold
    const outcome = checkRegression(name, current, previous, threshold)

    if (outcome.change === null) {
      console.log(`\n⚠️  Incompatible baseline for ${name}`)
      noChange.push({ name, current, previous })
      continue
    }

    const status = formatChange(outcome.change, outcome.isRegressed, outcome.isImprovement)

    console.log(`\n📊 ${name}`)
    console.log(`   Current:  ${formatMetricValue(current, outcome.metricType)}`)
    console.log(`   Baseline: ${formatMetricValue(previous, outcome.metricType)}`)
    console.log(`   Change:   ${status}`)

    const entry = {
      name,
      change: outcome.change,
      metricType: outcome.metricType,
      threshold,
      current,
      previous,
    }

    if (outcome.isRegressed) {
      regressions.push(entry)
    } else if (outcome.isImprovement) {
      improvements.push(entry)
    } else {
      noChange.push(entry)
    }
  }

  return { regressions, improvements, noChange, newMetrics }
}

/**
 * Bundle size regressions always block. Timing regressions only block when
 * explicitly enforced.
 */
export function getBlockingRegressions(regressions, enforceTimingRegressions) {
  return regressions.filter(
    (regression) => regression.metricType === 'size' || enforceTimingRegressions,
  )
}

/**
 * Print a comparison summary and return whether the comparison passed.
 */
export function printSummary(
  results,
  {
    timingThreshold = DEFAULT_TIMING_THRESHOLD,
    bundleSizeThreshold = DEFAULT_BUNDLE_SIZE_THRESHOLD,
    enforceTimingRegressions = true,
  } = {},
) {
  const { regressions, improvements, noChange, newMetrics = [] } = results
  const blockingRegressions = getBlockingRegressions(regressions, enforceTimingRegressions)
  const reportedOnlyRegressions = regressions.filter(
    (regression) => !blockingRegressions.includes(regression),
  )

  console.log('\n' + '='.repeat(60))
  console.log('📋 Benchmark Regression Summary')
  console.log('='.repeat(60))
  console.log(`Timing threshold: ${(timingThreshold * 100).toFixed(0)}%`)
  console.log(`Bundle size threshold: ${(bundleSizeThreshold * 100).toFixed(0)}%`)
  console.log('')

  if (blockingRegressions.length > 0) {
    console.log('🔴 BLOCKING REGRESSIONS:')
    for (const regression of blockingRegressions) {
      console.log(
        `   - ${regression.name}: ${regression.change.toFixed(2)}% ` +
        `(threshold: ${(regression.threshold * 100).toFixed(0)}%)`,
      )
    }
    console.log('')
  }

  if (reportedOnlyRegressions.length > 0) {
    console.log('🟠 TIMING REGRESSIONS (reported only):')
    for (const regression of reportedOnlyRegressions) {
      console.log(
        `   - ${regression.name}: ${regression.change.toFixed(2)}% ` +
        `(threshold: ${(regression.threshold * 100).toFixed(0)}%)`,
      )
    }
    console.log('')
  }

  if (improvements.length > 0) {
    console.log('🟢 Improvements:')
    for (const improvement of improvements) {
      console.log(`   - ${improvement.name}: ${improvement.change.toFixed(2)}%`)
    }
    console.log('')
  }

  console.log(`Total metrics checked: ${regressions.length + improvements.length + noChange.length}`)
  console.log(`Blocking regressions: ${blockingRegressions.length}`)
  console.log(`Reported-only regressions: ${reportedOnlyRegressions.length}`)
  console.log(`Improvements: ${improvements.length}`)
  console.log(`No significant change: ${noChange.length}`)
  if (newMetrics.length > 0) {
    console.log(`New metrics: ${newMetrics.length}`)
  }

  return blockingRegressions.length === 0
}

function resolveThreshold(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

/**
 * Run the file-based comparison used by the CLI and CI.
 */
export function runComparison({
  resultsPath = process.env.BENCHMARK_RESULTS_FILE || DEFAULT_RESULTS_FILE,
  baselinePath = process.env.BASELINE_FILE || DEFAULT_BASELINE_FILE,
  timingThreshold = resolveThreshold(process.env.REGRESSION_THRESHOLD, DEFAULT_TIMING_THRESHOLD),
  bundleSizeThreshold = resolveThreshold(
    process.env.BUNDLE_SIZE_THRESHOLD,
    DEFAULT_BUNDLE_SIZE_THRESHOLD,
  ),
  enforceTimingRegressions =
    process.env.ENFORCE_TIMING_REGRESSIONS?.toLowerCase() !== 'false',
} = {}) {
  console.log('🔍 Airx Performance Regression Check')
  console.log('='.repeat(60))

  const current = loadResults(resultsPath)
  if (!current) {
    console.error('\n❌ No benchmark results found. Run `npm run benchmark` first.')
    return { exitCode: 1, passed: false }
  }

  const baseline = loadResults(baselinePath)
  if (!baseline) {
    console.log('\n⚠️  No baseline found. Baseline comparison skipped.')
    return { exitCode: 0, passed: true }
  }

  const results = compareWithBaseline(current, baseline, {
    timingThreshold,
    bundleSizeThreshold,
  })
  const passed = printSummary(results, {
    timingThreshold,
    bundleSizeThreshold,
    enforceTimingRegressions,
  })

  if (passed) {
    console.log('\n✅ Benchmark checks passed')
  } else {
    console.log('\n❌ Blocking benchmark regression detected!')
  }

  return { exitCode: passed ? 0 : 1, passed, results }
}

const entryPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (entryPath === import.meta.url) {
  const { exitCode } = runComparison()
  process.exitCode = exitCode
}
