// 执行实际状态适配与 SQLite 函数，不启动 Nuxt，不读取运行期数据或访问网络。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { DatabaseSync } from 'node:sqlite'

const root = new URL('../', import.meta.url)
const read = file => readFileSync(new URL(file, root), 'utf8')
const compile = source => stripTypeScriptTypes(source.replace(/^import[\s\S]*?from ['"][^'"]+['"]\n/gm, '')
  .replace(/^export type [^\n]*\n/gm, '').replace(/\bexport /g, ''))
const shared = compile(read('shared/status.ts'))
const dbSource = read('server/utils/db.ts')
const db = new DatabaseSync(':memory:')
let checks = 0
const check = async (name, run) => { await run(); checks++; process.stdout.write(`✓ ${name}\n`) }
const createError = options => Object.assign(new Error(options.statusMessage), options)
try {
  for (const table of ['settings', 'status_history']) {
    db.exec(dbSource.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\s*\\([\\s\\S]*?\\);`))[0])
  }
  const business = dbSource.slice(dbSource.indexOf('export interface StatusHistorySampleInput'), dbSource.indexOf('export function getPasswordPolicy'))
  const store = new Function('db', `
    const STATUS_HISTORY_CLEARED_AT_SETTING = 'status_history.cleared_at'
    const all = (sql, ...params) => db.prepare(sql).all(...params)
    const get = (sql, ...params) => db.prepare(sql).get(...params)
    const run = (sql, ...params) => db.prepare(sql).run(...params)
    const getSetting = key => get('SELECT value FROM settings WHERE key = ?', key)?.value
    ${shared}
    ${compile(business)}
    return {saveStatusHistorySamples, getStatusHistoryData, getLatestStatusHistorySnapshot, clearStatusHistory}
  `)(db)
  const now = Math.floor(Date.now() / 300000) * 300000
  const current = (state = 'unknown', time = Date.now()) => ({
    generatedAt: time, refreshAfterMs: 60000, overall: 'degraded', services: [],
    node: {name: 'EQAD-003', status: 'unknown', timestamp: null, message: '返回异常状态 526'},
    minecraft: {address: 'play.mcyzw.top:25703', status: state, online: state === 'operational', message: '响应超时'},
    errors: {node: '返回异常状态 526', minecraft: '响应超时'},
  })
  let response = current()
  let history = []
  let failCurrent = false
  let failHistory = false
  let calls = 0
  const fetch = async (url, init) => {
    calls++
    assert.equal(init.cache, 'no-store')
    assert.equal(init.headers['Cache-Control'], 'no-cache')
    if (url.includes('/history')) {
      if (failHistory) throw new TypeError('network')
      return Response.json({samples: history})
    }
    if (failCurrent) throw new TypeError('network')
    return Response.json(response)
  }
  const api = new Function('store', 'fetch', 'createError', `
    const {getLatestStatusHistorySnapshot, getStatusHistoryData, saveStatusHistorySamples} = store
    ${shared}
    ${compile(read('server/utils/status.ts'))}
    return {getStatusSnapshot, normalizeMinecraftResponse}
  `)(store, fetch, createError)
  await check('未知保留原因；错误对象不能伪装成离线', () => {
    assert.equal(api.normalizeMinecraftResponse(current()).status, 'unknown')
    assert.throws(() => api.normalizeMinecraftResponse({}), /格式异常/)
    assert.equal(api.normalizeMinecraftResponse({minecraft:{status:'outage', online:false}}).status, 'outage')
  })
  await check('接口与实际 SQLite 保留未知，游戏历史独立计算', async () => {
    history = Array.from({length:288}, (_, i) => ({...current('operational'), generatedAt:undefined, capturedAt:now-(287-i)*300000}))
    response = current('operational')
    const result = await api.getStatusSnapshot()
    assert.equal(result.node.status, 'unknown')
    assert.equal(result.minecraft.status, 'operational')
    assert.equal(result.availability.node.onlinePercent, null)
    assert.equal(result.availability.node.coveragePercent, 0)
    assert.ok(result.history.every(point => point.status === 'unknown'))
    assert.equal(result.availability.minecraft.onlinePercent, 100)
    assert.ok(result.availability.minecraft.coveragePercent > 99)
  })
  await check('并发刷新只请求一组当前状态与历史', async () => {
    calls = 0
    await Promise.all([api.getStatusSnapshot(), api.getStatusSnapshot(), api.getStatusSnapshot()])
    assert.equal(calls, 2)
  })
  await check('沿用旧在线状态不写成新的有效在线样本', async () => {
    response = {...current('operational'), stale:true, observed:{node:current().node, minecraft:current().minecraft, services:[]}}
    const result = await api.getStatusSnapshot()
    assert.equal(result.minecraft.online, true)
    assert.equal(db.prepare('SELECT minecraft_status FROM status_history ORDER BY captured_at DESC LIMIT 1').get().minecraft_status, 'unknown')
  })
  await check('历史服务失败不隐藏实时状态，保留错误原因', async () => {
    response = current()
    failHistory = true
    const result = await api.getStatusSnapshot()
    assert.equal(result.minecraft.status, 'unknown')
    assert.ok(result.errors.history)
    failHistory = false
  })
  await check('短期记录可回退，超过六分钟不能永久复用', async () => {
    failCurrent = true
    const result = await api.getStatusSnapshot()
    assert.equal(result.stale, true)
    assert.match(result.errors.worker, /最近一次记录/)
    db.prepare('DELETE FROM status_history').run()
    const old = current('operational', Date.now()-7*60000)
    store.saveStatusHistorySamples([{capturedAt:old.generatedAt, overall:'operational',nodeStatus:'unknown',minecraftStatus:'operational',snapshot:old}])
    await assert.rejects(api.getStatusSnapshot(), error => error.statusCode === 502)
    failCurrent = false
  })
  await check('清除水位阻止旧历史导入，未知不改写为在线', () => {
    store.clearStatusHistory()
    assert.equal(store.saveStatusHistorySamples([{capturedAt:now-300000,nodeStatus:'unknown',minecraftStatus:'unknown',overall:'unknown',snapshot:current()}]),0)
    assert.equal(store.getStatusHistoryData().availability.node.onlinePercent,null)
  })
  await check('错误 Worker 响应不能创建离线样本', async () => {
    response = {}
    history = []
    await assert.rejects(api.getStatusSnapshot(), error => error.statusCode === 502)
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM status_history').get().count, 0)
  })
  await check('页面持续请求失败时撤下旧在线状态，不制造成功时间', () => {
    const helpers = new Function(`${compile(read('shared/admin-status.ts'))}; return {statusAfterRequestFailure, serverStatusLabel}`)()
    const old = {...current('operational', Date.now()-7*60000), availability:{}, history:[], minecraftHistory:[]}
    const expired = helpers.statusAfterRequestFailure(old, '请求失败')
    assert.equal(expired.minecraft.online, false)
    assert.equal(expired.minecraft.status, 'unknown')
    assert.equal(helpers.serverStatusLabel(expired.minecraft.status), '状态未知')
    assert.equal(helpers.statusAfterRequestFailure(current(), '请求失败').minecraft.lastSuccessAt, undefined)
  })
  process.stdout.write(`通过 ${checks} 项状态适配／SQLite／失败隔离检查。\n`)
} finally { db.close() }
