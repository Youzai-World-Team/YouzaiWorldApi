import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { isUtf8 } from 'node:buffer'
import { createError } from 'h3'
import { FEEDBACK_ENVIRONMENT, FEEDBACK_UPLOAD_LIMIT, type FeedbackReport } from '#shared/feedback'
import { requireGameUsername, requirePlayerUuid } from './game-input'

const MAX_METADATA = 64 * 1024
const MAX_ATTACHMENT = 10 * 1024 * 1024
const LOGS = new Set(['connection.log', 'latest.log', 'youzaiworldcore-client.log'])
const unpack = promisify(gunzip)

function invalid(): never {
  throw createError({ statusCode: 400, statusMessage: '反馈包格式、字段或附件不符合要求' })
}

function field(value: unknown, max: number, optional = false) {
  if (typeof value !== 'string' || value.includes('\0') || [...value].length > max || (!optional && !value.trim())) invalid()
  return value.trim()
}

function validFile(name: string, data: Buffer) {
  const prefix = (hex: string) => data.subarray(0, hex.length / 2).toString('hex') === hex
  switch (name.toLowerCase().split('.').pop()) {
    case 'log': case 'txt': case 'md': case 'json': case 'csv': return isUtf8(data) && !data.includes(0)
    case 'png': return prefix('89504e470d0a1a0a')
    case 'jpeg': case 'jpg': return prefix('ffd8ff')
    case 'gif': return prefix('474946383761') || prefix('474946383961')
    case 'webp': return prefix('52494646') && data.toString('latin1', 8, 12) === 'WEBP'
    case 'mp4': case 'mov': case 'm4v': return data.toString('latin1', 4, 8) === 'ftyp'
    case 'webm': case 'mkv': return prefix('1a45dfa3')
    case 'avi': return prefix('52494646') && data.toString('latin1', 8, 12) === 'AVI '
    default: return false
  }
}

export interface FeedbackFile {
  name: string
  log: boolean
  data: Buffer
}

// GZIP 内按顺序存放 UTF-8 清单和文件，每段以四字节大端长度开头。文件名永不参与路径拼接。
export async function parseFeedback(body: Buffer) {
  if (!body.length || body.length > FEEDBACK_UPLOAD_LIMIT) invalid()
  const bytes = await unpack(body, { maxOutputLength: FEEDBACK_UPLOAD_LIMIT }).catch(invalid)
  let offset = 0
  function part(max: number) {
    if (offset + 4 > bytes.length) invalid()
    const size = bytes.readUInt32BE(offset)
    offset += 4
    if (!size || size > max || offset + size > bytes.length) invalid()
    offset += size
    return bytes.subarray(offset - size, offset)
  }
  const manifest = part(MAX_METADATA)
  if (!isUtf8(manifest)) invalid()
  let input
  try { input = JSON.parse(manifest.toString()) } catch { invalid() }
  if (input?.version !== 1 || typeof input.online !== 'boolean' || typeof input.notify !== 'boolean'
    || !Array.isArray(input.logs) || input.logs.length > LOGS.size || !Array.isArray(input.attachments)
    || input.attachments.length > 5) invalid()

  const report: FeedbackReport = {
    username: requireGameUsername(field(input.username, 16)),
    uuid: requirePlayerUuid(field(input.uuid, 36)),
    description: field(input.description, 2000),
    reason: field(input.reason, 4096, true),
    online: input.online, notify: input.notify,
    environment: Object.fromEntries(Object.keys(FEEDBACK_ENVIRONMENT)
      .map(key => [key, field(input.environment?.[key], 256)])) as FeedbackReport['environment'],
  }
  const files: FeedbackFile[] = []
  const seen = new Set<string>()
  for (const [log, names] of [[true, input.logs], [false, input.attachments]] as const) {
    for (const raw of names) {
      const name = field(raw, 128)
      if ((log && !LOGS.has(name)) || (!log && LOGS.has(name.toLowerCase()))
        || /[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(name)
        || !name.includes('.') || seen.has(name.toLowerCase())) invalid()
      seen.add(name.toLowerCase())
      const data = part(log ? 4 * 1024 * 1024 : MAX_ATTACHMENT)
      if (!validFile(name, data)) invalid()
      files.push({ name, log, data })
    }
  }
  if (offset !== bytes.length) invalid()
  return { report, files }
}
