/** 隔离数据目录运行实际归档、查询和权限函数；不启动服务，不触碰运行库。 */
import { mkdtemp, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = await mkdtemp(path.join(tmpdir(), 'yzwc-feedback-'))
try {
  const installed = await readdir(path.join(root, 'node_modules/.pnpm'))
  const version = installed.find(name => name.startsWith('esbuild@'))
  const h3 = installed.find(name => name.startsWith('h3@1.'))
  if (!version) throw new Error('请先执行 pnpm install')
  const { build } = await import(pathToFileURL(path.join(root, 'node_modules/.pnpm', version, 'node_modules/esbuild/lib/main.js')).href)
  const source = `
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createEvent } from 'h3'
import submit from ${JSON.stringify(path.join(root, 'server/api/feedback.post.ts'))}
import { gzipSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import * as db from ${JSON.stringify(path.join(root, 'server/utils/db.ts'))}
import { parseFeedback } from ${JSON.stringify(path.join(root, 'server/utils/feedback.ts'))}
import { pageKeyForApi } from '#shared/admin-api-permissions'
import { adminPageKeyForPath } from '#shared/admin-page-permissions'
import { FEEDBACK_ENVIRONMENT } from '#shared/feedback'

const base = { version: 1, username: 'Alex', uuid: randomUUID(), online: true, notify: true, description: '问题描述',
  environment: Object.fromEntries(Object.keys(FEEDBACK_ENVIRONMENT).map(k => [k, '测试'])),
  reason: 'Timed out', logs: ['connection.log', 'latest.log'], attachments: ['操作.txt'] }
function part(data) {
  const size = Buffer.alloc(4)
  size.writeUInt32BE(data.length)
  return Buffer.concat([size, data])
}
function pack(changes = {}, file = Buffer.from('步骤')) {
  return gzipSync(Buffer.concat([part(Buffer.from(JSON.stringify({ ...base, ...changes }))),
    part(Buffer.from('连接')), part(Buffer.from('日志')), part(file)]))
}
const body = process.env.SAMPLE ? readFileSync(process.env.SAMPLE) : pack()
const {report, files} = await parseFeedback(body)
assert.equal(report.username, 'Alex')
assert.equal(report.description, '问题描述')
assert.equal(report.notify, true)
assert.equal(files.length, 3)
assert.equal(files[2].data.toString(), '步骤')
function event(headers = {}) {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/api/feedback'
  req.headers = { 'content-type': 'application/gzip', 'content-length': String(body.length), ...headers }
  req.rawBody = body
  return createEvent(req, new ServerResponse(req))
}
const { ticket } = await submit(event())
assert.match(ticket, /^YZ-[0-9A-F]{16}$/)
assert.equal((await submit(event())).ticket, ticket)
await assert.rejects(submit(event({ 'content-type': 'application/json' })))
await assert.rejects(submit(event({ 'content-length': String(65 * 1024 * 1024) })))
for (let i = 0; i < 4; i++) await submit(event())
await assert.rejects(submit(event()), e => e.statusCode === 429)
assert.equal(db.listFeedback({}).total, 1)
assert.equal(db.listFeedback({ search: 'aLeX' }).items[0].ticket, ticket)
assert.equal(db.listFeedback({ search: ticket }).total, 1)
assert.equal(db.listFeedback({ search: 'nope' }).total, 0)
const detail = db.getFeedback(ticket)
assert.equal(detail.files[2].name, '操作.txt')
assert.equal(db.feedbackFile(ticket, detail.files[2].id).data.toString(), '步骤')
assert.throws(() => db.feedbackFile('wrong', detail.files[2].id))
assert.equal(adminPageKeyForPath('/feedback'), 'feedback')
assert.equal(pageKeyForApi('/api/admin/feedback/' + ticket + '/file'), 'feedback')
const user = db.createAdminUser('feedback_test', 'Test-Feedback-Password-783!')
assert.equal(user.permissions.feedback, 'hidden')
assert.equal(db.updateAdminPermissions(user.id, {feedback: 'view'}, {}).permissions.feedback, 'view')
const sent = []
const deliver = async (...values) => sent.push(values)
const update = (key) => db.addFeedbackUpdate(key, 'admin', '进展', deliver)
assert.equal(await update(ticket), 'unavailable')
db.upsertGameAccount({username: 'Alex', usernameLower: 'alex', uuid: report.uuid, email: 'alex@example.org', password: '',
 lastIp: '', lastLoginIp: '', lastAuthenticatedDate: null, registrationDate: null, loginTries: 0, lastKickedDate: null,
 lastPosition: null, inPlaceRespawnCount: 0})
assert.equal(await update(db.createFeedback({...report, notify: false}, [], 'two')), 'declined')
assert.equal(await update(db.createFeedback({...report, uuid: randomUUID()}, [], 'three')), 'unavailable')
assert.equal(await update(ticket), 'sent')
assert.deepEqual(sent, [['alex@example.org','进展']])
assert.equal(await db.addFeedbackUpdate(ticket,'admin','失败',async () => { throw Error() }), 'failed')
assert.equal(db.getFeedback(ticket).history[0].delivery, 'failed')
assert.equal(db.getFeedback(ticket).history.length, 3)
await assert.rejects(db.addFeedbackUpdate(ticket,'admin',' ',deliver))
for (const changes of [
  {description: ''}, {description: '字'.repeat(2001)}, {username:'非法'}, {uuid:'no'}, {notify:1},
  {attachments: ['../操作.txt']}, {attachments: ['fake.png']}, {attachments: ['bad.exe']},
  {attachments: Array(6).fill('操作.txt')}, {logs: ['unknown.log']}, {logs:['latest.log','latest.log']},
  {version:2}, {environment:{}},
]) await assert.rejects(parseFeedback(pack(changes)), e => e.statusCode === 400)
await assert.rejects(parseFeedback(body.subarray(0, -1)))
await assert.rejects(parseFeedback(pack({}, Buffer.alloc(10 * 1024 * 1024 + 1, 65))))
await parseFeedback(pack({description:'字'.repeat(2000)}, Buffer.alloc(10 * 1024 * 1024, 65)))
console.log('反馈协议、工单持久化、权限、邮件投递和边界校验通过。')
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
