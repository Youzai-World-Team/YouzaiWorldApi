import { MAP_BLOCK_LIMIT, type GameMapWorld } from '#shared/game-map'

export const MAX_MAP_LANDMARKS = 50
const MAX_MAP_RECENT = 8
const MAX_MAP_SAVED_VIEWS = 192

export interface SavedMapView {
  world: string
  x: number
  z: number
  scale: number
}
export interface MapLandmark extends SavedMapView { id: string; name: string }
export interface MapPreferences {
  source: string
  lastWorld: string
  grid: boolean
  views: SavedMapView[]
  landmarks: MapLandmark[]
  recent: SavedMapView[]
}

export function emptyMapPreferences(): MapPreferences {
  return { source: '', lastWorld: '', grid: false, views: [], landmarks: [], recent: [] }
}

function validView(value: unknown): value is SavedMapView {
  if (!value || typeof value !== 'object') return false
  const view = value as SavedMapView
  return typeof view.world === 'string' && /^[a-f0-9]{24}$/.test(view.world)
    && [view.x, view.z].every(number => Number.isFinite(number) && Math.abs(number) <= MAP_BLOCK_LIMIT)
    && Number.isFinite(view.scale) && view.scale > 0 && view.scale <= 16
}

export function readMapPreferences(raw: string | null): MapPreferences {
  const fallback = emptyMapPreferences()
  try {
    const value = JSON.parse(raw || '{}')
    if (!value || typeof value !== 'object') return fallback
    return {
      source: typeof value.source === 'string' ? value.source : '',
      lastWorld: typeof value.lastWorld === 'string' ? value.lastWorld : '',
      grid: value.grid === true,
      views: Array.isArray(value.views) ? value.views.filter(validView).slice(-MAX_MAP_SAVED_VIEWS) : [],
      landmarks: Array.isArray(value.landmarks) ? value.landmarks.filter((item: unknown) => validView(item)
        && typeof (item as MapLandmark).id === 'string' && typeof (item as MapLandmark).name === 'string'
        && (item as MapLandmark).name.trim().length > 0 && (item as MapLandmark).name.length <= 40).slice(0, MAX_MAP_LANDMARKS) : [],
      recent: Array.isArray(value.recent) ? value.recent.filter(validView).slice(0, MAX_MAP_RECENT) : [],
    }
  } catch { return fallback }
}

export function pruneMapPreferences(value: MapPreferences, source: string, worlds: GameMapWorld[]): MapPreferences {
  if (value.source !== source) return { ...emptyMapPreferences(), source, grid: value.grid }
  const ids = new Set(worlds.map(world => world.id))
  const valid = (view: SavedMapView) => ids.has(view.world)
  return { ...value, views: value.views.filter(valid), landmarks: value.landmarks.filter(valid), recent: value.recent.filter(valid) }
}

export function rememberMapView(value: MapPreferences, view: SavedMapView): MapPreferences {
  return { ...value, lastWorld: view.world,
    views: [...value.views.filter(old => old.world !== view.world), view].slice(-MAX_MAP_SAVED_VIEWS) }
}

export function rememberMapDestination(value: MapPreferences, view: SavedMapView): MapPreferences {
  return { ...value, recent: [view, ...value.recent.filter(old => old.world !== view.world
    || Math.hypot(old.x - view.x, old.z - view.z) > 16)].slice(0, MAX_MAP_RECENT) }
}
