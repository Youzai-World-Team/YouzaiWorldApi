import { feedbackFile, requirePagePermission } from '../../../../utils/db'

export default defineEventHandler((event) => {
  requirePagePermission(event, 'feedback', 'view')
  const file = feedbackFile(getRouterParam(event, 'ticket') || '', Number(getQuery(event).id))
  setResponseHeaders(event, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name).replaceAll("'", '%27'),
  })
  return file.data
})
