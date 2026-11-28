import { getGameMapIndex, requirePagePermission } from '../../../utils/db'

import { requirePagePermission } from '../../../utils/db'
import { readPanelMapIndex } from '../../../utils/elements-panel-map'

export default defineEventHandler((event) => {
  requirePagePermission(event, 'game-maps', 'view')
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  return readPanelMapIndex(getQuery(event).refresh === '1')
})
