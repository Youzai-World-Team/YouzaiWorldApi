/** 隔离数据目录运行实际归档、查询和权限函数；不启动服务，不触碰运行库。 */
import { mkdtemp, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = await mkdtemp(path.join(tmpdir(), 'yzwc-game-chat-'))
try {
  const installed = await readdir(path.join(root, 'node_modules/.pnpm'))
  const version = installed.find(name => name.startsWith('esbuild@'))
  const h3 = installed.find(name => name.startsWith('h3@1.'))
  if (!version) throw new Error('请先执行 pnpm install')
  const { build } = await import(pathToFileURL(path.join(root, 'node_modules/.pnpm', version, 'node_modules/esbuild/lib/main.js')).href)
  const source = `
import assert from 'node:assert/strict'
import { randomUUID, createHash, createHmac } from 'node:crypto'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createEvent } from 'h3'
import * as db from ${JSON.stringify(path.join(root, 'server/utils/db.ts'))}
import { normalizeGameChatBatch } from ${JSON.stringify(path.join(root, 'shared/game-chat.ts'))}
import { pageKeyForApi } from ${JSON.stringify(path.join(root, 'shared/admin-api-permissions.ts'))}
let checks = 0
const check = (value, message) => { checks++; assert.ok(value, message) }
const rejected = (fn, status) => { checks++; assert.throws(fn, e => !status || e.statusCode === status) }
const recipient = { uuid: randomUUID(), name: 'Receiver' }
const record = (kind, extra = {}) => ({ id: randomUUID(), serverId: 'test', kind, origin: 'server', visibility: 'public',
 senderUuid: randomUUID(), senderName: 'Alex', recipients: [recipient], content: 'hello 100%_中文', occurredAt: 1000, world: 'minecraft:overworld', ...extra })
const rows = [record('chat'), record('private'), record('mod', { origin: 'client' }), record('death', { occurredAt: 2000 }),
 record('mod', { visibility: 'private' }), record('game', { serverId: 'other' })]
check(db.archiveGameChatBatch({ records: rows }).inserted === 6, '全批次写入')
check(db.archiveGameChatBatch({ records: rows }).inserted === 0, '重试幂等')
check(db.listGameChatRecords({}, true).total === 6, '授权查询全部记录')
const publicRows = db.listGameChatRecords({}, false)
check(publicRows.total === 3 && publicRows.records.every(r => r.visibility === 'public'), '记录与总数同时过滤受限消息')
check(db.listGameChatRecords({ group: 'private' }, false).total === 0, '禁止通过私信分组读受限记录')
check(db.listGameChatRecords({ group: 'mod' }, false).total === 0, '客户端/定向通知受限')
check(db.listGameChatRecords({ group: 'event' }, true).total === 2, '游戏事件包含游戏和死亡消息')
check(db.listGameChatRecords({ player: recipient.uuid }, true).total === 6, '收件人UUID筛选')
check(db.listGameChatRecords({ player: 'Receiver' }, false).total === 3, '收件人姓名筛选保持权限')
check(db.listGameChatRecords({ player: rows[0].senderUuid }, true).total === 1, '发送者UUID筛选')
check(db.listGameChatRecords({ from: 1500, to: 2500 }, true).total === 1, '时间范围筛选')
check(db.listGameChatRecords({ serverId: 'other' }, true).total === 1, '服务器隔离筛选')
check(db.listGameChatRecords({ search: '100%_' }, true).total === 6, 'LIKE通配符按字面量匹配')
check(db.listGameChatRecords({ search: "' OR 1=1 --" }, true).total === 0, '查询参数化')
check(db.listGameChatRecords({ page: 2, pageSize: 2 }, true).records.length === 2, '分页')
check(normalizeGameChatBatch({ records: [record('private')] })[0].visibility === 'private', '上传方不能公开私信')
check(normalizeGameChatBatch({ records: [record('mod', { origin: 'client' })] })[0].visibility === 'private', '上传方不能公开本机通知')
check(normalizeGameChatBatch({ records: [record('chat', { content: 'a\\u0000\\u001b\\r\\nb' })] })[0].content === 'a\\nb', '清除控制字符并规范换行')
for (const records of [[], Array(51).fill(rows[0]), [record('invalid')], [record('chat', { senderUuid: 'bad' })],
 [record('chat', { content: 'x'.repeat(65537) })], [record('chat', { occurredAt: -1 })]]) rejected(() => db.archiveGameChatBatch({ records }), 400)
rejected(() => db.archiveGameChatBatch({ records: [record('chat'), record('invalid')] }), 400)
check(db.listGameChatRecords({}, true).total === 6, '批次校验失败不部分入库')
const ordinary = db.createAdminUser('chat_reader', 'Test-chat-Password-739!')
check(db.adminFeatureAllows(ordinary, 'chat-game-records', 'view'), '普通后台用户默认可查看公开游戏记录')
check(!db.adminFeatureAllows(ordinary, 'chat-game-private', 'view'), '私信默认隐藏')
const granted = db.updateAdminPermissions(ordinary.id, { chat: 'view' }, { 'chat-game-private': 'view' })
check(db.adminFeatureAllows(granted, 'chat-game-private', 'view'), '单独授权受限记录')
const hidden = db.updateAdminPermissions(ordinary.id, { chat: 'hidden' }, { 'chat-game-private': 'view' })
check(!db.adminFeatureAllows(hidden, 'chat-game-private', 'view'), '页面权限封顶')
check(pageKeyForApi('/api/admin/game-chat') === 'chat', '接口登记后台页面权限')
const secret = 'test-only-game-api-key-12345678901234567890'
db.setSetting('game_api.key', secret)
process.env.YZWC_GAME_API_KEY = secret
const body = Buffer.from(JSON.stringify({ records: rows }))
const timestamp = String(Math.floor(Date.now() / 1000)), nonce = randomUUID()
function event(signature, headers = {}) {
 const request = new IncomingMessage(new Socket()); request.method = 'POST'; request.url = '/api/game/chat/archive'
 request.headers = { 'x-yzwc-timestamp': timestamp, 'x-yzwc-nonce': nonce, 'x-yzwc-signature': signature, ...headers }
 return createEvent(request, new ServerResponse(request))
}
const canonical = timestamp + '.' + nonce + '.POST./api/game/chat/archive.' + createHash('sha256').update(body).digest('hex')
const signature = createHmac('sha256', secret).update(canonical).digest('hex')
const authenticated = event(signature)
db.authenticateGameApiRequest(authenticated, body)
check(authenticated.context.yzwcGameRequestAuthenticated === true, '归档路径实际HMAC校验')
rejected(() => db.authenticateGameApiRequest(event(signature), body), 409)
rejected(() => db.authenticateGameApiRequest(event('0'.repeat(64), { 'x-yzwc-nonce': randomUUID() }), body), 401)
console.log('游戏聊天归档、筛选、权限和HMAC验证通过：' + checks + ' 项断言。')
`
  const input = path.join(temp, 'checks.ts')
  const output = path.join(temp, 'checks.mjs')
  await writeFile(input, source)
  await build({ entryPoints: [input], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    alias: { '#shared': path.join(root, 'shared'), h3: path.join(root, 'node_modules/.pnpm', h3, 'node_modules/h3/dist/index.mjs') },
    nodePaths: [path.join(root, 'node_modules')] })
  const result = spawnSync(process.execPath, [output], { encoding: 'utf8', cwd: temp,
    env: { ...process.env, YZWC_DATA_DIR: path.join(temp, 'data'), YZWC_MOJANG_DISABLED: '1', YZWC_IP_GEO_DISABLED: '1' } })
  process.stdout.write(result.stdout || '')
  process.stderr.write(result.stderr || '')
  if (result.status !== 0) process.exitCode = result.status || 1
} finally { await rm(temp, { recursive: true, force: true }) }
