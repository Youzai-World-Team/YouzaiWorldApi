// 重放真实 Forge CDN 跳转和原始 jar，验证下载重定向与来源边界；不访问外网或运行库。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { stripTypeScriptTypes } from 'node:module'
import JSZip from 'jszip'
const args = process.argv.slice(2)
const argument = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }
const indexPath = argument('--index'), modsPath = argument('--mods')
if (!indexPath || !modsPath) throw new Error('用法：node scripts/check-required-mods-redirects.mjs --index <index路径> --mods <原始jar目录>')
const root = new URL('../', import.meta.url)
const read = name => readFileSync(new URL(name, root), 'utf8')
const strip = source => stripTypeScriptTypes(source.replace(/\bexport /g, ''))
const shared = strip(read('shared/required-mods.ts'))
const source = strip(read('server/utils/required-mods.ts').replace(/^import .*\n/gm, ''))
const directory = await fs.mkdtemp(path.join(tmpdir(), 'required-redirects-'))
const createError = value => Object.assign(new Error(value.statusMessage), value)
const factory = new Function('createHash', 'fs', 'path', 'JSZip', 'createError', 'dataDir', 'fetch', `${shared}${source};return {parseRequiredIndex,fetchBytes}`)
const make = fetch => factory(createHash, fs, path, JSZip, createError, directory, fetch)
let checks = 0
const check = async (name, action) => { await action(); checks++; process.stdout.write(`✓ ${name}\n`) }
try {
  const index = JSON.parse(await fs.readFile(indexPath, 'utf8'))
  const files = index.files.filter(file => /\/(epherolib|cupboard)-/.test(file.path))
  assert.equal(files.length, 2)
  const originals = new Map()
  await check('epherolib/cupboard 原始 jar 与上传 index 的双哈希及大小完全匹配', async () => {
    for (const file of files) {
      const bytes = await fs.readFile(path.join(modsPath, path.basename(file.path)))
      assert.equal(bytes.length, file.fileSize)
      assert.equal(createHash('sha1').update(bytes).digest('hex'), file.hashes.sha1)
      assert.equal(createHash('sha512').update(bytes).digest('hex'), file.hashes.sha512)
      originals.set(file.downloads[0], bytes)
    }
  })
  await check('重放真实 Edge → Mediafilez 302 后，生产解析器成功读取两个模组的正确 id/version', async () => {
    let redirects = 0
    const parser = make(async (url, options) => {
      assert.equal(options.redirect, 'manual')
      if (String(url).startsWith('https://api.modrinth.com/')) return new Response('', { status: 404 })
      if (originals.has(url)) {
        redirects++
        return new Response('', { status: 302, headers: { location: url.replace('edge.forgecdn.net', 'mediafilez.forgecdn.net') } })
      }
      const original = String(url).replace('mediafilez.forgecdn.net', 'edge.forgecdn.net')
      if (!originals.has(original)) throw new Error('出现意外下载地址')
      return new Response(originals.get(original))
    })
    const parsed = await parser.parseRequiredIndex({ ...index, files })
    assert.equal(redirects, 2)
    assert.deepEqual(parsed.entries.filter(entry => entry.error), [])
    assert.equal(parsed.entries.find(entry => entry.name === 'epherolib').version, '1.3.0')
    assert.equal(parsed.entries.find(entry => entry.name === 'cupboard').version, '26.3-4.2')
  })
  await check('支持所有标准 GET 重定向状态和相对目标地址', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      let calls = 0
      const parser = make(async url => {
        calls++
        if (String(url).endsWith('/start.jar')) return new Response('跳转', { status, headers: { location: '/target.jar' } })
        assert.equal(url, 'https://edge.forgecdn.net/target.jar')
        return new Response('文件')
      })
      assert.equal((await parser.fetchBytes('https://edge.forgecdn.net/start.jar', 10)).toString(), '文件')
      assert.equal(calls, 2)
    }
  })
  await check('在发出下一跳请求之前拒绝任意域名、内网、降级、端口、凭据与查询注入', async () => {
    for (const location of ['https://evil.test/a.jar', 'https://127.0.0.1/a.jar', '//evil.test/a.jar',
      'http://mediafilez.forgecdn.net/a.jar', 'https://mediafilez.forgecdn.net:444/a.jar',
      'https://user@mediafilez.forgecdn.net/a.jar', 'https://mediafilez.forgecdn.net/a.jar?url=evil',
      'https://mediafilez.forgecdn.net.evil.test/a.jar', 'https://mediafilez.forgecdn.net/a.jar#fragment']) {
      let calls = 0
      const parser = make(async () => { calls++; return new Response('', { status: 302, headers: { location } }) })
      await assert.rejects(() => parser.fetchBytes('https://edge.forgecdn.net/start.jar', 10))
      assert.equal(calls, 1)
    }
  })
  await check('跳转循环、缺失 Location 和跳转后的响应体超限均明确失败', async () => {
    let calls = 0
    const loop = make(async () => { calls++; return new Response(null, { status: 302, headers: { location: '/start.jar' } }) })
    await assert.rejects(() => loop.fetchBytes('https://edge.forgecdn.net/start.jar', 10), /重定向次数/)
    assert.equal(calls, 6)
    await assert.rejects(() => make(async () => new Response(null, { status: 302 })).fetchBytes('https://edge.forgecdn.net/start.jar', 10), /缺少目标/)
    const oversized = make(async url => String(url).endsWith('/start.jar')
      ? new Response(null, { status: 302, headers: { location: '/target.jar' } })
      : new Response('超过上限'))
    await assert.rejects(() => oversized.fetchBytes('https://edge.forgecdn.net/start.jar', 1), /大小限制/)
  })
  await check('平台元数据 API 仅允许同源跳转，不能转到文件 CDN 或其他地址', async () => {
    let calls = 0
    const parser = make(async () => { calls++; return new Response(null, { status: 302, headers: { location: 'https://cdn.modrinth.com/file.jar' } }) })
    await assert.rejects(() => parser.fetchBytes('https://api.modrinth.com/v2/project/example', 10), /API 重定向/)
    assert.equal(calls, 1)
  })
  process.stdout.write(`真实 Forge 重定向回归通过：${checks} 项。\n`)
} finally { await fs.rm(directory, { recursive: true, force: true }) }
