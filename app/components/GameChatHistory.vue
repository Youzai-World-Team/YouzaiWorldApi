<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { GAME_CHAT_LABELS, type GameChatGroup, type GameChatPage, type GameChatRecord } from '#shared/game-chat'

const access = useAdminAccess()
const { showToast } = useToast()
const canView = computed(() => access.featureLevelForKey('chat-game-records') !== 'hidden')
const canViewPrivate = computed(() => access.featureLevelForKey('chat-game-private') !== 'hidden')
const records = ref<GameChatRecord[]>([])
const loading = ref(false)
const loaded = ref(false)
const total = ref(0)
const page = ref(1)
const pageSize = 50
const group = ref<GameChatGroup>('all')
const search = ref('')
const player = ref('')
const serverId = ref('')
const from = ref('')
const to = ref('')
const autoRefresh = ref(true)
const table = ref<HTMLElement | null>(null)
const tabs = computed(() => [
  { key: 'all', name: '全部' }, { key: 'chat', name: '玩家聊天' },
  ...(canViewPrivate.value ? [{ key: 'private', name: '私信' }] : []),
  { key: 'event', name: '游戏事件' }, { key: 'mod', name: '模组通知' },
])
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))
let timer: ReturnType<typeof setInterval> | undefined
let debounce: ReturnType<typeof setTimeout> | undefined
let revision = 0
let active = true

async function load(quiet = false) {
  if (!canView.value) return
  const request = ++revision
  loading.value = true
  try {
    const result = await $fetch<GameChatPage>('/api/admin/game-chat', { query: {
      group: group.value, search: search.value, player: player.value, serverId: serverId.value,
      from: from.value ? new Date(from.value).getTime() : 0, to: to.value ? new Date(to.value).getTime() : 0,
      page: page.value, pageSize,
    } })
    if (!active || request !== revision) return
    records.value = result.records
    total.value = result.total
    loaded.value = true
  } catch (error: any) {
    if (active && request === revision && !quiet) showToast(error?.data?.statusMessage || '加载游戏聊天记录失败', 'error')
  } finally {
    if (active && request === revision) loading.value = false
  }
}

watch([group, search, player, serverId, from, to], () => {
  revision++
  page.value = 1
  clearTimeout(debounce)
  debounce = setTimeout(() => load(), 300)
})
watch(page, () => { clearTimeout(debounce); load() })
watch(canView, (allowed) => { if (allowed) load(); else { revision++; records.value = []; total.value = 0 } })
watch(canViewPrivate, (allowed) => {
  revision++
  records.value = []
  page.value = 1
  if (!allowed && group.value === 'private') group.value = 'all'
  load()
})
onMounted(() => {
  load()
  timer = setInterval(() => { if (autoRefresh.value && !loading.value) load(true) }, 5000)
})
onUnmounted(() => { active = false; revision++; clearInterval(timer); clearTimeout(debounce) })

function time(value: number) { return new Date(value).toLocaleString('zh-CN', { hour12: false }) }
async function copy(record: GameChatRecord) {
  try { await navigator.clipboard.writeText(record.content); showToast('已复制消息', 'success') }
  catch { showToast('无法访问剪贴板，请直接选择消息文本复制', 'error') }
}
</script>

<template>
  <section v-if="canView" class="card game-chat-history">
    <div class="card-head game-chat-heading">
      <div>
        <h2 class="card-title">游戏聊天记录 <span class="card-meta">{{ total }} 条</span></h2>
        <p class="game-chat-caption">服务端同步归档 · {{ canViewPrivate ? '包含已授权的私信及受限消息' : '当前账户可查看公开记录' }}</p>
      </div>
      <div class="game-chat-tools">
        <label class="refresh-option"><input v-model="autoRefresh" type="checkbox">自动刷新</label>
        <md-icon-button :disabled="loading" aria-label="刷新游戏聊天记录" title="刷新游戏聊天记录" @click="load()">
          <md-icon :class="{ 'refresh-icon--loading': loading }">refresh</md-icon>
        </md-icon-button>
      </div>
    </div>
    <div class="game-chat-tabs" role="group" aria-label="游戏消息分组">
      <button v-for="tab in tabs" :key="tab.key" type="button"
        :aria-pressed="group === tab.key" :class="{ selected: group === tab.key }"
        @click="group = tab.key as GameChatGroup">{{ tab.name }}</button>
    </div>
    <div class="game-chat-filters">
      <label>消息内容<input v-model="search" type="search" maxlength="200" placeholder="搜索消息" aria-label="搜索游戏聊天消息"></label>
      <label>玩家<input v-model="player" type="search" maxlength="64" placeholder="发送者或接收者" aria-label="筛选发送者或接收者"></label>
      <label>服务器<input v-model="serverId" type="search" maxlength="128" placeholder="服务器标识" aria-label="筛选服务器"></label>
      <label>开始时间<input v-model="from" type="datetime-local" aria-label="聊天记录开始时间"></label>
      <label>结束时间<input v-model="to" type="datetime-local" aria-label="聊天记录结束时间"></label>
    </div>
    <div ref="table" class="table-wrap game-chat-table-wrap" :aria-busy="loading">
      <table class="game-chat-table">
        <thead><tr><th>时间 / 服务器</th><th>类型</th><th>发送者 / 接收者</th><th>消息</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="record in records" :key="record.id">
            <td class="record-time">{{ time(record.occurredAt) }}<small>{{ record.serverId }} · {{ record.world || '—' }}</small></td>
            <td><span class="record-kind" :class="`kind-${record.kind}`">{{ GAME_CHAT_LABELS[record.kind] }}</span>
              <small v-if="record.visibility === 'private'"><md-icon class="privacy-icon">lock</md-icon>受限记录</small>
              <small v-if="record.origin === 'client'">客户端本机通知</small>
            </td>
            <td class="record-identity"><span>{{ record.senderName }}</span>
              <small v-if="record.recipients.length">{{ record.recipients.map(p => p.name).join('、') }}</small>
            </td>
            <td class="record-content">{{ record.content }}</td>
            <td><md-text-button @click="copy(record)"><md-icon slot="icon">content_copy</md-icon>复制</md-text-button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <AppScrollbar :target="table" axis="horizontal" label="游戏聊天记录横向滚动条" />
    <EmptyState v-if="!loaded && loading" :illustrated="false">加载中…</EmptyState>
    <EmptyState v-else-if="records.length === 0" :illustrated="false">暂无符合条件的游戏聊天记录</EmptyState>
    <div class="game-chat-pagination">
      <span>第 {{ page }} / {{ pages }} 页</span>
      <md-text-button :disabled="page <= 1 || loading" @click="page--">上一页</md-text-button>
      <md-text-button :disabled="page >= pages || loading" @click="page++">下一页</md-text-button>
    </div>
  </section>
</template>

<style scoped>
.game-chat-history { margin-top: 24px; }
.game-chat-caption { color: var(--md-sys-color-on-surface-variant); font-size: 13px; margin: 6px 0 0; }
.game-chat-heading { flex-wrap: wrap; gap: 16px; }
.game-chat-tools { display: flex; align-items: center; gap: 12px; }
.refresh-option { display: flex; align-items: center; gap: 7px; font-size: 13px; }
.game-chat-tabs { display: flex; gap: 6px; padding: 0 20px 16px; flex-wrap: wrap; }
.game-chat-tabs button { padding: 8px 15px; border: 1px solid var(--md-sys-color-outline-variant); border-radius: 20px;
  background: transparent; color: var(--md-sys-color-on-surface); cursor: pointer; font: inherit; font-size: 13px; }
.game-chat-tabs button:hover { background: var(--md-sys-color-surface-container-high); }
.game-chat-tabs button.selected { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); border-color: transparent; }
.game-chat-tabs button:focus-visible, .game-chat-filters input:focus-visible { outline: 2px solid var(--md-sys-color-primary); outline-offset: 2px; }
.game-chat-filters { display: grid; grid-template-columns: repeat(3, minmax(120px, 1fr)); gap: 12px; padding: 0 20px 18px; }
.game-chat-filters label { display: flex; flex-direction: column; gap: 6px; font-size: 12px; color: var(--md-sys-color-on-surface-variant); }
.game-chat-filters input { min-width: 0; width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid var(--md-sys-color-outline-variant);
  border-radius: 8px; font: inherit; font-size: 14px; background: var(--md-sys-color-surface); color: var(--md-sys-color-on-surface); }
.game-chat-table { min-width: 760px; width: 100%; border-collapse: collapse; text-align: left; }
.game-chat-table th { font-size: 12px; color: var(--md-sys-color-on-surface-variant); font-weight: 500; }
.game-chat-table th, .game-chat-table td { padding: 13px 16px; border-bottom: 1px solid var(--md-sys-color-outline-variant); vertical-align: top; }
.record-time { font-size: 12px; white-space: nowrap; }
.game-chat-table small { display: block; margin-top: 5px; font-size: 11px; color: var(--md-sys-color-on-surface-variant); white-space: normal; }
.record-identity { min-width: 100px; max-width: 200px; overflow-wrap: anywhere; }
.record-content { min-width: 250px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.6; }
.record-kind { display: inline-block; padding: 3px 8px; border-radius: 7px; background: var(--md-sys-color-surface-container-high); font-size: 12px; white-space: nowrap; }
.kind-private { color: var(--md-sys-color-on-secondary-container); background: var(--md-sys-color-secondary-container); }
.privacy-icon { font-size: 12px; width: 12px; height: 12px; vertical-align: middle; margin-right: 3px; }
.game-chat-pagination { display: flex; justify-content: flex-end; align-items: center; gap: 8px; padding: 12px 16px; font-size: 12px; }
@media (max-width: 720px) { .game-chat-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 420px) { .game-chat-filters { grid-template-columns: minmax(0, 1fr); } }
</style>
