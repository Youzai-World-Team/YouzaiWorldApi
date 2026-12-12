import { requirePagePermission, publishRequiredModsDraft } from '../../../utils/db'
export default defineEventHandler(async event => {
  requirePagePermission(event, 'updates', 'edit')
  const body = await readBody(event)
  return publishRequiredModsDraft(body?.token, body?.excludedKeys)
})
