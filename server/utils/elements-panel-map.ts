import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { MAP_BLOCK_LIMIT, MAP_MAX_TILE, MAP_MIN_TILE, MAP_TILE_SIZE, type GameMapIndex,
  type GameMapPlayer, type GameMapPlayers, type GameMapTile } from '#shared/game-map'
import { mcsmInstanceKey } from '#shared/mcsm-instance'
import { getMcsmConfig, getMcsmManagedInstance } from './db'
import { callPanel, createManagedInstanceGuard } from './mcsm'

const WORLD_ID = /^[a-f0-9]{24}$/
const DIMENSION_ID = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/
const PNG_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
const MAX_TILE_BASE64 = 128_000
const MAX_TILE_CHUNKS = (MAP_TILE_SIZE / 16) ** 2
const PLAYER_WARNINGS: Record<string, string> = {
  MC_MAP_RCON_UNAVAILABLE: '面板无法连接游戏服务器的 RCON。',
  MC_MAP_RCON_AUTH: '面板连接游戏服务器时 RCON 认证失败。',
  MC_MAP_RCON_RESPONSE: 'RCON 返回的玩家信息无效或不完整。',
  MC_MAP_PLAYERS_LIMIT: '面板最多返回 512 名在线玩家。',
  MC_MAP_PLAYERS_POSITION_UNAVAILABLE: '面板未能读取部分在线玩家的坐标。',
  MC_MAP_RCON_BUSY: '实例正在处理其他操作，暂时无法读取在线玩家坐标。',
  MC_MAP_RCON_UNSUPPORTED: '当前游戏服务端不支持通过 RCON 读取玩家坐标。',
}

function invalidPanelData(): never {
  throw createError({ statusCode: 502, statusMessage: 'ElementsPanel 返回了无法解析的地图数据' })
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
}

function boundedNumber(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function mapCoordinate(value: unknown): value is number {
  return boundedNumber(value, -MAP_BLOCK_LIMIT, MAP_BLOCK_LIMIT)
}

function dimensionId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && DIMENSION_ID.test(value)
}

function worldId(value: unknown): value is string {
  return typeof value === 'string' && WORLD_ID.test(value)
}

function panelMap(source?: unknown) {
  const config = getMcsmConfig()
  if (!config.baseUrl || !config.apiKey) {
    throw createError({ statusCode: 503, statusMessage: '请先在站点设置中配置 ElementsPanel 地址与 ApiKey' })
  }
  const target = getMcsmManagedInstance()
  if (!target) {
    throw createError({ statusCode: 503, statusMessage: '请先在站点设置中选择要读取地图的管理实例' })
  }
  const id = createHash('sha256').update(JSON.stringify([config.baseUrl, mcsmInstanceKey(target)])).digest('hex')
  if (source !== undefined && id !== source) {
    throw createError({ statusCode: 409, statusMessage: '地图来源已变更，请重新读取地图' })
  }
  const query = { uuid: target.instanceUuid, daemonId: target.daemonId }
  const assertCurrent = createManagedInstanceGuard(query.uuid, query.daemonId)
  return {
    id,
    async read(endpoint: 'worlds' | 'tile' | 'players', params: Record<string, string | number>) {
      let data: unknown
      try {
        data = await callPanel<unknown>(`/api/mc-tools/map/${endpoint}`, { query: { ...params, ...query } })
      } catch (error) {
        assertCurrent()
        const timedOut = (error as { statusCode?: number })?.statusCode === 504
        throw createError({
          statusCode: timedOut ? 504 : 502,
          statusMessage: timedOut ? '读取 ElementsPanel 地图超时' :
            'ElementsPanel 地图读取失败，请检查 mc-tools 插件、节点连接和 ApiKey 权限',
        })
      }
      assertCurrent()
      return data
    },
  }
}

export async function readPanelMapIndex(refresh: boolean): Promise<GameMapIndex> {
  const panel = panelMap()
  const raw = await panel.read('worlds', { refresh: refresh ? 1 : 0 })
  if (!Array.isArray(raw)) invalidPanelData()
  const ids = new Set<string>()
  const worlds = raw.map((value) => {
    const item = record(value)
    const spawn = record(item?.spawn)
    if (!item || !worldId(item.id) || ids.has(item.id) || typeof item.name !== 'string'
      || !dimensionId(item.dimension) || !mapCoordinate(spawn?.x) || !mapCoordinate(spawn?.z)) invalidPanelData()
    ids.add(item.id)
    return { id: item.id, name: item.name.trim().slice(0, 128) || 'Minecraft', dimension: item.dimension,
      spawn: { x: spawn.x, z: spawn.z } }
  })
  return { source: panel.id, worlds }
}

function requireSource(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw createError({ statusCode: 400, statusMessage: '地图来源无效' })
  }
  return value
}

function tileCoordinate(value: unknown): number {
  const number = typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isInteger(number) || number < MAP_MIN_TILE || number > MAP_MAX_TILE) {
    throw createError({ statusCode: 400, statusMessage: '地图瓦片坐标无效' })
  }
  return number
}

export async function readPanelMapTile(query: Record<string, unknown>): Promise<GameMapTile> {
  if (!worldId(query.world)) throw createError({ statusCode: 400, statusMessage: '地图存档标识无效' })
  const x = tileCoordinate(query.x), z = tileCoordinate(query.z)
  const panel = panelMap(requireSource(query.source))
  const item = record(await panel.read('tile', { world: query.world, x, z }))
  if (!item || !boundedNumber(item.chunks, 0, MAX_TILE_CHUNKS) || !Number.isInteger(item.chunks)
    || !boundedNumber(item.warnings, 0, MAX_TILE_CHUNKS) || !Number.isInteger(item.warnings)
    || typeof item.image !== 'string' || item.image.length > MAX_TILE_BASE64
    || !item.image.startsWith('iVBORw0KGgo') || !PNG_BASE64.test(item.image)) invalidPanelData()
  const header = Buffer.from(item.image.slice(0, 32), 'base64')
  if (header.length !== 24 || header.toString('ascii', 12, 16) !== 'IHDR'
    || header.readUInt32BE(16) !== MAP_TILE_SIZE || header.readUInt32BE(20) !== MAP_TILE_SIZE) invalidPanelData()
  return { chunks: item.chunks, warnings: item.warnings, image: item.chunks ? item.image : '' }
}

export async function readPanelMapPlayers(source: unknown): Promise<GameMapPlayers> {
  const panel = panelMap(requireSource(source))
  const item = record(await panel.read('players', { time: 0 }))
  if (!item || !Array.isArray(item.players) || !Array.isArray(item.warnings)
    || typeof item.running !== 'boolean') invalidPanelData()
  const warnings = new Set<string>()
  if (!item.running) warnings.add('游戏服务器当前已停止。')
  else if (item.rconEnabled === false && item.edition === 'java') warnings.add('面板的 RCON 尚未就绪，无法获取实时坐标。')
  for (const warning of item.warnings) {
    warnings.add(typeof warning === 'string' && Object.hasOwn(PLAYER_WARNINGS, warning)
      ? PLAYER_WARNINGS[warning]! : '面板返回了玩家位置读取警告，数据可能不完整。')
  }
  const players: GameMapPlayer[] = []
  for (const value of item.players) {
    const player = record(value)
    if (!player || typeof player.name !== 'string' || !player.name.trim()) {
      warnings.add('面板返回了无法识别的玩家记录。')
      continue
    }
    const pos = record(player.position)
    const position = pos && dimensionId(pos.dimension) && mapCoordinate(pos.x) && mapCoordinate(pos.z)
      && boundedNumber(pos.y, -4096, 4095)
      ? { world: worldId(pos.world) ? pos.world : null, dimension: pos.dimension, x: pos.x, y: pos.y, z: pos.z }
      : null
    players.push({ name: player.name.slice(0, 64), position })
  }
  return { players, warnings: [...warnings], sampledAt: Date.now() }
}
