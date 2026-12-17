import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseReleaseVersion(version) {
  const match = SEMVER_PATTERN.exec(version)
  if (!match) {
    throw new Error(`Unsupported release version '${version}'`)
  }

  const prerelease = match[4] ?? null
  return {
    version,
    tag: `v${version}`,
    numeric: prerelease === null,
    distTag: prerelease === null ? 'latest' : prerelease.split('.')[0],
  }
}

export function validateReleaseMetadata({
  packageName,
  packageVersion,
  inputVersion = '',
  eventName,
  ref,
  sha,
  releaseEventTag = '',
  tagSha = null,
}) {
  const parsed = parseReleaseVersion(packageVersion)

  if (eventName === 'workflow_dispatch') {
    if (ref !== 'refs/heads/main') {
      throw new Error('Manual releases must be dispatched from main')
    }
    if (!inputVersion) {
      throw new Error('A release version is required')
    }
    if (inputVersion !== packageVersion) {
      throw new Error(
        `Input version '${inputVersion}' does not match package.json version '${packageVersion}'`,
      )
    }
  } else if (eventName === 'release') {
    if (releaseEventTag !== parsed.tag) {
      throw new Error(
        `Release tag '${releaseEventTag}' does not match package.json tag '${parsed.tag}'`,
      )
    }
  } else {
    throw new Error(`Unsupported release event '${eventName}'`)
  }

  if (tagSha !== null && tagSha !== sha) {
    throw new Error(`Tag '${parsed.tag}' points to ${tagSha}, expected ${sha}`)
  }

  return {
    packageName,
    packageFile: `${packageName}-${packageVersion}.tgz`,
    ...parsed,
  }
}

export function formatGithubOutputs(metadata) {
  return [
    `package_name=${metadata.packageName}`,
    `version=${metadata.version}`,
    `tag=${metadata.tag}`,
    `dist_tag=${metadata.distTag}`,
    `prerelease=${!metadata.numeric}`,
    `package_file=${metadata.packageFile}`,
    '',
  ].join('\n')
}

function resolveTagCommit(tag, cwd) {
  try {
    return execFileSync('git', ['rev-parse', `refs/tags/${tag}^{commit}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

function main() {
  const cwd = process.cwd()
  const pkg = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'))
  const eventName = process.env.GITHUB_EVENT_NAME
  const packageVersion = pkg.version
  const tag = parseReleaseVersion(packageVersion).tag

  const metadata = validateReleaseMetadata({
    packageName: pkg.name,
    packageVersion,
    inputVersion: process.env.INPUT_VERSION,
    eventName,
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
    releaseEventTag: process.env.RELEASE_EVENT_TAG,
    tagSha: resolveTagCommit(tag, cwd),
  })

  const outputs = formatGithubOutputs(metadata)
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, outputs)
  } else {
    process.stdout.write(outputs)
  }

  console.log(
    `Preparing ${metadata.tag} (${metadata.packageName}@${metadata.version}, ` +
    `npm dist-tag: ${metadata.distTag})`,
  )
}

const entryPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (entryPath === import.meta.url) {
  try {
    main()
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
