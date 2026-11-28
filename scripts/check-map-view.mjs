// 验证面板地图网关、视口与旧数据清理，无需启动服务。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { computed, effectScope, nextTick, ref, watch } from 'vue'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const withoutImports = code => code.replace(/import[\s\S]*?from ['"][^'"]+['"]\s*/g, '')
const mcsm = read('server/utils/mcsm.ts')
const load = (files, exports, dependencies, bindings = {}) => {
  const code = [...files.map(file => withoutImports(read(file))), dependencies].join('\n').replace(/\bexport /g, '')
  return new Function(...Object.keys(bindings), stripTypeScriptTypes(code) + '\nreturn {' + exports.join(',') + '}')(...Object.values(bindings))
}
const settings = { baseUrl: 'https://panel.example/console', apiKey: 'fixture-key' }
let target = { instanceUuid: 'a'.repeat(32), daemonId: 'b'.repeat(32) }
const id = '3'.repeat(24), dimension = 'minecraft:overworld'
const world = { id, name: 'World', dimension, spawn: { x: -816, z: 256 } }
const image = 'iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHL'
let payload = [world]
let calls = []
let changeTarget = false
const api = load([
  'shared/game-map.ts', 'shared/mcsm-instance.ts', 'shared/game-map-view.ts',
  'app/utils/game-map-cache.ts', 'app/utils/game-map-preferences.ts', 'shared/admin-api-permissions.ts',
  'server/utils/elements-panel-map.ts',
], [
  'readPanelMapIndex', 'readPanelMapTile', 'readPanelMapPlayers', 'mapPinchView',
  'parseMapLocation', 'mapTileViewport', 'GameMapTileCache', 'emptyMapPreferences',
  'rememberMapView', 'rememberMapDestination', 'pruneMapPreferences', 'readMapPreferences', 'pageKeyForApi',
], [
  'const REQUEST_TIMEOUT_MS = 15_000',
  mcsm.slice(mcsm.indexOf('function requireConfig()'), mcsm.indexOf('function toNumber(')),
  mcsm.slice(mcsm.indexOf('export function requireManagedInstanceTarget('), mcsm.indexOf('export async function assertManagedInstanceAllowed(')),
].join('\n'), {
  createHash,
  createError: options => Object.assign(new Error(options.statusMessage), options),
  getMcsmConfig: () => ({ ...settings }),
  getMcsmManagedInstance: () => target,
  fetch: async (url, options) => {
    calls.push({ url, method: options.method })
    if (changeTarget) target = { ...target, instanceUuid: 'c'.repeat(32) }
    return Response.json({ status: 200, data: payload })
  },
})

const index = await api.readPanelMapIndex(false)
assert.deepEqual(index.worlds, [world])
assert.match(index.source, /^[a-f0-9]{64}$/)
assert.equal(calls[0].url.pathname, '/console/api/mc-tools/map/worlds')
assert.equal(calls[0].url.searchParams.get('refresh'), '0')
assert.equal(calls[0].url.searchParams.get('apikey'), settings.apiKey)
assert.equal(calls[0].url.searchParams.get('uuid'), target.instanceUuid)
assert.equal(calls[0].url.searchParams.get('daemonId'), target.daemonId)
assert.ok(!JSON.stringify(index).includes(settings.apiKey))
const query = { source: index.source, world: id, x: '-7', z: '2' }
payload = { image, chunks: 64, warnings: 0 }
assert.deepEqual(await api.readPanelMapTile(query), payload)
assert.equal(calls.at(-1).url.pathname, '/console/api/mc-tools/map/tile')
assert.equal(calls.at(-1).url.searchParams.get('x'), '-7')
payload = { image, chunks: 0, warnings: 1 }
assert.deepEqual(await api.readPanelMapTile(query), { image: '', chunks: 0, warnings: 1 })
const count = calls.length
await assert.rejects(api.readPanelMapTile({ ...query, world: '../other' }), { statusCode: 400 })
await assert.rejects(api.readPanelMapTile({ ...query, x: '9999999' }), { statusCode: 400 })
await assert.rejects(api.readPanelMapTile({ ...query, source: '0'.repeat(64) }), { statusCode: 409 })
assert.equal(calls.length, count)
payload = { image: '<svg>', chunks: 64, warnings: 0 }
await assert.rejects(api.readPanelMapTile(query), { statusCode: 502 })

const position = { world: id, dimension, x: -815.75, y: 64, z: 256 }
payload = { edition: 'java', running: true, rconEnabled: true, warnings: ['MC_MAP_RCON_RESPONSE'],
  players: [{ name: 'Alex', position }, { name: 'Steve' }, { name: 'Sam', position: { ...position, world: undefined, dimension: 'minecraft:the_nether' } }] }
const roster = await api.readPanelMapPlayers(index.source)
assert.deepEqual(roster.players, [{ name: 'Alex', position }, { name: 'Steve', position: null },
  { name: 'Sam', position: { ...position, world: null, dimension: 'minecraft:the_nether' } }])
assert.match(roster.warnings[0], /RCON/)
assert.ok(roster.sampledAt <= Date.now())
assert.equal(calls.at(-1).url.pathname, '/console/api/mc-tools/map/players')
assert.equal(calls.at(-1).url.searchParams.get('time'), '0')
assert.ok(calls.every(call => call.method === 'GET'))

changeTarget = true
await assert.rejects(api.readPanelMapPlayers(index.source), { statusCode: 409 })
for (const suffix of ['', '/tiles', '/players']) assert.equal(api.pageKeyForApi('/api/admin/game-maps' + suffix), 'game-maps')

const view = api.mapTileViewport(-128, -1, 2, 2, 1)
assert.deepEqual(view, { minX: -2, maxX: -1, minZ: -1, maxZ: 0 })
const cache = new api.GameMapTileCache()
cache.put(id, -1, -1, { image: null, warnings: 0 })
assert.equal(cache.missing(id, view).length, 3)
assert.equal(cache.missing('other', view).length, 4)
assert.deepEqual(api.parseMapLocation('X：-12 Y：64 Z：48'), { x: -12, y: 64, z: 48 })
assert.equal(api.parseMapLocation('30000001 0'), null)
assert.deepEqual(api.mapPinchView({ x: 0, z: 0, scale: 2, distance: 50, midpoint: { x: 50, z: 50 } },
  { x: 50, z: 50 }, 100, 100, 100, 1), { x: 0, z: 0, scale: 4 })
const saved = { world: id, x: -80, z: 16, scale: 2 }
const prefs = api.rememberMapView({ ...api.emptyMapPreferences(), source: index.source }, saved)
assert.deepEqual(api.readMapPreferences(JSON.stringify(prefs)).views, [saved])
assert.deepEqual(api.pruneMapPreferences(prefs, index.source, [world]).views, [saved])
assert.deepEqual(api.pruneMapPreferences(prefs, 'changed', [world]).views, [])

const mounted = [], unmounted = [], timers = new Map(), intervals = new Map(), frames = []
const use = effectScope()
const nether = { ...world, id: '4'.repeat(24), dimension: 'minecraft:the_nether' }
const traveler = { name: 'Sam', position: { ...position, world: null, dimension: nether.dimension } }
let currentIndex = { ...index, worlds: [world, nether] }, currentPlayers = [traveler]
let copied = '', tileRequests = 0, nextTimer = 0
const local = new Map()
const register = (queue, fn, delay) => { queue.set(++nextTimer, { fn, delay }); return nextTimer }
const { useGameMap } = load(['app/composables/useGameMap.ts'], ['useGameMap'], '', {
  ...api, MAP_BLOCK_LIMIT: 30_000_000, MAP_TILE_SIZE: 128, MAX_MAP_LANDMARKS: 50,
  ref, computed, watch, nextTick,
  onMounted: fn => mounted.push(fn), onBeforeUnmount: fn => unmounted.push(fn),
  useAdminAccess: () => ({ user: ref({ id: 1 }), levelForKey: () => 'view', featureLevelForKey: () => 'view' }),
  useToast: () => ({ showToast() {} }),
  localStorage: { getItem: key => local.get(key), setItem: (key, value) => local.set(key, value) },
  navigator: { clipboard: { writeText: async value => { copied = value } } },
  document: { hidden: false, addEventListener() {}, removeEventListener() {} },
  window: { devicePixelRatio: 1 },
  ResizeObserver: class { observe() {} disconnect() {} },
  Image: class { async decode() {} },
  getComputedStyle: () => ({ getPropertyValue: () => '#4469bd' }),
  requestAnimationFrame: fn => frames.push(fn),
  cancelAnimationFrame() {},
  setTimeout: (fn, delay) => register(timers, fn, delay), clearTimeout: id => timers.delete(id),
  setInterval: (fn, delay) => register(intervals, fn, delay), clearInterval: id => intervals.delete(id),
  $fetch: async (path, { query }) => {
    if (path === '/api/admin/game-maps') return currentIndex
    if (path.endsWith('/players')) return { players: currentPlayers, warnings: [], sampledAt: Date.now() }
    if (!path.endsWith('/tiles')) throw new Error('意外的地图请求：' + path)
    tileRequests++
    return query.x === -7 && query.z === 2 ? { image, chunks: 64, warnings: 0 } : { image: '', chunks: 0, warnings: 0 }
  },
})
const browser = use.run(useGameMap)
const ctx = { setTransform() {}, clearRect() {}, drawImage() {}, beginPath() {}, moveTo() {}, lineTo() {},
  stroke() {}, arc() {}, fill() {}, strokeText() {}, fillText() {} }
browser.surface.value = { getContext: () => ctx }
browser.container.value = { getBoundingClientRect: () => ({ width: 280, height: 180 }), scrollIntoView() {} }
const drain = async () => {
  for (let i = 0; i < 20; i++) await nextTick()
  for (const frame of frames.splice(0)) frame()
}
for (const fn of mounted) fn()
await drain()
for (const [id, task] of timers) if (task.delay === 180) { timers.delete(id); task.fn() }
await drain()
assert.equal(browser.worldId.value, id)
assert.equal(browser.coordinateText.value, 'X -816 · Z 256')
assert.equal(browser.loaded.value, 1)
const priorTileRequests = tileRequests
await browser.loadPlayers()
assert.equal(tileRequests, priorTileRequests)
browser.jumpPlayer(traveler)
assert.equal(browser.worldId.value, nether.id)
await browser.copyCoordinates()
assert.equal(copied, 'X: -816 Y: 64 Z: 256')
currentPlayers = []
await browser.loadPlayers()
assert.equal(browser.selectedPlayer.value, undefined)
assert.equal(browser.pointed.value, null)
currentIndex = { ...currentIndex, source: 'new-source', worlds: [world] }
await browser.refreshWorlds()
assert.equal(browser.worldId.value, id)
for (const fn of unmounted) fn()
use.stop()
assert.equal(intervals.size, 0)

const db = new DatabaseSync(':memory:')
const cleanup = read('server/utils/db.ts').match(/db\.exec\(`([^\x60]*DROP TABLE IF EXISTS game_map_v2_worlds;[^\x60]*)`\)/)?.[1]
assert.ok(cleanup)
db.exec("CREATE TABLE settings (key TEXT, value TEXT); INSERT INTO settings VALUES ('game_map.last_reset', 'old'), ('unrelated', 'keep');")
const tables = [...cleanup.matchAll(/DROP TABLE IF EXISTS (\w+)/g)].map(match => match[1])
for (const table of tables) db.exec(`CREATE TABLE ${table} (data TEXT)`)
db.exec(cleanup)
db.exec(cleanup)
assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name), ['settings'])
assert.deepEqual(db.prepare('SELECT key FROM settings').all().map(row => row.key), ['unrelated'])
db.close()

console.log('面板地图网关、视口缓存、位置记忆、权限与旧地图清理通过')
