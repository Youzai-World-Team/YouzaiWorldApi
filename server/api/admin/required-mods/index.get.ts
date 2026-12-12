import { getRequiredModsSnapshot, getRequiredModsDraft, requirePagePermission } from '../../../utils/db'
export default defineEventHandler(event => {
  requirePagePermission(event, 'updates', 'view')
  return { published: getRequiredModsSnapshot(), draft: getRequiredModsDraft() }
})
