import { requirePagePermission } from '../../../utils/db'
import { readPanelMapPlayers } from '../../../utils/elements-panel-map'

export default defineEventHandler((event) => {
  requirePagePermission(event, 'game-maps', 'view')
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  return readPanelMapPlayers(getQuery(event).source)
})
