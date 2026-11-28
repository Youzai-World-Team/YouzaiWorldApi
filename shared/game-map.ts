export const MAP_TILE_SIZE = 128
export const MAP_BLOCK_LIMIT = 30_000_000
export const MAP_MIN_TILE = Math.floor(-MAP_BLOCK_LIMIT / MAP_TILE_SIZE)
export const MAP_MAX_TILE = Math.floor(MAP_BLOCK_LIMIT / MAP_TILE_SIZE)

export interface GameMapWorld {
  id: string
  name: string
  dimension: string
  spawn: { x: number; z: number }
}

export interface GameMapIndex {
  source: string
  worlds: GameMapWorld[]
}

export interface GameMapPlayer {
  name: string
  position: { world: string | null; dimension: string; x: number; y: number; z: number } | null
}

export interface GameMapPlayers {
  players: GameMapPlayer[]
  warnings: string[]
  sampledAt: number
}

export interface GameMapTile {
  image: string
  chunks: number
  warnings: number
}
