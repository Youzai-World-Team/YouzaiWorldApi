import type { AvailabilityPoint, AvailabilityMetrics, ServiceStatus, StatusTone } from './status'

export interface StatusNode {
  nickname: string
  status: StatusTone
  timestamp: number
  message: string
  lastSuccessAt?: number
  stale?: boolean
  system: { type: string; cpuUsage: number; memUsage: number }
}
export interface MinecraftStatus {
  status: StatusTone
  online: boolean
  host: string
  port: number
  players?: { online: number; max: number }
  version?: string
  protocol?: number | string
  delay?: number
  error?: string
  lastSuccessAt?: number
  stale?: boolean
  probeTarget?: string
  probePhase?: string
}
export interface StatusSnapshot {
  generatedAt: number
  refreshAfterMs: number
  overall: StatusTone
  services: ServiceStatus[]
  nodeName: string
  minecraftAddress: string
  node: StatusNode | null
  minecraft: MinecraftStatus | null
  history: AvailabilityPoint[]
  minecraftHistory: AvailabilityPoint[]
  availability: AvailabilityMetrics
  errors: Partial<Record<'node' | 'minecraft' | 'history' | 'storage' | 'worker', string>>
  stale?: boolean
}

export function serverStatusLabel(status: StatusTone | undefined, stale = false): string {
  if (stale && (status === 'operational' || status === 'degraded')) return '在线（最近数据）'
  return status === 'operational' ? '在线' : status === 'degraded' ? '在线（响应较慢）' : status === 'outage' ? '离线' : '状态未知'
}

export function serverStatusTone(status: StatusTone | undefined, stale = false): 'success' | 'warning' | 'error' | 'neutral' {
  if (stale || status === 'degraded') return 'warning'
  return status === 'operational' ? 'success' : status === 'outage' ? 'error' : 'neutral'
}

/** 请求持续失败时撤下旧在线判定；历史数据仍保留供查看。 */
export function statusAfterRequestFailure(snapshot: StatusSnapshot | null, message: string, now = Date.now()): StatusSnapshot | null {
  if (!snapshot) return null
  const expired = now - snapshot.generatedAt > 6 * 60 * 1000
  return {
    ...snapshot, stale: true, errors: { ...snapshot.errors, worker: message },
    node: snapshot.node ? {
      ...snapshot.node, status: expired ? 'unknown' : snapshot.node.status, stale: true,
      lastSuccessAt: snapshot.node.lastSuccessAt ?? (snapshot.node.status === 'operational' || snapshot.node.status === 'degraded' ? snapshot.node.timestamp : undefined),
      message: expired ? '实时检测失败，最近一次观测已过期' : snapshot.node.message,
    } : null,
    minecraft: snapshot.minecraft ? {
      ...snapshot.minecraft, status: expired ? 'unknown' : snapshot.minecraft.status,
      online: expired ? false : snapshot.minecraft.online, stale: true,
      lastSuccessAt: snapshot.minecraft.lastSuccessAt ?? (snapshot.minecraft.online ? snapshot.generatedAt : undefined),
      players: expired ? undefined : snapshot.minecraft.players,
      error: expired ? '实时检测失败，最近一次观测已过期' : snapshot.minecraft.error,
    } : null,
  }
}
