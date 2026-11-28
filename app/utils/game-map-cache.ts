import type { MapRectangle } from '#shared/game-map-view'

const MAX_CACHED_TILES = 256

interface CachedMapTile {
  image: HTMLImageElement | null
  warnings: number
}

/** 缓存已读的瓦片，包括没有地形的瓦片。 */
export class GameMapTileCache {
  private tiles = new Map<string, CachedMapTile>()

  get(world: string, x: number, z: number): CachedMapTile | undefined {
    const key = `${world}:${x}:${z}`
    const tile = this.tiles.get(key)
    if (tile) {
      this.tiles.delete(key)
      this.tiles.set(key, tile)
    }
    return tile
  }

  put(world: string, x: number, z: number, tile: CachedMapTile) {
    this.tiles.set(`${world}:${x}:${z}`, tile)
    while (this.tiles.size > MAX_CACHED_TILES) this.tiles.delete(this.tiles.keys().next().value!)
  }

  missing(world: string, view: MapRectangle) {
    const positions: { x: number; z: number }[] = []
    for (let z = view.minZ; z <= view.maxZ; z++) {
      for (let x = view.minX; x <= view.maxX; x++) {
        if (!this.get(world, x, z)) positions.push({ x, z })
      }
    }
    return positions
  }

  clear() {
    this.tiles.clear()
  }
}
