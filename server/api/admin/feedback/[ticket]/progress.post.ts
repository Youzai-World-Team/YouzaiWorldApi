import { addFeedbackUpdate, getSmtpTransportSettings, requirePagePermission } from '../../../../utils/db'
import { sendHtmlEmail } from '../../../../utils/smtp'

export default defineEventHandler(async (event) => {
  const admin = requirePagePermission(event, 'feedback', 'edit')
  const ticket = getRouterParam(event, 'ticket') || ''
  const body = await readBody(event)
  const delivery = await addFeedbackUpdate(ticket, admin.username, body?.message, async (address, message) => {
    const subject = `悠哉世界 · 工单 ${ticket} 处理进展`
    const safe = message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    await sendHtmlEmail(getSmtpTransportSettings(), address, subject,
      `<h2>${subject}</h2><p>${safe.replace(/\r?\n/g, '<br>')}</p>`, subject + '\n\n' + message)
  })
  return { delivery }
})
