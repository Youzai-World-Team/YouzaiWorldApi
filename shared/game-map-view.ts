import { MAP_BLOCK_LIMIT, MAP_MAX_TILE, MAP_MIN_TILE, MAP_TILE_SIZE } from './game-map'

export interface MapPoint { x: number; z: number }
export interface MapRectangle { minX: number; minZ: number; maxX: number; maxZ: number }

export function mapTileViewport(x: number, z: number, width: number, height: number, scale: number): MapRectangle {
  const tile = (block: number) => Math.max(MAP_MIN_TILE, Math.min(MAP_MAX_TILE, Math.floor(block / MAP_TILE_SIZE)))
  const halfWidth = width / (2 * scale), halfHeight = height / (2 * scale)
  return { minX: tile(x - halfWidth), maxX: tile(x + halfWidth), minZ: tile(z - halfHeight), maxZ: tile(z + halfHeight) }
}

/** 双指的中点与距离同时变化时，保持手势开始时指下的世界坐标。 */
export function mapPinchView(start: { x: number; z: number; scale: number; distance: number; midpoint: MapPoint },
  midpoint: MapPoint, distance: number, width: number, height: number, minimum: number): { x: number; z: number; scale: number } {
  const scale = Math.max(minimum, Math.min(16, start.scale * distance / Math.max(1, start.distance)))
  const anchorX = start.x + (start.midpoint.x - width / 2) / start.scale
  const anchorZ = start.z + (start.midpoint.z - height / 2) / start.scale
  return { scale, x: anchorX - (midpoint.x - width / 2) / scale, z: anchorZ - (midpoint.z - height / 2) / scale }
}

/** 支持两个坐标、三个坐标，以及游戏内复制的 X / Y / Z 文本。 */
export function parseMapLocation(value: string): (MapPoint & { y?: number }) | null {
  const input = value.trim().replace(/[，：]/g, char => char === '，' ? ',' : ':')
  const labelled = /x\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*[,;\s]*(?:y\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*[,;\s]*)?z\s*[:=]?\s*(-?\d+(?:\.\d+)?)/i.exec(input)
  let x: number, z: number, y: number | undefined
  if (labelled) { x = Number(labelled[1]); z = Number(labelled[3]); if (labelled[2]) y = Number(labelled[2]) }
  else {
    if (!/^-?\d+(?:\.\d+)?(?:\s*[,;\s]\s*-?\d+(?:\.\d+)?){1,2}$/.test(input)) return null
    const parts = input.split(/[,;\s]+/).map(Number)
    x = parts[0]!; z = parts.at(-1)!; if (parts.length === 3) y = parts[1]
  }
  if (![x, z].every(number => Number.isFinite(number) && Math.abs(number) <= MAP_BLOCK_LIMIT)
    || (y !== undefined && (!Number.isFinite(y) || y < -4096 || y > 4095))) return null
  return { x, z, ...(y === undefined ? {} : { y }) }
}
