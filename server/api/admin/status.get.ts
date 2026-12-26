import { requirePagePermission } from '../../utils/db'
import { getStatusSnapshot } from '../../utils/status'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  requirePagePermission(event, 'status', 'view')
  return getStatusSnapshot()
})
