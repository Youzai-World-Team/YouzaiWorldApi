import { getFeedback, requirePagePermission } from '../../../../utils/db'

export default defineEventHandler((event) => {
  requirePagePermission(event, 'feedback', 'view')
  return getFeedback(getRouterParam(event, 'ticket') || '')
})
