import { hasRequiredModDownloads } from '#shared/required-mods'
import type { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { createError } from 'h3'
import { dataDir } from './data-dir'
import type { RequiredModEntry } from '#shared/required-mods'

// ===== 上传、远端下载与解压边界 =====
export const REQUIRED_INDEX_MAX_BYTES = 2 * 1024 * 1024
const MAX_ENTRIES = 1000
const MAX_JAR_BYTES = 256 * 1024 * 1024
const MAX_METADATA_BYTES = 1024 * 1024
const TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const DOWNLOAD_HOSTS = new Set(['cdn.modrinth.com', 'edge.forgecdn.net', 'mediafilez.forgecdn.net'])
const USER_AGENT = 'YouzaiWorldApi/required-mods (https://mcyzw.top)'
const ID_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/
const error = (message: string) => createError({ statusCode: 400, statusMessage: message })

export function requiredDownloadUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 2048) throw error('下载地址无效')
  let url: URL
  try { url = new URL(value) } catch { throw error('下载地址无效') }
  if (url.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(url.hostname) || url.port || url.username || url.password
    || url.search || url.hash) throw error('下载地址必须来自受信任的模组平台 CDN')
  return url
}

/** 只跟随受信任源之间的重定向，所有跳转共享完整响应超时。 */
async function fetchBytes(url: string, limit: number): Promise<Buffer> {
  const initial = new URL(url)
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let current = initial
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(current.href, { signal, redirect: 'manual', headers: { 'User-Agent': USER_AGENT } })
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location')
      await discardResponseBody(response)
      if (redirects >= MAX_REDIRECTS) throw error('平台重定向次数超过限制')
      if (!location) throw error('平台重定向缺少目标地址')
      let next: URL
      try { next = new URL(location, current) } catch { throw error('平台重定向地址无效') }
      if (initial.hostname === 'api.modrinth.com') {
        if (next.origin !== initial.origin || next.username || next.password || next.hash) throw error('平台 API 重定向超出受信任来源')
      } else requiredDownloadUrl(next.href)
      current = next
      continue
    }
    if (!response.body) throw error(`平台请求失败（HTTP ${response.status}）`)
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      if (!response.ok) throw error(`平台请求失败（HTTP ${response.status}）`)
      if (Number(response.headers.get('content-length') || 0) > limit) throw error('平台文件超过大小限制')
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        size += part.value.length
        if (size > limit) throw error('平台文件超过大小限制')
        chunks.push(part.value)
      }
    } finally {
      try { await reader.cancel() } catch { /* 传输中断不能覆盖原始下载错误 */ }
      reader.releaseLock()
    }
    return Buffer.concat(chunks)
  }
}

async function discardResponseBody(response: Response): Promise<void> {
  if (!response.body) return
  const reader = response.body.getReader()
  try { await reader.cancel() } catch { /* 重定向响应的取消失败不影响目标验证 */ }
  finally { reader.releaseLock() }
}

async function platformJson(endpoint: string): Promise<any> {
  return JSON.parse((await fetchBytes(`https://api.modrinth.com/v2/${endpoint}`, 4 * 1024 * 1024)).toString('utf8'))
}

/** Fabric Loader 接受字符串内原始换行；规范化控制字符后仍由 JSON.parse 严格解析结构。 */
function parseFabricMetadata(source: string): any {
  let quoted = false, escaped = false, normalized = ''
  for (const character of source.replace(/^\uFEFF/, '')) {
    if (quoted && character.charCodeAt(0) < 32) {
      if (escaped) normalized = normalized.slice(0, -1)
      normalized += JSON.stringify(character).slice(1, -1)
      escaped = false
      continue
    }
    if (escaped) { normalized += character; escaped = false; continue }
    if (quoted && character === '\\') { normalized += character; escaped = true; continue }
    if (character === '"') quoted = !quoted
    normalized += character
  }
  return JSON.parse(normalized)
}

export async function readFabricJar(bytes: Buffer): Promise<{ id: string; version: string; name: string; authors: string[] }> {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: false })
  const file = zip.file('fabric.mod.json')
  if (!file) throw error('jar 不含 fabric.mod.json，请勾选剔除')
  // JSZip 的中央目录大小在解压前检查，避免压缩炸弹。
  if ((file as any)._data?.uncompressedSize > MAX_METADATA_BYTES) throw error('Fabric 元数据过大')
  const metadataStream = file.nodeStream('nodebuffer') as Readable
  const metadataBytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    metadataStream.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_METADATA_BYTES) {
        reject(error('Fabric 元数据过大'))
        metadataStream.destroy()
        return
      }
      chunks.push(chunk)
    })
    metadataStream.once('error', reject)
    metadataStream.once('end', () => resolve(Buffer.concat(chunks)))
  })
  const metadata = parseFabricMetadata(metadataBytes.toString('utf8'))
  if (typeof metadata.id !== 'string' || !ID_PATTERN.test(metadata.id)
    || typeof metadata.version !== 'string' || !metadata.version.trim() || metadata.version.length > 256) throw error('Fabric id 或版本号无效')
  return { id: metadata.id, version: metadata.version, name: typeof metadata.name === 'string' ? metadata.name.slice(0, 256) : metadata.id,
    authors: Array.isArray(metadata.authors) ? metadata.authors.map((author: any) => typeof author === 'string' ? author : author?.name).filter((a: any) => typeof a === 'string').map((a: string) => a.slice(0, 128)).slice(0, 50) : [] }
}

async function cacheIcon(project: any): Promise<string> {
  try {
    const url = requiredDownloadUrl(project.icon_url)
    const directory = path.join(dataDir, 'required-mod-icons')
    const key = createHash('sha256').update(url.href).digest('hex')
    for (const extension of ['png', 'webp']) {
      try { await fs.access(path.join(directory, `${key}.${extension}`)); return `/api/mods/icons/${key}.${extension}` } catch { /* 首次获取 */ }
    }
    const bytes = await fetchBytes(url.href, 1024 * 1024)
    // 只缓存可识别的光栅格式，不保存远端 SVG/HTML。
    const png = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    const webp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    if (!png && !webp) return ''
    const name = key + (png ? '.png' : '.webp')
    await fs.mkdir(directory, { recursive: true })
    await fs.writeFile(path.join(directory, name), bytes)
    return `/api/mods/icons/${name}`
  } catch { return '' }
}

async function parseEntry(file: any): Promise<RequiredModEntry> {
  const entry: RequiredModEntry = { key: String(file.path), path: String(file.path), name: '', displayName: String(file.path), version: '', authors: [], icon: '',
    filename: '', downloads: [], hash: '', hashAlgorithm: 'sha512', fileSize: 0, projectId: '', error: '', excluded: false, change: 'added', previousVersion: '' }
  try {
    if (!Array.isArray(file.downloads) || !file.downloads.length || file.downloads.length > 10) throw error('缺少下载地址')
    entry.downloads = file.downloads.map((url: unknown) => requiredDownloadUrl(url).href)
    entry.filename = decodeURIComponent(new URL(entry.downloads[0]!).pathname.split('/').pop() || '')
    if (!/^[^/\\\x00-\x1f<>:"|?*]+\.jar$/i.test(entry.filename) || entry.filename.includes('..') || entry.filename.length > 240) throw error('下载文件名无效')
    entry.hashAlgorithm = /^[a-f0-9]{128}$/i.test(file.hashes?.sha512 || '') ? 'sha512' : 'sha1'
    entry.hash = String(file.hashes?.[entry.hashAlgorithm] || '').toLowerCase()
    if (!(entry.hashAlgorithm === 'sha512' ? /^[a-f0-9]{128}$/ : /^[a-f0-9]{40}$/).test(entry.hash)) throw error('缺少有效整包哈希')
    if (!Number.isSafeInteger(file.fileSize) || file.fileSize <= 0 || file.fileSize > MAX_JAR_BYTES) throw error('jar 大小无效或超过 256 MiB')
    entry.fileSize = file.fileSize
    // 先按整包哈希查询平台；平台不可用时，仍使用白名单下载读取真实 Fabric 元数据。
    let platform: any
    try { platform = await platformJson(`version_file/${entry.hash}?algorithm=${entry.hashAlgorithm}`) } catch { /* 链接反查只是增强项 */ }
    const metadataDirectory = path.join(dataDir, 'required-mod-metadata')
    const metadataPath = path.join(metadataDirectory, `${entry.hashAlgorithm}-${entry.hash}.json`)
    let metadata: Awaited<ReturnType<typeof readFabricJar>> | undefined
    try {
      const cached = JSON.parse(await fs.readFile(metadataPath, 'utf8'))
      if (cached.fileSize === entry.fileSize && ID_PATTERN.test(cached.id) && typeof cached.version === 'string') metadata = cached
    } catch { /* 缓存缺失时重新校验实际 jar */ }
    let bytes: Buffer | undefined
    for (const url of metadata ? [] : entry.downloads) {
      try {
        const candidate = await fetchBytes(url, entry.fileSize)
        if (candidate.length !== entry.fileSize || createHash(entry.hashAlgorithm).update(candidate).digest('hex') !== entry.hash) throw error('下载文件大小或整包哈希与 index 不符')
        bytes = candidate; break
      } catch (cause) { if (url === entry.downloads.at(-1)) throw cause }
    }
    if (!metadata) {
      metadata = await readFabricJar(bytes!)
      try {
        await fs.mkdir(metadataDirectory, { recursive: true })
        await fs.writeFile(metadataPath, JSON.stringify({ ...metadata, fileSize: entry.fileSize }))
      } catch { /* 元数据缓存不可写不影响已通过校验的解析结果 */ }
    }
    entry.name = metadata.id; entry.key = metadata.id; entry.version = metadata.version
    entry.displayName = metadata.name; entry.authors = metadata.authors
    if (platform?.project_id) {
      entry.projectId = String(platform.project_id)
      try {
        const project = await platformJson(`project/${encodeURIComponent(entry.projectId)}`)
        entry.displayName = project.title || entry.displayName
        entry.icon = await cacheIcon(project)
        if (!entry.authors.length && project.team) {
          const team = await platformJson(`team/${encodeURIComponent(project.team)}/members`)
          entry.authors = team.map((member: any) => member.user?.username).filter(Boolean)
        }
      } catch { /* 名称、作者、图标增强失败不影响 Fabric 元数据 */ }
    }
  } catch (cause: any) { entry.error = cause?.statusMessage || cause?.message || '解析失败'; entry.excluded = true }
  return entry
}

/** 不依赖文件名，下载并校验实际 jar 后返回上传预览。 */
export async function parseRequiredIndex(input: unknown): Promise<{ minecraft: string; entries: RequiredModEntry[] }> {
  const index = input as any
  if (!index || index.formatVersion !== 1 || index.game !== 'minecraft' || !Array.isArray(index.files) || index.files.length > MAX_ENTRIES
    || typeof index.dependencies?.minecraft !== 'string' || index.dependencies.minecraft.length > 64) throw error('不是有效的 modrinth.index.json（格式 1、Minecraft、最多 1000 条）')
  const onlineFiles = index.files.filter((file: any) => file && hasRequiredModDownloads(file))
  if (onlineFiles.some((file: any) => typeof file?.path === 'string' && file.path.startsWith('mods/') && (file.path.includes('..') || /[\x00-\x1f]/.test(file.path)))) throw error('index 包含非法文件路径')
  const files = onlineFiles.filter((file: any) => typeof file?.path === 'string' && /^mods\/[^/\\]+\.jar$/i.test(file.path))
  if (files.some((file: any) => file.path.includes('..') || /[\x00-\x1f]/.test(file.path))) throw error('index 包含非法文件路径')
  let next = 0
  const entries: RequiredModEntry[] = []
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
    for (;;) { const i = next++; if (i >= files.length) return; entries[i] = await parseEntry(files[i]) }
  }))
  const unique = new Map<string, RequiredModEntry>()
  for (const entry of entries) {
    if (entry.name === 'youzaiworldcore') continue
    const previous = unique.get(entry.key)
    if (!previous) { unique.set(entry.key, entry); continue }
    if (previous.version === entry.version && previous.hash !== entry.hash) throw error(`同模组同版本存在不同哈希：${entry.name}`)
    if (previous.version === entry.version) continue
    const compare = compareVersions(entry.version, previous.version)
    if (compare > 0) unique.set(entry.key, entry)
  }
  return { minecraft: index.dependencies.minecraft, entries: [...unique.values()] }
}

function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.match(/^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  const x = parse(a), y = parse(b)
  if (!x || !y) throw error(`同模组多版本无法精确排序：${a} / ${b}，请清理 index 后重传`)
  const xs = x[1]!.split('.').map(BigInt), ys = y[1]!.split('.').map(BigInt)
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) { const d = (xs[i] || 0n) - (ys[i] || 0n); if (d) return d > 0n ? 1 : -1 }
  if (!x[2] || !y[2]) return x[2] ? -1 : y[2] ? 1 : 0
  const xp = x[2].split('.'), yp = y[2].split('.')
  for (let i = 0; i < Math.max(xp.length, yp.length); i++) {
    const p = xp[i], q = yp[i]
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1
    if (p === q) continue
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q)
    if (pn && qn) return BigInt(p) > BigInt(q) ? 1 : -1
    if (pn !== qn) return pn ? -1 : 1
    return p > q ? 1 : -1
  }
  return 0
}

/** 更高本地版本仅在平台确认整包哈希、项目身份与 Fabric 元数据后通过。 */
export async function verifyNewerRequiredMod(required: RequiredModEntry, version: string, hash: string): Promise<boolean> {
  if (!required.projectId || !/^[a-f0-9]{128}$/.test(hash) || !version || version.length > 256) return false
  const platform = await platformJson(`version_file/${hash}?algorithm=sha512`)
  if (String(platform.project_id) !== required.projectId) return false
  const file = platform.files?.find((candidate: any) => candidate.hashes?.sha512 === hash)
  if (!file || !Number.isSafeInteger(file.size) || file.size > MAX_JAR_BYTES) return false
  const bytes = await fetchBytes(requiredDownloadUrl(file.url).href, file.size)
  if (createHash('sha512').update(bytes).digest('hex') !== hash) return false
  const metadata = await readFabricJar(bytes)
  return metadata.id === required.name && metadata.version === version
}
