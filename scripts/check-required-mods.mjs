// 真实解析函数、路由与 SQLite 发布回归；远端平台使用固定响应，不启动 Nuxt 或碰运行库。
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { stripTypeScriptTypes } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import JSZip from 'jszip'
const root = new URL('../', import.meta.url)
const read = file => readFileSync(new URL(file, root), 'utf8')
const strip = source => stripTypeScriptTypes(source.replace(/\bexport /g, ''))
const shared = strip(read('shared/required-mods.ts'))
const createError = options => Object.assign(new Error(options.statusMessage), options)
const directory = await fs.mkdtemp(path.join(tmpdir(), 'required-mods-api-'))
const responses = new Map()
const jar = async (id, version) => { const zip = new JSZip(); zip.file('fabric.mod.json', JSON.stringify({ id, version, name: `显示 ${id}`, authors: ['作者甲'] })); return zip.generateAsync({ type: 'nodebuffer' }) }
const fakeFetch = async url => {
  const response = responses.get(url)
  if (!response) return new Response('', { status: 404 })
  return new Response(response, { headers: { 'content-length': String(Buffer.byteLength(response)) } })
}
const parserSource = read('server/utils/required-mods.ts').replace(/^import .*\n/gm, '')
const parserFactory = new Function('createHash', 'fs', 'path', 'JSZip', 'createError', 'dataDir', 'fetch', `${shared}${strip(parserSource)}; return { parseRequiredIndex, requiredDownloadUrl, verifyNewerRequiredMod, readFabricJar, fetchBytes }`)
const parser = parserFactory(createHash, fs, path, JSZip, createError, directory, fakeFetch)
const indexFile = async (id, version, filename = `${id}.jar`, indexPath = `[中文标签] ${id}.jar`) => {
  const bytes = await jar(id, version), hash = createHash('sha512').update(bytes).digest('hex')
  const url = `https://cdn.modrinth.com/data/project/versions/${version}/${encodeURIComponent(filename)}`
  responses.set(url, bytes)
  return { path: `mods/${indexPath}`, downloads: [url], hashes: { sha512: hash }, fileSize: bytes.length }
}
const index = files => ({ formatVersion: 1, game: 'minecraft', dependencies: { minecraft: '26.3' }, files })
let checks = 0
const check = async (name, action) => { await action(); checks++; process.stdout.write(`✓ ${name}\n`) }
let db
try {
  await check('HTTP 错误与响应头超限均释放响应体，取消失败保留原始错误', async () => {
    for (const [ok, size, cancellationFails] of [[false, 0, false], [true, 100, false], [false, 0, true]]) {
      let cancelled = 0, released = 0, reads = 0
      const reader = { read: async () => { reads++; return { done: true } },
        cancel: async () => { cancelled++; if (cancellationFails) throw new Error('取消失败') },
        releaseLock: () => { released++ } }
      const boundary = parserFactory(createHash, fs, path, JSZip, createError, directory,
        async () => ({ ok, status: 503, headers: { get: () => String(size) }, body: { getReader: () => reader } }))
      await assert.rejects(() => boundary.fetchBytes('https://cdn.modrinth.com/a.jar', 10),
        error => error.message === (ok ? '平台文件超过大小限制' : '平台请求失败（HTTP 503）'))
      assert.equal(cancelled, 1); assert.equal(released, 1); assert.equal(reads, 0)
    }
  })
  const first = await indexFile('real_mod', '1.0.0', 'wrong-name-999.jar')
  const next = await indexFile('real_mod', '1.2.0', 'updated.jar')
  const optional = await indexFile('optional_mod', '2.0.0')
  await check('中文标签和下载文件名不参与 Fabric id/版本判定', async () => {
    const parsed = await parser.parseRequiredIndex(index([first]))
    assert.equal(parsed.entries[0].name, 'real_mod', parsed.entries[0].error); assert.equal(parsed.entries[0].version, '1.0.0')
    assert.equal(parsed.entries[0].filename, 'wrong-name-999.jar'); assert.deepEqual(parsed.entries[0].authors, ['作者甲'])
  })
  await check('兼容真实 Fabric 元数据字符串中的原始换行、转义引号和 UTF-8 BOM', async () => {
    const zip = new JSZip()
    zip.file('fabric.mod.json', '\uFEFF' + '{"id":"multiline_mod","version":"1.0.0","description":"第一行\n第二行","name":"名称 \\"引号\\"","authors":["作者"]}')
    const metadata = await parser.readFabricJar(await zip.generateAsync({ type: 'nodebuffer' }))
    assert.equal(metadata.id, 'multiline_mod'); assert.equal(metadata.version, '1.0.0'); assert.equal(metadata.name, '名称 "引号"')
  })
  await check('JSON 缺失或为空的下载条目直接忽略，不产生待剔除项', async () => {
    const offline = [undefined, null, [], ['', '  '], 'https://cdn.modrinth.com/offline.jar']
      .map((downloads, i) => ({ path: `mods/local-${i}.jar`, downloads }))
    const parsed = await parser.parseRequiredIndex(index([first, ...offline]))
    assert.deepEqual(parsed.entries.map(entry => entry.name), ['real_mod'])
    assert.deepEqual((await parser.parseRequiredIndex(index(offline))).entries, [])
  })
  await check('同模组多版本精确选择较高版本，并固定排除 Core、非模组路径', async () => {
    const core = await indexFile('youzaiworldcore', '5.0')
    const parsed = await parser.parseRequiredIndex(index([first, next, core, { path: 'resourcepacks/a.zip' }, { path: 'overrides/a.jar' }]))
    assert.equal(parsed.entries.length, 1); assert.equal(parsed.entries[0].version, '1.2.0')
  })
  await check('缓存按整包哈希复用，不重复下载已经校验的 jar', async () => {
    responses.delete(first.downloads[0]); assert.equal((await parser.parseRequiredIndex(index([first]))).entries[0].name, 'real_mod')
  })
  await check('拒绝任意域名、重定向目标、凭据与目录穿越', async () => {
    for (const url of ['http://cdn.modrinth.com/a.jar', 'https://127.0.0.1/a.jar', 'https://cdn.modrinth.com.evil.test/a.jar', 'https://u:p@cdn.modrinth.com/a.jar']) assert.throws(() => parser.requiredDownloadUrl(url))
    await assert.rejects(() => parser.parseRequiredIndex(index([{ ...first, path: 'mods/../evil.jar' }])))
  })
  await check('整包哈希错误和非 Fabric jar 成为可剔除错误项', async () => {
    const parsed = await parser.parseRequiredIndex(index([{ ...first, hashes: { sha512: 'f'.repeat(128) } }]))
    assert.ok(parsed.entries[0].error); assert.equal(parsed.entries[0].excluded, true)
    const zip = new JSZip(); zip.file('x.txt', '不是模组'); await assert.rejects(async () => parser.readFabricJar(await zip.generateAsync({ type: 'nodebuffer' })))
  })
  db = new DatabaseSync(path.join(directory, 'test.db')); db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const source = read('server/utils/db.ts')
  const settings = source.slice(source.indexOf('export function getSetting('), source.indexOf('// ===== Core 标题页公告'))
  const business = source.slice(source.indexOf('// ===== 必需模组清单：'))
  const api = new Function('db', 'createError', 'randomUUID', `const get=(sql,...args)=>db.prepare(sql).get(...args); const run=(sql,...args)=>db.prepare(sql).run(...args); ${shared}${strip(settings)} ${strip(business)}; return { getRequiredModsSnapshot, saveRequiredModsDraft, publishRequiredModsDraft, listPublicRequiredMods, getRequiredModsDraft }`)(db, createError, randomUUID)
  let draft
  await check('未发布返回 503，预览不影响公开清单', async () => {
    assert.throws(() => api.listPublicRequiredMods(), error => error.statusCode === 503)
    const parsed = await parser.parseRequiredIndex(index([first, optional])); draft = api.saveRequiredModsDraft(parsed.minecraft, parsed.entries, '')
    assert.throws(() => api.listPublicRequiredMods(), error => error.statusCode === 503)
  })
  await check('剔除确认后原子发布，公开接口只返回必需项', () => {
    api.publishRequiredModsDraft(draft.token, ['optional_mod']); assert.equal(api.listPublicRequiredMods().mods.length, 1)
    assert.equal(api.getRequiredModsDraft(), null)
  })
  await check('新上传记忆剔除并展示版本变化与移除项', async () => {
    const parsed = await parser.parseRequiredIndex(index([next, optional])); draft = api.saveRequiredModsDraft(parsed.minecraft, parsed.entries, api.getRequiredModsSnapshot().revision)
    assert.equal(draft.entries.find(entry => entry.name === 'optional_mod').excluded, true)
    assert.equal(draft.entries.find(entry => entry.name === 'real_mod').change, 'changed')
    assert.equal(draft.entries.find(entry => entry.name === 'real_mod').previousVersion, '1.0.0')
    const removed = api.saveRequiredModsDraft('26.3', [draft.entries[0]], api.getRequiredModsSnapshot().revision)
    assert.equal(removed.entries.find(entry => entry.name === 'optional_mod').change, 'removed')
  })
  await check('过期 token、解析失败未剔除、并发发布均不覆盖已发布清单', () => {
    const before = api.getRequiredModsSnapshot(); assert.throws(() => api.publishRequiredModsDraft(draft.token, []), error => error.statusCode === 409)
    const broken = api.saveRequiredModsDraft('26.3', [{ ...draft.entries[0], name: '', error: '错误' }], before.revision)
    assert.throws(() => api.publishRequiredModsDraft(broken.token, []), error => error.statusCode === 400)
    assert.deepEqual(api.getRequiredModsSnapshot(), before)
    assert.throws(() => api.saveRequiredModsDraft('26.3', [], '旧版本'), error => error.statusCode === 409)
  })
  await check('更高版本平台确认必须匹配项目、整包哈希与真实 Fabric 元数据', async () => {
    const bytes = await jar('real_mod', '1.2.0'), hash = createHash('sha512').update(bytes).digest('hex')
    const url = 'https://cdn.modrinth.com/data/project/versions/next/real.jar'
    responses.set(url, bytes); responses.set(`https://api.modrinth.com/v2/version_file/${hash}?algorithm=sha512`, JSON.stringify({ project_id: 'project', files: [{ hashes: { sha512: hash }, url, size: bytes.length }] }))
    const required = { ...draft.entries[0], projectId: 'project' }
    assert.equal(await parser.verifyNewerRequiredMod(required, '1.2.0', hash), true)
    assert.equal(await parser.verifyNewerRequiredMod({ ...required, projectId: 'other' }, '1.2.0', hash), false)
    assert.equal(await parser.verifyNewerRequiredMod(required, '99.0', hash), false)
  })
  await check('后台 API 使用更新服务权限，公开 API 无需后台权限', () => {
    const permission = new Function(`${strip(read('shared/admin-api-permissions.ts'))};return pageKeyForApi`)()
    assert.equal(permission('/api/admin/required-mods/parse'), 'updates'); assert.equal(permission('/api/mods/required'), undefined)
  })
  await check('未发布的成功上传仍作为下一次上传差分基线，公开清单保持原状', async () => {
    const before = api.getRequiredModsSnapshot()
    const parsed = await parser.parseRequiredIndex(index([next]))
    api.saveRequiredModsDraft('26.3', parsed.entries, before.revision)
    const again = api.saveRequiredModsDraft('26.3', parsed.entries, before.revision)
    assert.equal(again.entries[0].change, 'unchanged')
    assert.equal(again.entries[0].previousVersion, '1.2.0')
    assert.deepEqual(api.getRequiredModsSnapshot(), before)
  })
  const route = file => new Function('defineEventHandler', 'getQuery', 'createError', 'listPublicRequiredMods', stripTypeScriptTypes(read(file).replace(/^import .*\n/gm, '')).replace('export default', 'return'))(handler => handler, event => event.query, createError, api.listPublicRequiredMods)
  await check('公开检查接口只返回名称、版本和整包哈希，不泄露下载地址', () => {
    const response = route('server/api/mods/required.get.ts')({})
    assert.equal(response.mods[0].name, 'real_mod'); assert.equal(response.mods[0].version, '1.0.0')
    assert.equal(response.mods[0].url, undefined); assert.equal(response.mods[0].downloads, undefined)
  })
  await check('公开下载接口固定白名单地址并拒绝旧清单版本和任意模组', () => {
    const download = route('server/api/mods/downloads.get.ts')
    const revision = api.getRequiredModsSnapshot().revision
    assert.equal(download({ query: { names: 'real_mod', revision } }).mods[0].url, first.downloads[0])
    assert.throws(() => download({ query: { names: 'real_mod', revision: 'old' } }), error => error.statusCode === 409)
    assert.throws(() => download({ query: { names: 'arbitrary', revision } }), error => error.statusCode === 400)
  })
  await check('没有下载条目的项不进入上传快照、后台预览或公开检查清单', () => {
    const snapshot = api.getRequiredModsSnapshot()
    const offline = { ...snapshot.entries[0], name: 'local_only', key: 'local_only', downloads: [], error: '没有下载地址', excluded: false }
    const draft = api.saveRequiredModsDraft('26.3', [snapshot.entries[0], offline], snapshot.revision)
    assert.ok(draft.entries.every(entry => entry.name !== 'local_only'))
    assert.ok(api.getRequiredModsDraft().entries.every(entry => entry.name !== 'local_only'))
    api.publishRequiredModsDraft(draft.token, [])
    assert.ok(api.getRequiredModsSnapshot().entries.every(entry => entry.name !== 'local_only'))
    assert.ok(api.listPublicRequiredMods().mods.every(entry => entry.name !== 'local_only'))
  })
  await check('历史已发布快照和旧预览中的无下载条目立即隐藏，发布时不会纳入检查', () => {
    const snapshot = api.getRequiredModsSnapshot()
    const offline = { ...snapshot.entries[0], name: 'legacy_local', key: 'legacy_local', downloads: [], error: '', excluded: false }
    const legacy = { ...snapshot, entries: [...snapshot.entries, offline] }
    const set = (key, value) => db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value))
    set('required_mods.published', legacy)
    set('required_mods.last_upload', legacy)
    set('required_mods.draft', { ...legacy, token: 'legacy-token', baselineRevision: snapshot.revision, publishedAt: new Date().toISOString() })
    assert.ok(api.getRequiredModsSnapshot().entries.every(entry => entry.name !== 'legacy_local'))
    assert.ok(api.getRequiredModsDraft().entries.every(entry => entry.name !== 'legacy_local'))
    assert.ok(api.listPublicRequiredMods().mods.every(entry => entry.name !== 'legacy_local'))
    api.publishRequiredModsDraft('legacy-token', [])
    assert.ok(api.getRequiredModsSnapshot().entries.every(entry => entry.name !== 'legacy_local'))
    const draft = api.saveRequiredModsDraft('26.3', snapshot.entries, api.getRequiredModsSnapshot().revision)
    assert.ok(draft.entries.every(entry => entry.name !== 'legacy_local'))
  })
  process.stdout.write(`必需模组 API 回归通过：${checks} 项。\n`)
} finally { db?.close(); await fs.rm(directory, { recursive: true, force: true }) }
