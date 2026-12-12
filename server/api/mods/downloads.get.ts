import { listPublicRequiredMods } from '../../utils/db'
export default defineEventHandler(event => {
  const query = getQuery(event)
  const snapshot = listPublicRequiredMods()
  if (query.revision !== snapshot.revision) throw createError({ statusCode: 409, statusMessage: '清单已更新，请重新启动客户端检查' })
  const names = typeof query.names === 'string' ? query.names.split(',') : []
  if (!names.length || names.length > 1000 || names.some(name => !snapshot.mods.some(mod => mod.name === name)))
    throw createError({ statusCode: 400, statusMessage: '请求的模组不在当前必需清单内' })
  return { revision: snapshot.revision, mods: snapshot.mods.filter(mod => names.includes(mod.name))
    .map(mod => ({ name: mod.name, url: mod.downloads[0], urls: mod.downloads, filename: mod.filename, path: mod.path, fileSize: mod.fileSize })) }
})
