import { promises as fs } from 'node:fs'
import path from 'node:path'
import { dataDir } from '../../../utils/data-dir'
export default defineEventHandler(async event => {
  const name = getRouterParam(event, 'name') || ''
  if (!/^[a-f0-9]{64}\.(png|webp)$/.test(name)) throw createError({ statusCode: 404, statusMessage: '图标不存在' })
  try {
    const bytes = await fs.readFile(path.join(dataDir, 'required-mod-icons', name))
    setHeader(event, 'Content-Type', name.endsWith('.png') ? 'image/png' : 'image/webp')
    setHeader(event, 'Cache-Control', 'public, max-age=31536000, immutable')
    return bytes
  } catch { throw createError({ statusCode: 404, statusMessage: '图标不存在' }) }
})
