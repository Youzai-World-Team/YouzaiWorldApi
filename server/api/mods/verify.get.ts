import { listPublicRequiredMods } from '../../utils/db'
import { verifyNewerRequiredMod } from '../../utils/required-mods'
const cache = new Map<string, { until: number; verified: boolean }>()
const pending = new Map<string, Promise<boolean>>()
const MAX_CACHE_ENTRIES = 2000
const MAX_PENDING = 4
export default defineEventHandler(async event => {
  const query = getQuery(event)
  const snapshot = listPublicRequiredMods()
  if (query.revision !== snapshot.revision) throw createError({ statusCode: 409, statusMessage: '清单已变更' })
  const mod = snapshot.mods.find(mod => mod.name === query.name)
  if (!mod || typeof query.version !== 'string' || typeof query.hash !== 'string' || !/^[a-f0-9]{128}$/.test(query.hash) || query.version.length > 256)
    throw createError({ statusCode: 400, statusMessage: '平台校验参数无效' })
  const key = `${snapshot.revision}:${mod.name}:${query.version}:${query.hash}`
  const previous = cache.get(key)
  if (previous && previous.until > Date.now()) return { verified: previous.verified }
  if (!pending.has(key)) {
    if (pending.size >= MAX_PENDING) throw createError({ statusCode: 429, statusMessage: '平台校验繁忙，请稍后重新启动' })
    pending.set(key, verifyNewerRequiredMod(mod, query.version, query.hash))
  }
  try {
    const verified = await pending.get(key)!
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!)
    cache.set(key, { until: Date.now() + 60 * 60 * 1000, verified })
    return { verified }
  } catch { throw createError({ statusCode: 502, statusMessage: '模组平台校验不可用，请重新启动重试' }) }
  finally { pending.delete(key) }
})
