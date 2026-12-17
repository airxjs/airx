import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const packArgs = ['pack', '--dry-run', '--json', '--ignore-scripts']
const output = execFileSync(
  process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : 'npm',
  process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', ...packArgs] : packArgs,
  {
    cwd: root,
    encoding: 'utf8',
  }
)

const [packResult] = JSON.parse(output)
const packedFiles = new Set(packResult.files.map(file => file.path))
const relativeImportPattern = /(?:from\s*|import\s*\(?\s*)['"](\.[^'"]+)['"]/g
const missingImports = []

for (const filePath of packedFiles) {
  if (!filePath.startsWith('output/')) continue
  if (!filePath.endsWith('.js') && !filePath.endsWith('.d.ts')) continue

  const source = readFileSync(join(root, filePath), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

  for (const match of source.matchAll(relativeImportPattern)) {
    const resolved = posix.normalize(posix.join(posix.dirname(filePath), match[1]))
    if (!packedFiles.has(resolved)) {
      missingImports.push(`${filePath} -> ${match[1]}`)
    }
  }
}

if (missingImports.length > 0) {
  console.error('npm package is missing imported files:')
  for (const missingImport of missingImports) {
    console.error(`  - ${missingImport}`)
  }
  process.exit(1)
}

console.log(`✅ npm pack contains ${packedFiles.size} files with all relative imports resolved`)
