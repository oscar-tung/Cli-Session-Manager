import { promises as fs } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

/** `@` 提及用的檔案搜尋：走訪工作目錄（略過常見的大型 / 產物資料夾），依關鍵字排序。 */

const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'dist',
  'build',
  'out',
  'release',
  'target',
  'bin',
  'obj',
  '.idea',
  '.vs',
  'coverage'
])
const MAX_FILES = 20000
const MAX_DEPTH = 12
const CACHE_MS = 30 * 1000
const RESULT_LIMIT = 50

let cache: { cwd: string; at: number; files: string[] } | undefined

async function walk(root: string): Promise<string[]> {
  const out: string[] = []
  const queue: [string, number][] = [[root, 0]]
  while (queue.length && out.length < MAX_FILES) {
    const [dir, depth] = queue.shift()!
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && depth < MAX_DEPTH) {
          out.push(relative(root, full).split(sep).join('/') + '/')
          queue.push([full, depth + 1])
        }
      } else if (e.isFile()) {
        out.push(relative(root, full).split(sep).join('/'))
      }
      if (out.length >= MAX_FILES) break
    }
  }
  return out
}

function score(path: string, q: string): number {
  const lower = path.toLowerCase()
  const base = lower.replace(/\/$/, '').split('/').pop() ?? lower
  if (base === q) return 0
  if (base.startsWith(q)) return 1
  if (base.includes(q)) return 2
  if (lower.includes(q)) return 3
  // 檔名依序包含每個字元（模糊比對，只看檔名避免整條路徑都符合）
  let i = 0
  for (const ch of base) if (ch === q[i]) i++
  return i === q.length ? 4 : -1
}

export async function searchFiles(cwd: string, query: string): Promise<string[]> {
  if (!cwd || !isAbsolute(cwd)) return []
  try {
    if (!(await fs.stat(cwd)).isDirectory()) return []
  } catch {
    return []
  }
  if (!cache || cache.cwd !== cwd || Date.now() - cache.at > CACHE_MS) {
    cache = { cwd, at: Date.now(), files: await walk(cwd) }
  }
  const q = query.trim().toLowerCase().replace(/\\/g, '/')
  if (!q) {
    // 沒有關鍵字時列出淺層項目
    return cache.files.filter((f) => !f.replace(/\/$/, '').includes('/')).slice(0, RESULT_LIMIT)
  }
  return cache.files
    .map((f) => [f, score(f, q)] as const)
    .filter(([, s]) => s >= 0)
    .sort((a, b) => a[1] - b[1] || a[0].length - b[0].length)
    .slice(0, RESULT_LIMIT)
    .map(([f]) => f)
}
