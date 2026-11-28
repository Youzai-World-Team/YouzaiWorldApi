import { MAP_BLOCK_LIMIT, MAP_TILE_SIZE, type GameMapIndex, type GameMapPlayer, type GameMapPlayers, type GameMapTile } from '#shared/game-map'
import { mapPinchView, mapTileViewport, parseMapLocation, type MapPoint } from '#shared/game-map-view'
import { GameMapTileCache } from '../utils/game-map-cache'
import { MAX_MAP_LANDMARKS, emptyMapPreferences, pruneMapPreferences, readMapPreferences,
  rememberMapDestination, rememberMapView, type MapLandmark, type SavedMapView } from '../utils/game-map-preferences'

const FETCH_DELAY_MS = 180
const WORLD_POLL_MS = 45_000
const PLAYER_POLL_MS = 5_000
const TILE_CONCURRENCY = 4
const DIMENSION_LABELS: Record<string, string> = {
  'minecraft:overworld': '主世界', 'minecraft:the_nether': '下界', 'minecraft:the_end': '末地',
  'youzaiworldcore:login_hall': '登录大厅',
}
type PositionedPlayer = GameMapPlayer & { position: NonNullable<GameMapPlayer['position']> }

export function useGameMap() {
  const access = useAdminAccess(), { showToast } = useToast()
  const index = ref<GameMapIndex | null>(null)
  const worlds = computed(() => index.value?.worlds || [])
  const worldId = ref('')
  const world = computed(() => worlds.value.find(value => value.id === worldId.value))
  const centerX = ref(0), centerZ = ref(0), scale = ref(2), location = ref('')
  const card = ref<HTMLElement | null>(null), surface = ref<HTMLCanvasElement | null>(null), container = ref<HTMLElement | null>(null)
  const width = ref(900), canvasHeight = ref(560)
  const busy = ref(false), refreshing = ref(false), error = ref(''), statusError = ref(''), loaded = ref(0)
  const tileWarnings = ref(false), grid = ref(false), fullScreen = ref(false)
  const roster = ref<GameMapPlayers | null>(null), playersBusy = ref(false), playersError = ref('')
  const players = computed(() => roster.value?.players || [])
  const showPlayers = ref(true), selectedPlayerName = ref('')
  const hover = ref<MapPoint | null>(null), pointed = ref<MapPoint | null>(null)
  const preferences = ref(emptyMapPreferences()), landmarkOpen = ref(false), landmarkName = ref('')
  const namespace = computed(() => `${index.value?.source}:${worldId.value}`)
  const canViewSettings = computed(() => access.levelForKey('settings') !== 'hidden' && access.featureLevelForKey('settings-mcsm') !== 'hidden')
  const landmarks = computed(() => preferences.value.landmarks.filter(value => value.world === worldId.value))
  const recent = computed(() => preferences.value.recent)
  const coordinate = computed(() => pointed.value || { x: centerX.value, z: centerZ.value })
  const coordinateText = computed(() => `X ${Math.floor(coordinate.value.x)} · Z ${Math.floor(coordinate.value.z)}`)
  const viewport = computed(() => mapTileViewport(centerX.value, centerZ.value, width.value, canvasHeight.value, scale.value))
  const cache = new GameMapTileCache()

  const pointers = new Map<number, MapPoint>()
  let mounted = false, generation = 0, frame = 0
  let controller: AbortController | undefined, indexController: AbortController | undefined
  let playersController: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined, saveTimer: ReturnType<typeof setTimeout> | undefined
  let worldPoll: ReturnType<typeof setInterval> | undefined, playerPoll: ReturnType<typeof setInterval> | undefined
  let observer: ResizeObserver | undefined
  let drag: { id: number; start: MapPoint; previous: MapPoint; moved: boolean } | null = null
  let pinch: { x: number; z: number; scale: number; distance: number; midpoint: MapPoint } | null = null

  const labelDimension = (id: string) => DIMENSION_LABELS[id] || id
  const minimumScale = () => Math.max(width.value, canvasHeight.value) / (8 * MAP_TILE_SIZE)
  const storageKey = () => `yzwc-map-preferences:${access.user.value?.id || 0}`
  function playerWorld(player: GameMapPlayer) {
    const position = player.position
    if (!position) return undefined
    if (position.world) return worlds.value.find(value => value.id === position.world)
    const matches = worlds.value.filter(value => value.dimension === position.dimension)
    return matches.length === 1 ? matches[0] : undefined
  }
  const visiblePlayers = computed(() => players.value.filter((player): player is PositionedPlayer =>
    player.position !== null && playerWorld(player)?.id === worldId.value))
  const selectedPlayer = computed(() => visiblePlayers.value.find(player => player.name === selectedPlayerName.value))

  function currentView(): SavedMapView | null {
    return world.value ? { world: worldId.value, x: centerX.value, z: centerZ.value, scale: scale.value } : null
  }
  function saveCurrentView() {
    const view = currentView()
    if (!mounted || !view) return
    preferences.value = { ...rememberMapView(preferences.value, view), grid: grid.value }
    try { localStorage.setItem(storageKey(), JSON.stringify(preferences.value)) } catch { /* 浏览器禁用存储时仍可正常浏览。 */ }
  }
  function queueSave() { if (!mounted) return; clearTimeout(saveTimer); saveTimer = setTimeout(saveCurrentView, 400) }
  function rememberDestination() { const view = currentView(); if (view) preferences.value = rememberMapDestination(preferences.value, view); saveCurrentView() }
  function cancel() { generation++; controller?.abort(); controller = undefined; busy.value = false; clearTimeout(timer) }
  function paintSoon() { if (mounted && !frame) frame = requestAnimationFrame(() => { frame = 0; paint() }) }
  function clampCenter() {
    centerX.value = Math.max(-MAP_BLOCK_LIMIT, Math.min(MAP_BLOCK_LIMIT, centerX.value))
    centerZ.value = Math.max(-MAP_BLOCK_LIMIT, Math.min(MAP_BLOCK_LIMIT, centerZ.value))
    scale.value = Math.max(minimumScale(), Math.min(16, scale.value))
  }
  function schedule() {
    if (!mounted) return
    clampCenter(); cancel(); paintSoon(); queueSave()
    if (world.value && !pointers.size) {
      busy.value = true
      timer = setTimeout(() => { void fetchTiles() }, FETCH_DELAY_MS)
    }
  }
  function measure() {
    const rect = container.value?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    width.value = rect.width; canvasHeight.value = rect.height; clampCenter(); paintSoon()
  }
  function paint() {
    const canvas = surface.value, ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    const pixelWidth = Math.round(width.value * ratio), pixelHeight = Math.round(canvasHeight.value * ratio)
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) { canvas.width = pixelWidth; canvas.height = pixelHeight }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width.value, canvasHeight.value); ctx.imageSmoothingEnabled = false
    const view = viewport.value, size = MAP_TILE_SIZE * scale.value, scope = namespace.value
    let visible = 0, warnings = false
    for (let z = view.minZ; z <= view.maxZ; z++) {
      for (let x = view.minX; x <= view.maxX; x++) {
        const tile = cache.get(scope, x, z)
        if (tile?.warnings) warnings = true
        if (!tile?.image) continue
        ctx.drawImage(tile.image, width.value / 2 + x * size - centerX.value * scale.value,
          canvasHeight.value / 2 + z * size - centerZ.value * scale.value, size, size)
        visible++
      }
    }
    loaded.value = visible; tileWarnings.value = warnings
    if (grid.value) {
      const step = 16 * scale.value
      ctx.strokeStyle = 'rgba(127,127,127,.4)'; ctx.lineWidth = 1; ctx.beginPath()
      const x0 = ((width.value / 2 - centerX.value * scale.value) % step + step) % step
      const z0 = ((canvasHeight.value / 2 - centerZ.value * scale.value) % step + step) % step
      for (let x = x0; x <= width.value; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, canvasHeight.value) }
      for (let z = z0; z <= canvasHeight.value; z += step) { ctx.moveTo(0, z); ctx.lineTo(width.value, z) }
      ctx.stroke()
    }
    const color = getComputedStyle(canvas).getPropertyValue('--md-sys-color-primary').trim() || '#4469bd'
    for (const landmark of landmarks.value) {
      const x = width.value / 2 + (landmark.x - centerX.value) * scale.value, z = canvasHeight.value / 2 + (landmark.z - centerZ.value) * scale.value
      if (x < -80 || x > width.value + 80 || z < -30 || z > canvasHeight.value + 30) continue
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, z, 5, 0, Math.PI * 2); ctx.fill()
      ctx.font = '12px sans-serif'; ctx.lineWidth = 3; ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue('--md-sys-color-surface').trim() || '#fff'
      ctx.strokeText(landmark.name, x + 9, z + 4); ctx.fillText(landmark.name, x + 9, z + 4)
    }
    if (showPlayers.value) {
      const markerColor = getComputedStyle(canvas).getPropertyValue('--md-sys-color-tertiary').trim() || '#006a64'
      const outline = getComputedStyle(canvas).getPropertyValue('--md-sys-color-surface').trim() || '#fff'
      for (const player of visiblePlayers.value) {
        const x = width.value / 2 + (player.position.x - centerX.value) * scale.value, z = canvasHeight.value / 2 + (player.position.z - centerZ.value) * scale.value
        if (x < -80 || x > width.value + 80 || z < -30 || z > canvasHeight.value + 30) continue
        const chosen = player.name === selectedPlayerName.value
        ctx.fillStyle = chosen ? color : markerColor; ctx.strokeStyle = outline; ctx.lineWidth = 2
        ctx.beginPath(); ctx.arc(x, z, chosen ? 7 : 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
        if (chosen || visiblePlayers.value.length <= 200) {
          ctx.font = '12px sans-serif'; ctx.lineWidth = 3
          ctx.strokeText(player.name, x + 11, z + 4); ctx.fillText(player.name, x + 11, z + 4)
        }
      }
    }
    if (pointed.value) {
      const x = width.value / 2 + (pointed.value.x - centerX.value) * scale.value, z = canvasHeight.value / 2 + (pointed.value.z - centerZ.value) * scale.value
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x - 10, z); ctx.lineTo(x + 10, z); ctx.moveTo(x, z - 10); ctx.lineTo(x, z + 10); ctx.stroke()
    }
  }

  /** 在线位置单独更新，切换存档时可以沿用同一实例的在线名单。 */
  async function loadPlayers() {
    const source = index.value?.source
    if (!source || !mounted || playersBusy.value || document.hidden) return
    const abort = new AbortController()
    playersController = abort
    playersBusy.value = true
    try {
      const result = await $fetch<GameMapPlayers>('/api/admin/game-maps/players', { query: { source }, signal: abort.signal })
      if (abort.signal.aborted || index.value?.source !== source) return
      roster.value = result
      playersError.value = ''
    } catch (failure: any) {
      if (abort.signal.aborted) return
      roster.value = null
      playersError.value = failure?.data?.statusMessage || '读取在线玩家位置失败'
    } finally {
      if (playersController === abort) playersBusy.value = false
    }
    if (selectedPlayerName.value) {
      const player = selectedPlayer.value
      pointed.value = player ? { x: player.position.x, z: player.position.z } : null
      if (!player) selectedPlayerName.value = ''
    }
    paintSoon()
  }

  async function fetchTiles() {
    const source = index.value?.source, world = worldId.value
    if (!source || !world || !mounted) return
    const scope = namespace.value
    const remaining = cache.missing(scope, viewport.value)
    remaining.sort((a, b) => Math.hypot((a.x + .5) * MAP_TILE_SIZE - centerX.value, (a.z + .5) * MAP_TILE_SIZE - centerZ.value)
      - Math.hypot((b.x + .5) * MAP_TILE_SIZE - centerX.value, (b.z + .5) * MAP_TILE_SIZE - centerZ.value))
    if (!remaining.length) { busy.value = false; error.value = ''; paintSoon(); return }
    const token = ++generation, abort = new AbortController()
    controller = abort
    busy.value = true; error.value = ''
    let cursor = 0
    const consume = async () => {
      while (token === generation && cursor < remaining.length) {
        const { x, z } = remaining[cursor++]!
        try {
          const tile = await $fetch<GameMapTile>('/api/admin/game-maps/tiles', {
            query: { source, world, x, z }, signal: abort.signal,
          })
          if (token !== generation) return
          const image = tile.image ? new Image() : null
          if (image) {
            image.src = 'data:image/png;base64,' + tile.image
            await image.decode()
          }
          if (token !== generation) return
          cache.put(scope, x, z, { image, warnings: tile.warnings })
          paintSoon()
        } catch (failure: any) {
          if (token !== generation) return
          error.value = failure?.data?.statusMessage || '部分地形读取失败'
          if (failure?.statusCode === 409) {
            void refreshWorlds()
            return
          }
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(TILE_CONCURRENCY, remaining.length) }, consume))
    } finally {
      if (token === generation) { busy.value = false; paintSoon() }
    }
  }

  function setWorld(id: string, remember = true) {
    if (remember) saveCurrentView()
    clearTimeout(saveTimer); cancel()
    worldId.value = id
    pointed.value = null; selectedPlayerName.value = ''; hover.value = null; error.value = ''
    const saved = preferences.value.views.find(value => value.world === id)
    centerX.value = saved?.x ?? world.value?.spawn.x ?? 0
    centerZ.value = saved?.z ?? world.value?.spawn.z ?? 0
    scale.value = saved?.scale ?? 2
    void nextTick(() => { measure(); schedule() })
  }
  function goToSpawn() {
    if (!world.value) return
    const { x, z } = world.value.spawn
    selectedPlayerName.value = ''; pointed.value = null
    centerX.value = x; centerZ.value = z; scale.value = 2
    schedule(); rememberDestination()
  }
  function moveTo() {
    const point = parseMapLocation(location.value)
    if (!point) { showToast('请输入 X Z、X Y Z 或游戏内复制的坐标文本', 'error'); return }
    selectedPlayerName.value = ''
    centerX.value = point.x; centerZ.value = point.z; pointed.value = { x: point.x, z: point.z }
    schedule(); rememberDestination()
  }
  function jumpSaved(value: SavedMapView) {
    if (value.world !== worldId.value) setWorld(value.world)
    selectedPlayerName.value = ''
    centerX.value = value.x; centerZ.value = value.z; scale.value = value.scale; pointed.value = { x: value.x, z: value.z }
    schedule(); rememberDestination()
    container.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
  function jumpPlayer(value: GameMapPlayer) {
    const current = players.value.find(player => player.name === value.name)
    if (!current?.position) return
    const target = playerWorld(current)
    if (!target) {
      showToast('面板没有返回此玩家所在的存档地图', 'info')
      return
    }
    if (worldId.value !== target.id) setWorld(target.id)
    const { x, z } = current.position
    selectedPlayerName.value = current.name; pointed.value = { x, z }
    centerX.value = x; centerZ.value = z; scale.value = 2
    schedule(); rememberDestination()
    container.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  function zoom(factor: number, point = { x: width.value / 2, z: canvasHeight.value / 2 }) {
    const anchorX = centerX.value + (point.x - width.value / 2) / scale.value, anchorZ = centerZ.value + (point.z - canvasHeight.value / 2) / scale.value
    scale.value *= factor; clampCenter()
    centerX.value = anchorX - (point.x - width.value / 2) / scale.value; centerZ.value = anchorZ - (point.z - canvasHeight.value / 2) / scale.value; schedule()
  }
  function screenPoint(event: PointerEvent | WheelEvent): MapPoint {
    const rect = surface.value!.getBoundingClientRect(); return { x: event.clientX - rect.left, z: event.clientY - rect.top }
  }
  function wheel(event: WheelEvent) { event.preventDefault(); zoom(event.deltaY < 0 ? 1.25 : 0.8, screenPoint(event)) }
  function pointerDown(event: PointerEvent) {
    if (event.button !== 0 || pointers.size >= 2) return
    cancel(); surface.value?.focus({ preventScroll: true }); surface.value?.setPointerCapture(event.pointerId)
    const point = screenPoint(event); pointers.set(event.pointerId, point)
    if (pointers.size === 1) drag = { id: event.pointerId, start: point, previous: point, moved: false }
    else {
      const [first, second] = [...pointers.values()] as [MapPoint, MapPoint]
      pinch = { x: centerX.value, z: centerZ.value, scale: scale.value, distance: Math.hypot(second.x - first.x, second.z - first.z),
        midpoint: { x: (first.x + second.x) / 2, z: (first.z + second.z) / 2 } }
      if (drag) drag.moved = true
    }
  }
  function pointerMove(event: PointerEvent) {
    const point = screenPoint(event)
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, point)
    if (pointers.size === 2 && pinch) {
      const [first, second] = [...pointers.values()] as [MapPoint, MapPoint]
      const value = mapPinchView(pinch, { x: (first.x + second.x) / 2, z: (first.z + second.z) / 2 },
        Math.hypot(second.x - first.x, second.z - first.z), width.value, canvasHeight.value, minimumScale())
      centerX.value = value.x; centerZ.value = value.z; scale.value = value.scale; clampCenter(); paintSoon(); queueSave()
    } else if (drag?.id === event.pointerId) {
      centerX.value -= (point.x - drag.previous.x) / scale.value; centerZ.value -= (point.z - drag.previous.z) / scale.value
      if (Math.hypot(point.x - drag.start.x, point.z - drag.start.z) > 4) drag.moved = true
      drag.previous = point; clampCenter(); paintSoon(); queueSave()
    }
    hover.value = { x: Math.floor(centerX.value + (point.x - width.value / 2) / scale.value), z: Math.floor(centerZ.value + (point.z - canvasHeight.value / 2) / scale.value) }
  }
  function pointerUp(event: PointerEvent) {
    if (!pointers.has(event.pointerId)) return
    if (event.type === 'pointerup' && pointers.size === 1 && drag && !drag.moved) {
      const point = screenPoint(event)
      const hit = showPlayers.value ? visiblePlayers.value.find(player => Math.hypot(
        width.value / 2 + (player.position.x - centerX.value) * scale.value - point.x,
        canvasHeight.value / 2 + (player.position.z - centerZ.value) * scale.value - point.z) <= 12) : undefined
      if (hit) void jumpPlayer(hit)
      else {
        selectedPlayerName.value = ''
        pointed.value = { x: Math.floor(centerX.value + (point.x - width.value / 2) / scale.value), z: Math.floor(centerZ.value + (point.z - canvasHeight.value / 2) / scale.value) }
        paintSoon()
      }
    }
    pointers.delete(event.pointerId); pinch = null
    if (pointers.size) { const [id, point] = [...pointers.entries()][0]!; drag = { id, start: point, previous: point, moved: true } }
    else { drag = null; schedule() }
  }
  function keydown(event: KeyboardEvent) {
    if (event.key === '+' || event.key === '=') zoom(1.25)
    else if (event.key === '-') zoom(0.8)
    else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      centerX.value += (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0) * 80 / scale.value
      centerZ.value += (event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0) * 80 / scale.value; schedule()
    } else return
    event.preventDefault()
  }

  function openLandmark() {
    if (preferences.value.landmarks.length >= MAX_MAP_LANDMARKS) { showToast(`最多保存 ${MAX_MAP_LANDMARKS} 个地标`, 'error'); return }
    landmarkName.value = ''; landmarkOpen.value = true
  }
  function saveLandmark() {
    const view = currentView(), name = landmarkName.value.trim()
    if (!view || !name || name.length > 40) { showToast('请输入 1 至 40 字的地标名称', 'error'); return }
    const landmark: MapLandmark = { ...view, x: Math.floor(coordinate.value.x), z: Math.floor(coordinate.value.z), id: crypto.randomUUID(), name }
    preferences.value.landmarks.push(landmark); landmarkOpen.value = false; saveCurrentView(); paintSoon(); showToast('已在此浏览器保存地标')
  }
  function removeLandmark(id: string) { preferences.value.landmarks = preferences.value.landmarks.filter(value => value.id !== id); saveCurrentView(); paintSoon() }
  async function copyText(text: string, message: string) {
    try { await navigator.clipboard.writeText(text); showToast(message) }
    catch { showToast(`复制失败，可手动复制：${text}`, 'error') }
  }
  function copyCoordinates() {
    const elevation = selectedPlayer.value?.position.y
    return copyText(`X: ${Math.floor(coordinate.value.x)}${elevation === undefined ? '' : ` Y: ${Math.floor(elevation)}`} Z: ${Math.floor(coordinate.value.z)}`, '已复制坐标')
  }
  async function toggleFullscreen() {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await card.value?.requestFullscreen() }
    catch { showToast('浏览器暂不支持全屏地图', 'info') }
  }
  function fullscreenChanged() { fullScreen.value = document.fullscreenElement === card.value; void nextTick(() => { measure(); schedule() }) }
  function visibleChanged() {
    if (!document.hidden) { void refreshWorlds(); void loadPlayers() }
  }

  async function refreshWorlds(force = false) {
    if (!mounted || refreshing.value) return
    refreshing.value = true
    const abort = new AbortController(); indexController = abort
    try {
      const next = await $fetch<GameMapIndex>('/api/admin/game-maps', { query: { refresh: force ? 1 : 0 }, signal: abort.signal })
      if (abort.signal.aborted) return
      const sourceChanged = next.source !== index.value?.source
      if (sourceChanged) {
        playersController?.abort()
        playersController = undefined; playersBusy.value = false
        roster.value = null; playersError.value = ''
      }
      if (force || sourceChanged) { cancel(); cache.clear() }
      index.value = next; statusError.value = ''
      preferences.value = pruneMapPreferences(preferences.value, next.source, next.worlds)
      if (sourceChanged || !world.value) {
        const nextWorld = next.worlds.find(value => value.id === preferences.value.lastWorld)
          ?? next.worlds.find(value => value.dimension === 'minecraft:overworld') ?? next.worlds[0]
        setWorld(nextWorld?.id || '', false)
      } else if (force) { schedule() }
      void loadPlayers()
    } catch (failure: any) {
      if (abort.signal.aborted) return
      statusError.value = failure?.data?.statusMessage || '无法读取 ElementsPanel 存档列表'
      if ([401, 403, 503].includes(failure?.statusCode)) {
        playersController?.abort()
        playersBusy.value = false; roster.value = null; playersError.value = ''
        index.value = null
        setWorld('', false); cache.clear()
      }
    } finally {
      if (!abort.signal.aborted) refreshing.value = false
    }
  }

  watch(grid, () => { paintSoon(); queueSave() })
  watch([showPlayers, selectedPlayerName], paintSoon)
  watch([centerX, centerZ, scale], queueSave)
  onMounted(() => {
    mounted = true
    try { preferences.value = readMapPreferences(localStorage.getItem(storageKey())) } catch { preferences.value = emptyMapPreferences() }
    grid.value = preferences.value.grid
    observer = new ResizeObserver(() => { measure(); schedule() })
    if (container.value) observer.observe(container.value)
    document.addEventListener('fullscreenchange', fullscreenChanged); document.addEventListener('visibilitychange', visibleChanged)
    playerPoll = setInterval(() => { void loadPlayers() }, PLAYER_POLL_MS)
    worldPoll = setInterval(() => { if (!document.hidden) void refreshWorlds() }, WORLD_POLL_MS)
    void refreshWorlds()
  })
  onBeforeUnmount(() => {
    saveCurrentView(); mounted = false; cancel(); clearTimeout(saveTimer); clearInterval(worldPoll); clearInterval(playerPoll)
    indexController?.abort(); playersController?.abort(); observer?.disconnect(); if (frame) cancelAnimationFrame(frame)
    document.removeEventListener('fullscreenchange', fullscreenChanged); document.removeEventListener('visibilitychange', visibleChanged)
    cache.clear(); pointers.clear()
  })

  return { worlds, worldId, world, location, card, surface, container, busy, refreshing, error, statusError, loaded,
    grid, tileWarnings, fullScreen, hover, pointed, players, roster, playersBusy, playersError, showPlayers, selectedPlayer,
    coordinateText, landmarks, recent, landmarkOpen, landmarkName, canViewSettings, labelDimension, setWorld,
    goToSpawn, moveTo, jumpSaved, zoom, wheel, pointerDown, pointerMove, pointerUp, keydown, openLandmark, saveLandmark,
    removeLandmark, copyCoordinates, toggleFullscreen, refreshWorlds, loadPlayers, jumpPlayer, schedule }
}
