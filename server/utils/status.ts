import {
  getLatestStatusHistorySnapshot, getStatusHistoryData, saveStatusHistorySamples,
  type StatusHistorySampleInput,
} from './db'
import { createError } from 'h3'
import {
  aggregateAvailabilityPoints, availabilityState, isAvailableStatus, summarizeAvailability,
  type AvailabilityPoint, type StatusTone,
} from '#shared/status'

const STATUS_WORKER_URL = process.env.YZWC_STATUS_WORKER_URL?.trim() || 'https://status.mcyzw.top/api/status'
const MAX_HISTORY_POINTS = 96
const HISTORY_MS = 24 * 60 * 60 * 1000
const REFRESH_AFTER_MS = 60_000
const REQUEST_TIMEOUT_MS = 12_000
const FALLBACK_MAX_AGE_MS = 6 * 60 * 1000
const STATUS_BUCKET_MS = 5 * 60 * 1000
const NODE_NAME = 'EQAD-003'
const MINECRAFT_HOST = 'play.mcyzw.top'
const MINECRAFT_PORT = 25703

import type { StatusNode, MinecraftStatus, StatusSnapshot } from '#shared/admin-status'
export type { StatusNode, MinecraftStatus, StatusSnapshot } from '#shared/admin-status'
interface WorkerStatusResponse {
  generatedAt?: unknown
  capturedAt?: unknown
  refreshAfterMs?: unknown
  overall?: unknown
  node?: any
  minecraft?: any
  services?: any
  observed?: any
  history?: unknown
  errors?: Record<string, unknown>
  stale?: unknown
}
let pendingSnapshot: Promise<StatusSnapshot> | null = null

function finiteNumber(value: unknown, fallback = 0): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}
function timestamp(value: unknown): number {
  if (typeof value === 'string' && value.trim() && !/^\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  const number = finiteNumber(value)
  return number > 0 && number < 1_000_000_000_000 ? number * 1000 : Math.max(0, number)
}
function statusTone(value: unknown): StatusTone {
  return value === 'operational' || value === 'degraded' || value === 'outage' ? value : 'unknown'
}
function statusWorkerHistoryUrl(): string {
  const url = new URL(STATUS_WORKER_URL)
  const pathname = url.pathname.replace(/\/+$/, '')
  url.pathname = pathname.endsWith('/api/status/history') ? pathname
    : pathname.endsWith('/api/status') ? `${pathname}/history` : `${pathname}/api/status/history`
  url.searchParams.set('hours', '24')
  return url.toString()
}
async function requestJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    cache: 'no-store', headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.json()
}
function sourceError(error: unknown, source: string): string {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : ''
  if (name === 'TimeoutError' || name === 'AbortError') return `${source}响应超时`
  if (/^HTTP \d+$/.test(message)) return `${source}返回异常状态 ${message.slice(5)}`
  if (message === '状态 Worker 返回格式异常') return message
  return `无法连接${source}`
}
export function normalizeNodeResponse(payload: unknown): StatusNode {
  const envelope = payload as WorkerStatusResponse & { data?: any[] }
  const workerNode = envelope?.node
  const raw = workerNode || envelope?.data?.find((item) => item?.nickname === NODE_NAME)
  if (!raw || typeof raw !== 'object') throw new Error('节点监控返回格式异常')
  const reported = workerNode ? statusTone(raw.status) : timestamp(raw.timestamp) ? 'operational' : 'unknown'
  const age = Date.now() - timestamp(raw.timestamp)
  const expired = isAvailableStatus(reported) && (!timestamp(raw.timestamp) || age > 10 * 60 * 1000 || age < -60_000)
  const state = expired ? 'unknown' : reported
  return {
    nickname: String(raw.name || raw.nickname || NODE_NAME), status: state,
    timestamp: timestamp(raw.timestamp), message: expired ? '节点监控数据已过期或时间异常' : String(raw.message || '节点状态未知'),
    lastSuccessAt: timestamp(raw.lastSuccessAt) || undefined, stale: raw.stale === true,
    system: {
      type: String(raw.systemType || raw.system?.type || '未知'),
      cpuUsage: finiteNumber(raw.cpuUsage ?? raw.system?.cpuUsage) / (workerNode ? 100 : 1),
      memUsage: finiteNumber(raw.memoryUsage ?? raw.system?.memUsage) / (workerNode ? 100 : 1),
    },
  }
}
export function normalizeMinecraftResponse(payload: unknown): MinecraftStatus {
  const raw = (payload as WorkerStatusResponse)?.minecraft ?? payload as any
  if (!raw || typeof raw !== 'object' || typeof raw.online !== 'boolean') throw new Error('Minecraft 状态返回格式异常')
  // 兼容旧协议，但显式 unknown 永远不能由 online:false 推导为离线。
  const state = raw.status === undefined ? raw.online ? 'operational' : 'outage' : statusTone(raw.status)
  const online = isAvailableStatus(state) && raw.online === true
  const finalState = isAvailableStatus(state) && !online ? 'unknown' : state
  const address = String(raw.address || raw.host || MINECRAFT_HOST)
  const match = /^(.*):(\d+)$/.exec(address)
  return {
    status: finalState, online, host: match?.[1] || address,
    port: Math.max(1, Math.trunc(finiteNumber(raw.port ?? match?.[2], MINECRAFT_PORT))),
    players: online ? {
      online: Math.max(0, Math.trunc(finiteNumber(raw.playersOnline ?? raw.players?.online))),
      max: Math.max(0, Math.trunc(finiteNumber(raw.playersMax ?? raw.players?.max))),
    } : undefined,
    version: online && raw.version != null ? String(raw.version) : undefined,
    protocol: online && raw.protocol != null ? raw.protocol : undefined,
    delay: online ? Math.max(0, finiteNumber(raw.latencyMs ?? raw.delay)) : undefined,
    error: online ? undefined : String(raw.message || raw.error || (finalState === 'outage' ? '服务器离线' : 'Minecraft 状态未知')),
    lastSuccessAt: timestamp(raw.lastSuccessAt) || undefined, stale: raw.stale === true,
    probeTarget: typeof raw.probeTarget === 'string' ? raw.probeTarget : undefined,
    probePhase: typeof raw.probePhase === 'string' ? raw.probePhase : undefined,
  }
}
export function normalizeHistoryResponse(payload: unknown): AvailabilityPoint[] {
  const raw = payload as any
  const records = Array.isArray(raw?.history) ? raw.history : Array.isArray(raw?.samples)
    ? raw.samples.map((sample: any) => ({ time: sample.capturedAt, status: availabilityState(sample.node?.status) }))
    : Array.isArray(raw?.[NODE_NAME]) ? raw[NODE_NAME] : []
  return aggregateAvailabilityPoints(records.map((point: any) => ({
    time: timestamp(point.time), status: point.status === 'online' || point.status === 'offline' ? point.status : 'unknown',
  })).filter((point: AvailabilityPoint) => point.time > 0), MAX_HISTORY_POINTS)
}
function sampleFromWorker(sample: any, current = false): StatusHistorySampleInput | null {
  const generatedAt = timestamp(sample?.generatedAt ?? sample?.capturedAt)
  if (!generatedAt) return null
  const observed = sample.observed
  const node = observed?.node ?? sample.node
  const minecraft = observed?.minecraft ?? sample.minecraft
  const legacyStale = sample.stale === true && !observed
  const nodeTime = timestamp(node?.timestamp)
  const invalidCurrentNode = current && isAvailableStatus(node?.status)
    && (!nodeTime || generatedAt - nodeTime > 10 * 60 * 1000 || nodeTime - generatedAt > 60_000)
  const nodeStatus = legacyStale || node?.stale || invalidCurrentNode ? 'unknown' : statusTone(node?.status)
  const minecraftStatus = legacyStale || minecraft?.stale || isAvailableStatus(minecraft?.status) && minecraft?.online !== true
    ? 'unknown' : statusTone(minecraft?.status)
  return {
    capturedAt: current ? Math.floor(generatedAt / STATUS_BUCKET_MS) * STATUS_BUCKET_MS : generatedAt,
    overall: String(sample.overall || 'unknown'), nodeStatus, minecraftStatus,
    snapshot: { ...sample, node: { ...node, status: nodeStatus }, minecraft: { ...minecraft, status: minecraftStatus } },
  }
}
async function collectSnapshot(): Promise<StatusSnapshot> {
  // 当前状态与历史相互独立，并发请求，避免后台请求叠加两次超时。
  const [current, historyResult] = await Promise.allSettled([requestJson(STATUS_WORKER_URL), requestJson(statusWorkerHistoryUrl())])
  const errors: StatusSnapshot['errors'] = {}
  let payload: WorkerStatusResponse
  let fallback = false
  const receivedAt = Date.now()
  if (current.status === 'fulfilled' && current.value && typeof current.value === 'object'
    && (current.value as WorkerStatusResponse).node && typeof (current.value as WorkerStatusResponse).node === 'object'
    && (current.value as WorkerStatusResponse).minecraft && typeof (current.value as WorkerStatusResponse).minecraft === 'object'
    && timestamp((current.value as WorkerStatusResponse).generatedAt) >= receivedAt - FALLBACK_MAX_AGE_MS
    && timestamp((current.value as WorkerStatusResponse).generatedAt) <= receivedAt + 60_000) {
    payload = current.value as WorkerStatusResponse
  } else {
    const error = current.status === 'rejected' ? current.reason : new Error('状态 Worker 返回格式异常')
    let latest: WorkerStatusResponse | null = null
    try { latest = getLatestStatusHistorySnapshot() as WorkerStatusResponse | null } catch { /* 保留原始外呼错误。 */ }
    const age = Date.now() - timestamp(latest?.generatedAt ?? latest?.capturedAt)
    if (!latest || age < 0 || age > FALLBACK_MAX_AGE_MS) throw createError({ statusCode: 502, statusMessage: sourceError(error, '状态 Worker') })
    payload = latest
    fallback = true
    errors.worker = `${sourceError(error, '状态 Worker')}，当前显示最近一次记录`
  }
  for (const key of ['node', 'minecraft', 'history', 'storage', 'worker'] as const) {
    if (typeof payload.errors?.[key] === 'string' && !errors[key]) errors[key] = payload.errors[key]
  }
  let node: StatusNode | null = null
  let minecraft: MinecraftStatus | null = null
  try { node = normalizeNodeResponse(payload) } catch { errors.node ||= '节点监控返回格式异常' }
  try { minecraft = normalizeMinecraftResponse(payload) } catch { errors.minecraft ||= 'Minecraft 状态返回格式异常' }
  if (node?.status === 'unknown') errors.node ||= node.message
  if (minecraft?.status === 'unknown') errors.minecraft ||= minecraft.error
  const generatedAt = timestamp(payload.generatedAt ?? payload.capturedAt)
  if (!fallback) {
    const samples: StatusHistorySampleInput[] = []
    if (historyResult.status === 'fulfilled' && Array.isArray((historyResult.value as any)?.samples)) {
      for (const sample of (historyResult.value as any).samples) {
        const normalized = sampleFromWorker(sample)
        if (normalized) samples.push(normalized)
      }
      if ((historyResult.value as any).errors?.storage) errors.history = String((historyResult.value as any).errors.storage)
    } else errors.history = sourceError(historyResult.status === 'rejected' ? historyResult.reason : new Error('格式异常'), '状态历史服务')
    const sample = sampleFromWorker(payload, true)
    if (sample) samples.push(sample)
    try { saveStatusHistorySamples(samples) } catch (error) { errors.storage = sourceError(error, '状态历史数据库') }
  }
  let data = { history: [] as AvailabilityPoint[], minecraftHistory: [] as AvailabilityPoint[], availability: {
    node: summarizeAvailability([]), minecraft: summarizeAvailability([]),
  } }
  try { data = getStatusHistoryData(Date.now() - HISTORY_MS, MAX_HISTORY_POINTS) }
  catch (error) { errors.storage = sourceError(error, '状态历史数据库') }
  return {
    generatedAt, refreshAfterMs: Math.max(30_000, finiteNumber(payload.refreshAfterMs, REFRESH_AFTER_MS)),
    overall: statusTone(payload.overall), services: Array.isArray(payload.services) ? payload.services : [],
    nodeName: NODE_NAME, minecraftAddress: `${MINECRAFT_HOST}:${MINECRAFT_PORT}`,
    node, minecraft, ...data, errors, stale: fallback || payload.stale === true,
  }
}
export function getStatusSnapshot(): Promise<StatusSnapshot> {
  if (pendingSnapshot) return pendingSnapshot
  pendingSnapshot = collectSnapshot().finally(() => { pendingSnapshot = null })
  return pendingSnapshot
}
