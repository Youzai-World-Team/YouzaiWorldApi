// 使用真实 index 和整包哈希匹配的本地 jar 验证生产解析、发布及公开接口；不联网、不使用运行库。
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { stripTypeScriptTypes } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import JSZip from 'jszip'
import { execFileSync } from 'node:child_process'
const args = process.argv.slice(2)
const argument = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const indexPath = argument('--index'), mapPath = argument('--jar-map'), outputPath = argument('--output')
if (!indexPath || !mapPath) throw new Error('用法：node scripts/check-required-mods-index.mjs --index <index路径> --jar-map <sha512到本地jar路径的JSON> [--output <客户端验证数据>]')
const root = new URL('../', import.meta.url)
const read = file => readFileSync(new URL(file, root), 'utf8')
const strip = source => stripTypeScriptTypes(source.replace(/\bexport /g, ''))
const shared = strip(read('shared/required-mods.ts'))
const indexBytes = await fs.readFile(indexPath)
const index = JSON.parse(indexBytes.toString('utf8'))
const jarMap = JSON.parse(await fs.readFile(mapPath, 'utf8'))
// 独立使用 Python ZIP/JSON 读取参考元数据，避免以被测解析函数生成期望值。
const expectedMetadata = JSON.parse(execFileSync('python3', ['-B', '-c', `
import sys,json,zipfile
mapping=json.load(open(sys.argv[1]))
result={}
for digest,files in mapping.items():
    with zipfile.ZipFile(files[0]) as archive:
        result[digest]=json.loads(archive.read('fabric.mod.json').decode('utf-8-sig'), strict=False) if 'fabric.mod.json' in archive.namelist() else None
print(json.dumps(result))
`, mapPath], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }))
const directory = await fs.mkdtemp(path.join(tmpdir(), 'required-mods-real-index-'))
const createError = options => Object.assign(new Error(options.statusMessage), options)
const available = new Map(), byHash = new Map()
let checks = 0, jarReads = 0, platformFailures = 0, db
const check = async (name, action) => { await action(); checks++; process.stdout.write(`✓ ${name}\n`) }
try {
  await check('全部真实 jar 同时匹配 index 的大小、SHA-1 和 SHA-512', async () => {
    for (const file of index.files) {
      const localFile = jarMap[file.hashes.sha512]?.[0]
      assert.ok(localFile, `缺少哈希匹配的本地 jar：${file.path}`)
      const bytes = await fs.readFile(localFile)
      assert.equal(bytes.length, file.fileSize, file.path)
      assert.equal(createHash('sha1').update(bytes).digest('hex'), file.hashes.sha1, file.path)
      assert.equal(createHash('sha512').update(bytes).digest('hex'), file.hashes.sha512, file.path)
      const zip = await JSZip.loadAsync(bytes)
      const raw = zip.file('fabric.mod.json')
      const metadata = raw ? expectedMetadata[file.hashes.sha512] : null
      byHash.set(file.hashes.sha512, { localFile, metadata, bytesLength: bytes.length })
      for (const url of file.downloads) available.set(new URL(url).href, { localFile, hash: file.hashes.sha512 })
    }
  })
  // 所有远端访问均被替换；jar URL 只映射到已验证的本地文件，平台增强模拟不可用。
  const offlineFetch = async url => {
    const value = available.get(String(url))
    if (!value) { platformFailures++; return new Response('', { status: 503 }) }
    jarReads++
    const bytes = await fs.readFile(value.localFile)
    return new Response(bytes, { headers: { 'content-length': String(bytes.length) } })
  }
  const source = read('server/utils/required-mods.ts').replace(/^import .*\n/gm, '')
  const parser = new Function('createHash', 'fs', 'path', 'JSZip', 'createError', 'dataDir', 'fetch', `${shared}${strip(source)}; return {parseRequiredIndex}`)(createHash, fs, path, JSZip, createError, directory, offlineFetch)
  let parsed
  await check('生产解析器处理完整真实 index，平台离线时仍读取真实 Fabric 元数据', async () => {
    parsed = await parser.parseRequiredIndex(index)
    assert.equal(parsed.minecraft, index.dependencies.minecraft)
    assert.deepEqual(parsed.entries.filter(entry => entry.error).map(entry => ({ path: entry.path, error: entry.error })), [])
    const unique = new Map()
    for (const file of index.files) {
      const metadata = byHash.get(file.hashes.sha512).metadata
      if (metadata && metadata.id !== 'youzaiworldcore') unique.set(metadata.id, metadata)
    }
    assert.equal(parsed.entries.length, unique.size)
    for (const entry of parsed.entries) {
      const metadata = byHash.get(entry.hash).metadata
      assert.equal(entry.name, metadata.id, entry.path)
      assert.equal(entry.version, metadata.version, entry.path)
      assert.equal(entry.displayName, metadata.name || metadata.id, entry.path)
      assert.equal(entry.filename, decodeURIComponent(new URL(entry.downloads[0]).pathname.split('/').at(-1)), entry.path)
      assert.equal(entry.excluded, false, entry.path)
    }
    assert.ok(platformFailures > 0)
  })
  await check('再次上传复用整包哈希缓存，不重复读取远端 jar', async () => {
    const before = jarReads
    const again = await parser.parseRequiredIndex(index)
    assert.equal(jarReads, before)
    assert.deepEqual(again.entries, parsed.entries)
  })
  db = new DatabaseSync(path.join(directory, 'test.db'))
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const dbSource = read('server/utils/db.ts')
  const settings = dbSource.slice(dbSource.indexOf('export function getSetting('), dbSource.indexOf('// ===== Core 标题页公告'))
  const business = dbSource.slice(dbSource.indexOf('// ===== 必需模组清单：'))
  const api = new Function('db', 'createError', 'randomUUID', `const get=(sql,...args)=>db.prepare(sql).get(...args);const run=(sql,...args)=>db.prepare(sql).run(...args);${shared}${strip(settings)}${strip(business)};return {saveRequiredModsDraft,publishRequiredModsDraft,getRequiredModsSnapshot,listPublicRequiredMods}`)(db, createError, randomUUID)
  const route = file => new Function('defineEventHandler', 'getQuery', 'createError', 'listPublicRequiredMods', stripTypeScriptTypes(read(file).replace(/^import .*\n/gm, '')).replace('export default', 'return'))(handler => handler, event => event.query, createError, api.listPublicRequiredMods)
  let draft
  await check('完整清单上传预览不生效，确认后原子发布', () => {
    draft = api.saveRequiredModsDraft(parsed.minecraft, parsed.entries, '')
    assert.equal(draft.entries.filter(entry => entry.change === 'added').length, parsed.entries.length)
    assert.throws(() => api.listPublicRequiredMods(), error => error.statusCode === 503)
    api.publishRequiredModsDraft(draft.token, [])
    assert.equal(api.listPublicRequiredMods().mods.length, parsed.entries.length)
  })
  const requiredRoute = route('server/api/mods/required.get.ts'), downloadRoute = route('server/api/mods/downloads.get.ts')
  const required = requiredRoute({})
  const downloads = downloadRoute({ query: { revision: required.revision, names: required.mods.map(mod => mod.name).join(',') } })
  await check('真实公开清单和下载接口逐项保持 id、版本、整包哈希及白名单目标文件一致', () => {
    assert.equal(required.mods.length, parsed.entries.length)
    assert.equal(downloads.mods.length, parsed.entries.length)
    for (const mod of required.mods) {
      const entry = parsed.entries.find(entry => entry.name === mod.name)
      assert.equal(mod.version, entry.version); assert.equal(mod.hash, entry.hash)
      assert.equal(mod.hashAlgorithm, 'sha512'); assert.equal(mod.url, undefined)
      const download = downloads.mods.find(item => item.name === mod.name)
      assert.equal(download.url, entry.downloads[0]); assert.equal(download.fileSize, entry.fileSize)
      assert.equal(download.filename, entry.filename)
    }
  })
  await check('真实模组剔除记忆、重复上传差分及移除项正确', () => {
    const removedId = parsed.entries[0].name, excludedId = parsed.entries[1].name
    const snapshot = api.getRequiredModsSnapshot()
    draft = api.saveRequiredModsDraft(parsed.minecraft, parsed.entries, snapshot.revision)
    assert.ok(draft.entries.every(entry => entry.change === 'unchanged'))
    api.publishRequiredModsDraft(draft.token, [excludedId])
    assert.equal(api.listPublicRequiredMods().mods.length, parsed.entries.length - 1)
    draft = api.saveRequiredModsDraft(parsed.minecraft, parsed.entries.filter(entry => entry.name !== removedId), api.getRequiredModsSnapshot().revision)
    assert.equal(draft.entries.find(entry => entry.name === excludedId).excluded, true)
    assert.equal(draft.entries.find(entry => entry.name === removedId).change, 'removed')
  })
  if (outputPath) {
    await fs.mkdir(path.dirname(path.resolve(outputPath)), { recursive: true })
    await fs.writeFile(outputPath, JSON.stringify({ sourceIndex: path.resolve(indexPath), sourceIndexSha512: createHash('sha512').update(indexBytes).digest('hex'), required, downloads,
      jars: required.mods.map(mod => ({ name: mod.name, localFile: byHash.get(mod.hash).localFile, hash: mod.hash })) }, null, 2))
  }
  process.stdout.write(`真实 index 离线验证通过：${checks} 项，${index.files.length} 个文件，${parsed.entries.length} 个 Fabric 模组；外网请求 0 次。\n`)
} finally { db?.close(); await fs.rm(directory, { recursive: true, force: true }) }
