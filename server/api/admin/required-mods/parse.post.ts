import { requirePagePermission, getRequiredModsSnapshot, saveRequiredModsDraft } from '../../../utils/db'
import { parseRequiredIndex, REQUIRED_INDEX_MAX_BYTES } from '../../../utils/required-mods'
export default defineEventHandler(async event => {
  requirePagePermission(event, 'updates', 'edit')
  const contentLength = getHeader(event, 'content-length')
  if (!contentLength) throw createError({ statusCode: 411, statusMessage: '上传必须包含文件长度' })
  if (!/^\d+$/.test(contentLength) || Number(contentLength) > REQUIRED_INDEX_MAX_BYTES + 64 * 1024)
    throw createError({ statusCode: 413, statusMessage: '上传文件超过 2 MiB 限制' })
  const baseline = getRequiredModsSnapshot().revision
  const parts = await readMultipartFormData(event)
  const file = parts?.find(part => part.name === 'file')
  if (!file || !file.filename?.toLowerCase().endsWith('.json') || file.data.length > REQUIRED_INDEX_MAX_BYTES)
    throw createError({ statusCode: 400, statusMessage: '请上传不超过 2 MiB 的 modrinth.index.json' })
  let index: unknown
  try { index = JSON.parse(file.data.toString('utf8')) } catch { throw createError({ statusCode: 400, statusMessage: 'index JSON 格式无效' }) }
  const parsed = await parseRequiredIndex(index)
  return saveRequiredModsDraft(parsed.minecraft, parsed.entries, baseline)
})
