import { requirePagePermission } from '../../../utils/db'
import { readPanelMapTile } from '../../../utils/elements-panel-map'

export default defineEventHandler((event) => {
  requirePagePermission(event, 'game-maps', 'view')
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  return readPanelMapTile(getQuery(event))
})
