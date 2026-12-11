import { adminFeatureAllows, listGameChatRecords, requireFeaturePermission } from '../../utils/db'
import type { GameChatGroup } from '#shared/game-chat'

export default defineEventHandler((event) => {
  const user = requireFeaturePermission(event, 'chat-game-records', 'view')
  const query = getQuery(event)
  const text = (key: string) => typeof query[key] === 'string' ? String(query[key]).slice(0, 200) : ''
  const number = (key: string) => {
    const value = Number(query[key] || 0)
    if (!Number.isSafeInteger(value) || value < 0) throw createError({ statusCode: 400, statusMessage: '查询参数无效' })
    return value
  }
  const group = text('group') || 'all'
  if (!['all', 'chat', 'private', 'event', 'mod'].includes(group)) throw createError({ statusCode: 400, statusMessage: '消息分组无效' })
  return listGameChatRecords({ group: group as GameChatGroup, player: text('player'), search: text('search'),
    serverId: text('serverId'), from: number('from'), to: number('to'), page: number('page'), pageSize: number('pageSize') },
  adminFeatureAllows(user, 'chat-game-private', 'view'))
})
