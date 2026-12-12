import { listPublicRequiredMods } from '../../utils/db'
export default defineEventHandler(() => {
  const snapshot = listPublicRequiredMods()
  return { revision: snapshot.revision, minecraft: snapshot.minecraft,
    mods: snapshot.mods.map(mod => ({ name: mod.name, version: mod.version, hash: mod.hash, hashAlgorithm: mod.hashAlgorithm })) }
})
