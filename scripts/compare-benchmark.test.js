// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkRegression,
  compareWithBaseline,
  getBlockingRegressions,
  printSummary,
} from './compare-benchmark.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('checkRegression', () => {
  it('treats higher latency as a regression', () => {
    const result = checkRegression(
      'Signal.Computed derivation',
      { median: 1.2, opsPerSec: 833 },
      { median: 1, opsPerSec: 1000 },
      0.15,
    )

    expect(result.metricType).toBe('latency')
    expect(result.change).toBeCloseTo(20)
    expect(result.isRegressed).toBe(true)
    expect(result.isImprovement).toBe(false)
  })

  it('treats lower latency as an improvement', () => {
    const result = checkRegression(
      'Simple div element',
      { median: 0.8, opsPerSec: 1250 },
      { median: 1, opsPerSec: 1000 },
      0.15,
    )

    expect(result.metricType).toBe('latency')
    expect(result.change).toBeCloseTo(-20)
    expect(result.isRegressed).toBe(false)
    expect(result.isImprovement).toBe(true)
  })

  it('treats larger bundle size as a regression', () => {
    const result = checkRegression(
      'Bundle Size',
      { size: 22100, median: 22100, opsPerSec: 0.05 },
      { size: 21000, median: 21000, opsPerSec: 0.048 },
      0.05,
    )

    expect(result).toMatchObject({
      metricType: 'size',
      isRegressed: true,
    })
  })

  it('uses throughput fallback when median latency is unavailable', () => {
    const result = checkRegression(
      'Fallback throughput',
      { opsPerSec: 800 },
      { opsPerSec: 1000 },
      0.15,
    )

    expect(result).toMatchObject({
      metricType: 'throughput',
      change: -20,
      isRegressed: true,
    })
  })
})

describe('compareWithBaseline', () => {
  it('classifies faster latency as an improvement, not a regression', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const result = compareWithBaseline(
      {
        'Simple div element': {
          name: 'Simple div element',
          median: 0.8,
          opsPerSec: 1250,
        },
      },
      {
        'Simple div element': {
          name: 'Simple div element',
          median: 1,
          opsPerSec: 1000,
        },
      },
    )

    expect(result.regressions).toHaveLength(0)
    expect(result.improvements).toHaveLength(1)
    expect(result.improvements[0]).toMatchObject({
      name: 'Simple div element',
      metricType: 'latency',
    })
    expect(result.improvements[0].change).toBeCloseTo(-20)
  })

  it('keeps changes inside the threshold as non-significant', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const result = compareWithBaseline(
      {
        'Simple div element': {
          name: 'Simple div element',
          median: 1.05,
          opsPerSec: 952,
        },
      },
      {
        'Simple div element': {
          name: 'Simple div element',
          median: 1,
          opsPerSec: 1000,
        },
      },
    )

    expect(result.regressions).toHaveLength(0)
    expect(result.improvements).toHaveLength(0)
    expect(result.noChange).toHaveLength(1)
  })

  it('applies the bundle size threshold separately', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const result = compareWithBaseline(
      {
        'Bundle Size': {
          name: 'Bundle Size',
          size: 22100,
          sizeKB: '21.6KB',
          median: 22100,
          opsPerSec: 0.047,
        },
      },
      {
        'Bundle Size': {
          name: 'Bundle Size',
          size: 21000,
          sizeKB: '20.5KB',
          median: 21000,
          opsPerSec: 0.048,
        },
      },
    )

    expect(result.regressions).toEqual([
      expect.objectContaining({
        name: 'Bundle Size',
        metricType: 'size',
        threshold: 0.05,
      }),
    ])
  })
})

describe('comparison enforcement', () => {
  const timingRegression = {
    name: 'Signal.Computed derivation',
    change: 25,
    metricType: 'latency',
    threshold: 0.15,
  }
  const sizeRegression = {
    name: 'Bundle Size',
    change: 6,
    metricType: 'size',
    threshold: 0.05,
  }
  const results = {
    regressions: [timingRegression, sizeRegression],
    improvements: [],
    noChange: [],
    newMetrics: [],
  }

  it('reports timing regressions without blocking when disabled', () => {
    expect(getBlockingRegressions(results.regressions, false)).toEqual([sizeRegression])
  })

  it('blocks timing regressions when enforcement is enabled', () => {
    expect(getBlockingRegressions(results.regressions, true)).toEqual([
      timingRegression,
      sizeRegression,
    ])
  })

  it('always blocks bundle size regressions', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const passed = printSummary(
      {
        ...results,
        regressions: [sizeRegression],
      },
      { enforceTimingRegressions: false },
    )

    expect(passed).toBe(false)
  })

  it('passes when timing is the only regression and timing enforcement is disabled', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})

    const passed = printSummary(
      {
        ...results,
        regressions: [timingRegression],
      },
      { enforceTimingRegressions: false },
    )

    expect(passed).toBe(true)
  })
})
