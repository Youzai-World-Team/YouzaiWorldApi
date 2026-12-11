/** 游戏聊天归档使用独立数据模型，后台按消息可见性过滤。 */
export const GAME_CHAT_KINDS = ['chat', 'private', 'game', 'mod', 'advancement', 'join', 'death', 'leave'] as const
export type GameChatKind = typeof GAME_CHAT_KINDS[number]
export type GameChatGroup = 'all' | 'chat' | 'private' | 'event' | 'mod'
export const GAME_CHAT_BATCH_LIMIT = 50
export const GAME_CHAT_CONTENT_LIMIT = 65_536

export interface GameChatRecipient { uuid: string; name: string }
export interface GameChatRecord {
  id: string
  serverId: string
  kind: GameChatKind
  origin: 'server' | 'client'
  visibility: 'public' | 'private'
  senderUuid: string
  senderName: string
  recipients: GameChatRecipient[]
  content: string
  occurredAt: number
  world: string
}

export interface GameChatPage {
  records: GameChatRecord[]
  total: number
  page: number
  pageSize: number
  canViewPrivate: boolean
}

export const GAME_CHAT_LABELS: Record<GameChatKind, string> = {
  chat: '玩家聊天', private: '私信', game: '游戏消息', mod: '模组通知',
  advancement: '成就', join: '加入', death: '死亡', leave: '退出',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RECORD_ID = /^[0-9a-f-]{32,64}$/i
const OBJECT = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('聊天记录格式无效')
  return value as Record<string, unknown>
}

function string(value: unknown, label: string, maximum: number, optional = false): string {
  if (typeof value !== 'string' || value.length > maximum || (!optional && !value.trim()))
    throw new Error(`${label}格式无效`)
  return value
}

/** 保留可打印纯文本和换行，去除终端转义、NUL 等控制字符。 */
function content(value: unknown): string {
  const raw = string(value, '消息内容', GAME_CHAT_CONTENT_LIMIT)
  const text = Array.from(raw).filter((c) => c === '\n' || c === '\r'
    || ((c.codePointAt(0) ?? 0) >= 32 && c.codePointAt(0) !== 127)).join('').replace(/\r\n?/g, '\n')
  if (!text.trim()) throw new Error('消息内容不能为空')
  return text
}

function uuid(value: unknown, optional = false): string {
  const text = string(value, '玩家 UUID', 36, optional)
  if (text && !UUID.test(text)) throw new Error('玩家 UUID 格式无效')
  return text.toLowerCase()
}

/** 完整批次先校验，落库阶段再以事务写入，避免部分失败。 */
export function normalizeGameChatBatch(value: unknown): GameChatRecord[] {
  const batch = OBJECT(value).records
  if (!Array.isArray(batch) || batch.length === 0 || batch.length > GAME_CHAT_BATCH_LIMIT)
    throw new Error(`每批聊天记录须为 1-${GAME_CHAT_BATCH_LIMIT} 条`)
  return batch.map((item): GameChatRecord => {
    const record = OBJECT(item)
    const id = string(record.id, '消息 ID', 64)
    if (!RECORD_ID.test(id)) throw new Error('消息 ID 格式无效')
    if (!GAME_CHAT_KINDS.includes(record.kind as GameChatKind)) throw new Error('消息类型无效')
    if (record.origin !== 'server' && record.origin !== 'client') throw new Error('消息来源无效')
    if (record.visibility !== 'public' && record.visibility !== 'private') throw new Error('消息可见性无效')
    if (!Number.isSafeInteger(record.occurredAt) || Number(record.occurredAt) <= 0) throw new Error('消息时间无效')
    if (!Array.isArray(record.recipients) || record.recipients.length > 1000) throw new Error('消息接收人无效')
    const recipients = record.recipients.map((value) => {
      const recipient = OBJECT(value)
      return { uuid: uuid(recipient.uuid), name: string(recipient.name, '接收人名称', 64) }
    })
    return {
      id, serverId: string(record.serverId, '服务器标识', 128), kind: record.kind as GameChatKind,
      origin: record.origin,
      // 私信和客户端本机通知始终需要受限记录权限，上传方无法降为公开记录。
      visibility: record.kind === 'private' || record.origin === 'client' ? 'private' : record.visibility,
      senderUuid: uuid(record.senderUuid, true), senderName: string(record.senderName, '发送者名称', 64),
      recipients, content: content(record.content), occurredAt: Number(record.occurredAt),
      world: string(record.world, '维度标识', 128, true),
    }
  })
}
