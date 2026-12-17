// @vitest-environment node

import { describe, expect, it } from 'vitest'
import {
  formatGithubOutputs,
  parseReleaseVersion,
  validateReleaseMetadata,
} from './release-metadata.mjs'

const dispatchOptions = {
  packageName: 'airx',
  packageVersion: '0.10.0',
  inputVersion: '0.10.0',
  eventName: 'workflow_dispatch',
  ref: 'refs/heads/main',
  sha: 'abc123',
  tagSha: null,
}

describe('parseReleaseVersion', () => {
  it('uses the latest npm dist-tag for a stable version', () => {
    expect(parseReleaseVersion('0.10.0')).toEqual({
      version: '0.10.0',
      tag: 'v0.10.0',
      numeric: true,
      distTag: 'latest',
    })
  })

  it('uses the prerelease identifier as the npm dist-tag', () => {
    expect(parseReleaseVersion('0.11.0-beta.2')).toEqual({
      version: '0.11.0-beta.2',
      tag: 'v0.11.0-beta.2',
      numeric: false,
      distTag: 'beta',
    })
  })

  it('rejects versions without a full semver core', () => {
    expect(() => parseReleaseVersion('v0.10.0')).toThrow('Unsupported release version')
    expect(() => parseReleaseVersion('0.10')).toThrow('Unsupported release version')
  })
})

describe('validateReleaseMetadata', () => {
  it('accepts a manual dispatch from main for the package version', () => {
    expect(validateReleaseMetadata(dispatchOptions)).toMatchObject({
      packageName: 'airx',
      packageFile: 'airx-0.10.0.tgz',
      version: '0.10.0',
      tag: 'v0.10.0',
      distTag: 'latest',
      numeric: true,
    })
  })

  it('accepts a matching release event', () => {
    expect(
      validateReleaseMetadata({
        packageName: 'airx',
        packageVersion: '0.10.0',
        eventName: 'release',
        ref: 'refs/tags/v0.10.0',
        sha: 'abc123',
        releaseEventTag: 'v0.10.0',
        tagSha: 'abc123',
      }).tag,
    ).toBe('v0.10.0')
  })

  it('rejects manual dispatches outside main', () => {
    expect(() =>
      validateReleaseMetadata({ ...dispatchOptions, ref: 'refs/heads/dev' }),
    ).toThrow('must be dispatched from main')
  })

  it('rejects an input that differs from package.json', () => {
    expect(() =>
      validateReleaseMetadata({ ...dispatchOptions, inputVersion: '0.9.0' }),
    ).toThrow("does not match package.json version '0.10.0'")
  })

  it('rejects a release tag that differs from package.json', () => {
    expect(() =>
      validateReleaseMetadata({
        packageName: 'airx',
        packageVersion: '0.10.0',
        eventName: 'release',
        ref: 'refs/tags/v0.9.0',
        sha: 'abc123',
        releaseEventTag: 'v0.9.0',
        tagSha: 'abc123',
      }),
    ).toThrow("does not match package.json tag 'v0.10.0'")
  })

  it('rejects an existing tag that points to a different commit', () => {
    expect(() =>
      validateReleaseMetadata({ ...dispatchOptions, tagSha: 'different' }),
    ).toThrow("Tag 'v0.10.0' points to different, expected abc123")
  })

  it('accepts an existing tag that points to the release commit', () => {
    expect(
      validateReleaseMetadata({ ...dispatchOptions, tagSha: 'abc123' }).tag,
    ).toBe('v0.10.0')
  })
})

describe('formatGithubOutputs', () => {
  it('writes all outputs consumed by the workflow steps', () => {
    const metadata = validateReleaseMetadata({
      ...dispatchOptions,
      packageVersion: '0.11.0-beta.2',
      inputVersion: '0.11.0-beta.2',
    })

    expect(formatGithubOutputs(metadata)).toBe(
      [
        'package_name=airx',
        'version=0.11.0-beta.2',
        'tag=v0.11.0-beta.2',
        'dist_tag=beta',
        'prerelease=true',
        'package_file=airx-0.11.0-beta.2.tgz',
        '',
      ].join('\n'),
    )
  })
})
