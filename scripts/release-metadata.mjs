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
  existingTagRefSha = null,
  npmPublished = false,
  releaseExists = false,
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

  let tagAction = 'none'
  if (tagSha === null) {
    tagAction = 'create'
  } else if (tagSha !== sha) {
    if (npmPublished || releaseExists) {
      const reason = npmPublished
        ? 'npm already has this version'
        : 'a GitHub Release already exists'
      throw new Error(
        `Tag '${parsed.tag}' points to ${tagSha}, expected ${sha}; ` +
        `cannot move it because ${reason}`,
      )
    }
    if (eventName === 'release') {
      throw new Error(`Release tag '${parsed.tag}' points to ${tagSha}, expected ${sha}`)
    }
    tagAction = 'move'
  }

  return {
    packageName,
    packageFile: `${packageName}-${packageVersion}.tgz`,
    tagAction,
    existingTagRefSha: tagSha === null ? '' : (existingTagRefSha ?? tagSha),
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
    `tag_action=${metadata.tagAction}`,
    `existing_tag_ref_sha=${metadata.existingTagRefSha}`,
    '',
  ].join('\n')
}

function commandOutput(error) {
  return [error.stdout, error.stderr]
    .filter(Boolean)
    .map((part) => String(part))
    .join('\n')
}

function execNpm(args, cwd) {
  const options = {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }

  if (process.platform === 'win32') {
    return execFileSync(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', 'npm', ...args],
      options,
    )
  }

  return execFileSync('npm', args, options)
}

function queryNpmPublished(packageName, version, cwd) {
  try {
    const output = execNpm(
      ['view', `${packageName}@${version}`, 'version', '--json'],
      cwd,
    ).trim()
    return JSON.parse(output) === version
  } catch (error) {
    const output = commandOutput(error)
    if (output.includes('E404') || output.includes('404 No match found')) {
      return false
    }
    throw new Error(`Failed to check npm for ${packageName}@${version}: ${output.trim()}`)
  }
}

function queryGithubReleaseExists(tag, cwd) {
  const env = { ...process.env }
  if (!env.GH_TOKEN && env.GITHUB_TOKEN) {
    env.GH_TOKEN = env.GITHUB_TOKEN
  }

  try {
    execFileSync('gh', ['release', 'view', tag, '--json', 'tagName'], {
      cwd,
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return true
  } catch (error) {
    const output = commandOutput(error)
    if (/release not found/i.test(output)) {
      return false
    }
    throw new Error(`Failed to check GitHub Release '${tag}': ${output.trim()}`)
  }
}

function resolveTagState(tag, cwd) {
  try {
    const refSha = execFileSync('git', ['rev-parse', `refs/tags/${tag}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const tagSha = execFileSync('git', ['rev-parse', `refs/tags/${tag}^{commit}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return { refSha, tagSha }
  } catch {
    return { refSha: null, tagSha: null }
  }
}

function main() {
  const cwd = process.cwd()
  const pkg = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'))
  const eventName = process.env.GITHUB_EVENT_NAME
  const packageVersion = pkg.version
  const tag = parseReleaseVersion(packageVersion).tag
  const tagState = resolveTagState(tag, cwd)

  const metadata = validateReleaseMetadata({
    packageName: pkg.name,
    packageVersion,
    inputVersion: process.env.INPUT_VERSION,
    eventName,
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
    releaseEventTag: process.env.RELEASE_EVENT_TAG,
    tagSha: tagState.tagSha,
    existingTagRefSha: tagState.refSha,
    npmPublished: queryNpmPublished(pkg.name, packageVersion, cwd),
    releaseExists: queryGithubReleaseExists(tag, cwd),
  })

  const outputs = formatGithubOutputs(metadata)
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, outputs)
  } else {
    process.stdout.write(outputs)
  }

  console.log(
    `Preparing ${metadata.tag} (${metadata.packageName}@${metadata.version}, ` +
    `npm dist-tag: ${metadata.distTag}, tag action: ${metadata.tagAction})`,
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
