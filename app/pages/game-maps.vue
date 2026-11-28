<script setup lang="ts">
useHead({ title: '服务器地图' })

const {
  worlds, worldId, world, location, card, surface, container, busy, refreshing, error, statusError, loaded,
  grid, tileWarnings, fullScreen, hover, pointed, players, roster, playersBusy, playersError, showPlayers, selectedPlayer,
  coordinateText, landmarks, recent, landmarkOpen, landmarkName, canViewSettings, labelDimension, setWorld,
  goToSpawn, moveTo, jumpSaved, zoom, wheel, pointerDown, pointerMove, pointerUp, keydown, openLandmark, saveLandmark,
  removeLandmark, copyCoordinates, toggleFullscreen, refreshWorlds, loadPlayers, jumpPlayer, schedule,
} = useGameMap()
</script>

<template>
  <section class="map-page">
    <header class="map-heading">
      <div><h1>服务器地图</h1><p>来自 ElementsPanel 的存档地形和在线玩家位置。</p></div>
      <md-outlined-button :disabled="refreshing" @click="refreshWorlds(true)"><md-icon slot="icon">refresh</md-icon>{{ refreshing ? '正在读取…' : '刷新地图' }}</md-outlined-button>
    </header>
    <div v-if="statusError" class="map-error" role="alert">
      {{ statusError }} <button type="button" @click="refreshWorlds(true)">重试</button>
      <NuxtLink v-if="canViewSettings" to="/settings#mcsm">面板设置</NuxtLink>
    </div>
    <div v-if="error" class="map-error" role="alert">{{ error }} <button type="button" @click="schedule">重试读取地形</button></div>
    <div v-if="!worlds.length && !statusError" class="map-empty" role="status">
      <md-icon>map</md-icon><h2>{{ refreshing ? '正在读取存档…' : '暂无可浏览的存档' }}</h2>
      <p v-if="!refreshing">请确认管理实例的 Minecraft 存档可在 ElementsPanel 的存档地图中打开。</p>
    </div>
    <div ref="card" v-show="worlds.length" class="map-card" :class="{ 'map-card-fullscreen': fullScreen }">
      <div class="map-toolbar">
        <label>存档与维度<select :value="worldId" @change="setWorld(($event.target as HTMLSelectElement).value)">
          <option v-for="item in worlds" :key="item.id" :value="item.id">{{ item.name }} · {{ labelDimension(item.dimension) }}</option>
        </select></label>
        <details class="map-display-options"><summary>显示选项</summary><div>
          <label><input v-model="grid" type="checkbox">区块网格</label>
          <label><input v-model="showPlayers" type="checkbox">玩家位置标记</label>
        </div></details>
      </div>
      <div class="map-navigation">
        <form class="map-location" @submit.prevent="moveTo"><label class="sr-only" for="map-location">目标坐标</label><input id="map-location" v-model="location" placeholder="输入或粘贴 X Z / X Y Z" autocomplete="off" aria-label="输入或粘贴目标坐标"><button type="submit">定位</button></form>
        <button type="button" @click="goToSpawn">返回出生点</button>
      </div>
      <div ref="container" class="map-viewport">
        <canvas ref="surface" tabindex="0" aria-label="服务器地图：拖动平移，滚轮或双指缩放，点击玩家标记或选点；方向键移动，加减键缩放"
          @wheel="wheel" @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="pointerUp" @lostpointercapture="pointerUp" @pointerleave="hover = null" @keydown="keydown" />
        <span class="map-north" aria-hidden="true">↑ 北</span>
        <div class="map-float-actions">
          <button type="button" title="放大地图" aria-label="放大地图" @click="zoom(1.5)"><md-icon>add</md-icon></button>
          <button type="button" title="缩小地图" aria-label="缩小地图" @click="zoom(1 / 1.5)"><md-icon>remove</md-icon></button>
          <button type="button" :title="fullScreen ? '退出全屏' : '全屏地图'" :aria-label="fullScreen ? '退出全屏' : '全屏地图'" @click="toggleFullscreen"><md-icon>{{ fullScreen ? 'fullscreen_exit' : 'fullscreen' }}</md-icon></button>
        </div>
        <div v-if="!busy && !loaded && !error" class="map-overlay" role="status">
          <span>{{ tileWarnings ? '面板未能读取此处的部分区块。' : '当前位置没有已保存的地形。' }}</span>
        </div>
        <span v-if="busy" class="map-loading" role="status">正在读取地形 · 已显示 {{ loaded }} 张瓦片</span>
        <span v-else-if="tileWarnings && loaded" class="map-loading" role="status">面板未能读取部分区块</span>
      </div>
      <div class="map-footer">
        <div>
          <span v-if="selectedPlayer">{{ selectedPlayer.name }} · {{ coordinateText }} · Y {{ Math.floor(selectedPlayer.position.y) }}</span>
          <span v-else>{{ pointed ? '选点' : '中心' }} {{ coordinateText }}</span>
          <small v-if="hover">鼠标 X {{ hover.x }} · Z {{ hover.z }}</small>
        </div>
        <div class="map-coordinate-actions"><button type="button" @click="copyCoordinates">复制坐标</button><button type="button" @click="openLandmark">保存地标</button></div>
      </div>
      <GameMapPlayers :players="players" :busy="playersBusy" :error="playersError" :dimension="world?.dimension || ''"
        :selected="selectedPlayer?.name" :warnings="roster?.warnings || []" :sampled-at="roster?.sampledAt"
        :label-dimension="labelDimension" @choose="jumpPlayer" @refresh="loadPlayers" />
      <details class="map-saved-places"><summary>地标与最近位置 <span>{{ landmarks.length }} 个地标</span></summary>
        <div v-if="landmarks.length" class="map-place-list"><div v-for="item in landmarks" :key="item.id" class="map-place">
          <button type="button" @click="jumpSaved(item)"><strong>{{ item.name }}</strong><small>X {{ item.x }} · Z {{ item.z }}</small></button>
          <button type="button" :aria-label="`移除地标 ${item.name}`" @click="removeLandmark(item.id)"><md-icon>close</md-icon></button>
        </div></div>
        <p v-else>点击地图选点，再选择“保存地标”，方便下次直接定位。</p>
        <div v-if="recent.length" class="map-recent-list"><strong>最近定位</strong><button v-for="(item, i) in recent"
          :key="`${item.world}-${i}`" type="button" @click="jumpSaved(item)">{{ worlds.find(value => value.id === item.world)?.name || '存档' }} · X {{ Math.floor(item.x) }} Z {{ Math.floor(item.z) }}</button></div>
      </details>
    </div>
    <ConfirmDialog :open="landmarkOpen" title="保存地标" icon="bookmark_add" message="保存选点或地图中心，方便下次直接定位。" confirm-label="保存地标" @confirm="saveLandmark" @cancel="landmarkOpen = false">
      <label class="map-landmark-name">地标名称<input v-model="landmarkName" maxlength="40" placeholder="例如：主城、地下仓库" @keydown.enter.prevent="saveLandmark"></label><p>{{ coordinateText }} · {{ labelDimension(world?.dimension || '') }}</p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.map-page { display: flex; flex-direction: column; gap: 18px; }
.map-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
h1 { margin: 0 0 6px; font-size: 28px; font-weight: 600; }.map-heading p { margin: 0; color: var(--md-sys-color-on-surface-variant); line-height: 1.7; }
.map-card { border: 1px solid var(--md-sys-color-outline-variant); border-radius: 24px; overflow: hidden; background: var(--md-sys-color-surface-container-low); }
.map-toolbar, .map-navigation { display: flex; align-items: end; gap: 12px; padding: 16px; flex-wrap: wrap; }
.map-toolbar > label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--md-sys-color-on-surface-variant); }
select, input:not([type=checkbox]):not([type=range]) { font: inherit; color: var(--md-sys-color-on-surface); background: var(--md-sys-color-surface); border: 1px solid var(--md-sys-color-outline); border-radius: 10px; padding: 10px 12px; min-height: 42px; box-sizing: border-box; max-width: 100%; }
select { max-width: 290px; }button { font: inherit; color: var(--md-sys-color-on-surface); border: 1px solid var(--md-sys-color-outline-variant); background: var(--md-sys-color-surface); border-radius: 12px; padding: 10px 14px; min-height: 42px; cursor: pointer; }
button:disabled { cursor: default; opacity: .5; }button:hover:not(:disabled) { background: var(--md-sys-color-surface-container-high); }
button:focus-visible, select:focus-visible, input:focus-visible, canvas:focus-visible, summary:focus-visible { outline: 2px solid var(--md-sys-color-primary); outline-offset: -2px; }


.map-display-options { margin-left: auto; position: relative; min-height: 42px; }summary { cursor: pointer; color: var(--md-sys-color-on-surface-variant); }.map-display-options summary { padding: 12px; }.map-display-options > div { position: absolute; right: 0; top: 46px; display: flex; flex-direction: column; gap: 14px; min-width: 150px; padding: 16px; border: 1px solid var(--md-sys-color-outline-variant); border-radius: 12px; background: var(--md-sys-color-surface-container); z-index: 5; box-shadow: 0 8px 28px #0002; }.map-display-options label { display: flex; gap: 8px; align-items: center; }
input[type=checkbox], input[type=range] { accent-color: var(--md-sys-color-primary); }input[type=checkbox] { width: 18px; height: 18px; }

.map-navigation { align-items: center; padding-top: 12px; }.map-location { display: flex; gap: 8px; flex: 1; min-width: 240px; }.map-location input { width: 100%; min-width: 0; }.map-location button { flex-shrink: 0; }
.map-viewport { height: clamp(350px, 62vh, 820px); width: 100%; position: relative; overflow: hidden; background-color: var(--md-sys-color-surface); background-image: conic-gradient(var(--md-sys-color-surface-container-high) 25%, transparent 0 50%, var(--md-sys-color-surface-container-high) 0 75%, transparent 0); background-size: 24px 24px; }
canvas { display: block; width: 100%; height: 100%; touch-action: none; cursor: grab; }canvas:active { cursor: grabbing; }
.map-north, .map-loading, .map-overlay, .map-float-actions { position: absolute; background: var(--md-sys-color-surface-container-high); color: var(--md-sys-color-on-surface); border-radius: 12px; padding: 9px 13px; font-size: 13px; }
.map-north { top: 12px; left: 12px; pointer-events: none; }.map-loading { right: 12px; bottom: 12px; pointer-events: none; }.map-float-actions { right: 12px; top: 12px; display: flex; flex-direction: column; gap: 4px; padding: 4px; }.map-float-actions button { display: grid; place-items: center; padding: 8px; border: none; background: transparent; }

.map-overlay { left: 50%; top: 50%; transform: translate(-50%, -50%); text-align: center; max-width: 80%; line-height: 1.6; pointer-events: none; }
.map-footer { display: flex; padding: 12px 16px; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; font-size: 13px; }.map-footer > div:first-child { display: flex; flex-direction: column; gap: 4px; }.map-footer small { color: var(--md-sys-color-on-surface-variant); }.map-coordinate-actions { display: flex; gap: 8px; }
.map-saved-places { padding: 16px; border-top: 1px solid var(--md-sys-color-outline-variant); }.map-saved-places summary { display: flex; justify-content: space-between; }
.map-place-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px; }.map-place { display: flex; border: 1px solid var(--md-sys-color-outline-variant); border-radius: 12px; overflow: hidden; }.map-place button { border: 0; border-radius: 0; }.map-place button:first-child { flex: 1; text-align: left; display: flex; flex-direction: column; gap: 4px; min-width: 0; }.map-place strong { overflow-wrap: anywhere; }.map-place small { color: var(--md-sys-color-on-surface-variant); }.map-place button:last-child { align-self: stretch; padding: 10px; }
.map-recent-list { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 16px; }.map-recent-list strong { font-size: 13px; }.map-recent-list button { font-size: 12px; }

.map-error { color: var(--md-sys-color-on-error-container); background: var(--md-sys-color-error-container); border-radius: 14px; padding: 14px 18px; line-height: 1.7; }
.map-error a { color: inherit; margin-inline-start: 8px; }
.map-empty { text-align: center; padding: 40px 24px; border-radius: 24px; background: var(--md-sys-color-surface-container-low); }.map-empty > md-icon { --md-icon-size: 48px; color: var(--md-sys-color-primary); }.map-empty p { max-width: 680px; margin: 16px auto; line-height: 1.8; color: var(--md-sys-color-on-surface-variant); }
.map-landmark-name { display: flex; flex-direction: column; gap: 8px; }.sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; }
.map-card-fullscreen { border-radius: 0; height: 100dvh; width: 100vw; display: flex; flex-direction: column; }.map-card-fullscreen .map-viewport { flex: 1; min-height: 0; height: auto; }.map-card-fullscreen .map-saved-places, .map-card-fullscreen :deep(.map-players) { display: none; }
@media (max-width: 640px) { .map-toolbar { gap: 10px; padding: 12px; }.map-toolbar > label { flex: 1; min-width: 100px; }select { width: 100%; max-width: none; }.map-display-options { margin-left: 0; }.map-display-options summary { padding: 10px 0; }.map-display-options > div { right: 0; }.map-navigation { padding: 12px; gap: 8px; }.map-location { flex-basis: 100%; }.map-navigation > button { flex: 1; font-size: 12px; padding: 8px; }.map-card { border-radius: 18px; }.map-viewport { height: 55vh; min-height: 320px; }.map-float-actions { right: 8px; top: 8px; }.map-footer { padding: 12px; }.map-coordinate-actions { width: 100%; }.map-coordinate-actions button { flex: 1; }.map-card-fullscreen { border-radius: 0; } }
</style>
