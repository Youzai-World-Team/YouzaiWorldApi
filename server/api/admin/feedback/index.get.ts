import { listFeedback, requirePagePermission } from '../../../utils/db'

export default defineEventHandler((event) => {
  requirePagePermission(event, 'feedback', 'view')
  return listFeedback(getQuery(event))
})
