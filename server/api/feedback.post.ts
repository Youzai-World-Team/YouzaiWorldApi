import { createError, defineEventHandler, getHeader, getRequestIP, readRawBody } from 'h3'
import { createHash } from 'node:crypto'
import { FEEDBACK_UPLOAD_LIMIT } from '#shared/feedback'
import { createFeedback } from '../utils/db'
import { parseFeedback } from '../utils/feedback'

const WINDOW_MS = 10 * 60 * 1000
const MAX_ATTEMPTS = 6
const attempts = new Map<string, { until: number, count: number }>()
let active = 0

// 连接失败时无法经过游戏服签名。独立公开写入口，限制来源频率、并发和解压体积。
export default defineEventHandler(async (event) => {
  const length = Number(getHeader(event, 'content-length'))
  if (getHeader(event, 'content-type') !== 'application/gzip' || !Number.isSafeInteger(length) || length < 1
    || length > FEEDBACK_UPLOAD_LIMIT || getHeader(event, 'transfer-encoding')) {
    throw createError({ statusCode: 400, statusMessage: '请提交带有长度的 GZIP 反馈包' })
  }
  const now = Date.now()
  const ip = (getHeader(event, 'cf-connecting-ip') || getRequestIP(event) || 'unknown').slice(0, 64)
  for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key)
  const entry = attempts.get(ip) || { until: now + WINDOW_MS, count: 0 }
  if (active >= 2 || entry.count >= MAX_ATTEMPTS || attempts.size >= 10000) {
    throw createError({ statusCode: 429, statusMessage: '提交过于频繁，请稍后再试' })
  }
  entry.count++
  attempts.set(ip, entry)
  active++
  try {
    const body = await readRawBody(event, false)
    if (!body || body.length !== length) throw createError({ statusCode: 400, statusMessage: '反馈包不完整' })
    const { report, files } = await parseFeedback(body)
    return { ticket: createFeedback(report, files, createHash('sha256').update(body).digest('hex')) }
  } finally {
    active--
  }
})
