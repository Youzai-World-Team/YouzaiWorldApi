<script setup lang="ts">
import { FEEDBACK_ENVIRONMENT, type FeedbackSummary, type FeedbackDetail, type FeedbackDelivery } from '#shared/feedback'

useHead({ title: '问题反馈' })
const endpoint = '/api/admin/feedback'
const deliveryLabels: Record<FeedbackDelivery, string> = {
  declined: '玩家未订阅', unavailable: '未匹配到绑定邮箱', sending: '邮件发送中', failed: '邮件发送失败', sent: '邮件已发送',
}
const access = useAdminAccess()
const canEdit = computed(() => access.levelForKey('feedback') === 'edit')
const { showToast } = useToast()
const search = ref('')
const appliedSearch = ref('')
const preview = ref<{ id: number, text: string }>()
const result = ref({ total: 0, page: 1, items: [] as FeedbackSummary[] })
const selected = ref<FeedbackDetail>()
const drafts = reactive<Record<string, string>>({})
const busy = ref(false)
const error = ref('')
const date = (value: number) => new Date(value).toLocaleString('zh-CN')
const pages = computed(() => Math.max(1, Math.ceil(result.value.total / 20)))

async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await task() }
  catch (e: any) { error.value = e?.data?.statusMessage || '请求失败，请重试' }
  finally { busy.value = false }
}

function load(page = 1, term = appliedSearch.value) {
  return run(async () => {
    result.value = await $fetch(endpoint, { query: { page, search: term } })
    appliedSearch.value = term
    preview.value = undefined
    selected.value = undefined
  })
}

function previewLog(ticket: string, id: number) {
  if (preview.value?.id === id) {
    preview.value = undefined
    return
  }
  return run(async () => {
    const text = await $fetch<string>(`${endpoint}/${ticket}/file`, { query: { id }, responseType: 'text' })
    preview.value = { id, text }
  })
}

function open(ticket: string) {
  return run(async () => {
    preview.value = undefined
    selected.value = await $fetch<FeedbackDetail>(`${endpoint}/${ticket}`)
  })
}

function publish() {
  const ticket = selected.value?.ticket
  if (!ticket || !drafts[ticket]?.trim()) return
  return run(async () => {
    const { delivery } = await $fetch<{ delivery: FeedbackDelivery }>(`${endpoint}/${ticket}/progress`, {
      method: 'POST', body: { message: drafts[ticket] },
    })
    drafts[ticket] = ''
    const item = result.value.items.find(row => row.ticket === ticket)
    if (item) item.updates++
    showToast('进展已保存，' + deliveryLabels[delivery], delivery === 'failed' ? 'error' : 'info')
    selected.value = await $fetch<FeedbackDetail>(`${endpoint}/${ticket}`)
  })
}

onMounted(() => load())
</script>

<template>
  <main class="page page--wide">
    <header>
      <h1 class="page-title">问题反馈</h1>
      <form role="search" @submit.prevent="load(1, search)">
        <input v-model="search" type="search" aria-label="工单号或玩家代号" placeholder="工单号或玩家代号" maxlength="64">
        <md-outlined-button type="submit" :disabled="busy"><md-icon slot="icon">search</md-icon>查询</md-outlined-button>
      </form>
    </header>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="inbox" :class="{ reading: selected }" :aria-busy="busy">
      <section class="queue" aria-label="工单列表">
        <div class="row">
          <span>{{ busy ? '处理中…' : `共 ${result.total} 条` }}</span>
          <md-text-button :disabled="busy" @click="load(result.page)">刷新</md-text-button>
        </div>
        <p v-if="!busy && !result.items.length">{{ search ? '没有匹配的工单，请调整查询条件。' : '尚未收到玩家反馈。' }}</p>
        <button v-for="item in result.items" :key="item.ticket" class="item" :disabled="busy"
          :aria-current="item.ticket === selected?.ticket" @click="open(item.ticket)">
          <span class="row"><strong>{{ item.username }}</strong><small>{{ date(item.created) }}</small></span>
          <span class="summary">{{ item.summary }}</span>
          <span class="row"><small>{{ item.ticket }}</small>{{ item.updates ? item.updates + ' 条进展' : '待跟进' }}</span>
        </button>
        <nav v-if="pages > 1" class="row">
          <md-text-button :disabled="busy || result.page <= 1" @click="load(result.page - 1)">上一页</md-text-button>
          {{ result.page }} / {{ pages }}
          <md-text-button :disabled="busy || result.page >= pages" @click="load(result.page + 1)">下一页</md-text-button>
        </nav>
      </section>
      <article v-if="selected" :key="selected.ticket">
        <md-text-button class="back" :disabled="busy" @click="selected = undefined">返回列表</md-text-button>
        <div class="row"><strong>{{ selected.ticket }}</strong><small>{{ date(selected.created) }}</small></div>
        <h2>{{ selected.username }}</h2>
        <small>客户端自报 · {{ selected.online ? '疑似正版会话' : '离线或未知会话' }} · {{ selected.uuid }}</small>
        <p>{{ selected.description }}</p>
        <p v-if="selected.reason" class="reason">{{ selected.reason }}</p>
        <details>
          <summary>运行环境</summary>
          <dl>
            <template v-for="(label, key) in FEEDBACK_ENVIRONMENT" :key="key">
              <dt>{{ label }}</dt><dd>{{ selected.environment[key] }}</dd>
            </template>
          </dl>
        </details>
        <h3>日志与附件</h3>
        <small v-if="!selected.files.length">本次没有上传文件</small>
        <div v-for="file in selected.files" :key="file.id">
          <div class="row">
            <a :href="`${endpoint}/${selected.ticket}/file?id=${file.id}`" download>
              <md-icon>download</md-icon>{{ file.name }} <small>{{ (file.size / 1024).toFixed(1) }} KB</small>
            </a>
            <md-text-button v-if="file.log" :disabled="busy" @click="previewLog(selected.ticket, file.id)">
              {{ preview?.id === file.id ? '收起' : '查看日志' }}
            </md-text-button>
          </div>
          <pre v-if="preview?.id === file.id" tabindex="0">{{ preview.text }}</pre>
        </div>
        <h3>处理进展</h3>
        <p class="hint">{{ !selected.notify ? '玩家未订阅邮件，进展仅在后台保存。' : selected.contactable
          ? '玩家已订阅。保存后将把进展发送到绑定邮箱，请勿包含敏感信息。'
          : '玩家已订阅，但代号和 UUID 未匹配到绑定邮箱。进展仅在后台保存。' }}</p>
        <form v-if="canEdit" class="compose" @submit.prevent="publish">
          <textarea v-model="drafts[selected.ticket]" :disabled="busy" rows="4" maxlength="2000"
            aria-label="填写处理进展" placeholder="说明排查结果、处理进度或需要玩家补充的信息" />
          <md-filled-button type="submit" :disabled="busy || !drafts[selected.ticket]?.trim()">
            {{ selected.contactable ? '保存并发送邮件' : '保存进展' }}
          </md-filled-button>
        </form>
        <section v-for="(update, index) in selected.history" :key="index" class="update">
          <div class="row"><small>{{ update.author }} · {{ date(update.created) }}</small>
            <span :class="{ failed: update.delivery === 'failed' }">{{ deliveryLabels[update.delivery] }}</span></div>
          <p>{{ update.message }}</p>
        </section>
      </article>
      <p v-else class="empty">选择一条反馈，查看诊断信息和处理记录。</p>
    </div>
  </main>
</template>

<style scoped>
.page { --line: 1px solid var(--md-sys-color-outline-variant); --muted: var(--md-sys-color-on-surface-variant); }
header, .row, form, a { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
header, .row { justify-content: space-between; }
header { margin-bottom: 20px; }
h1, dd { margin: 0; }
h2 { margin: 24px 0 4px; font-size: 1.45rem; }
h3 { margin: 26px 0 10px; font-size: 1rem; }
.inbox { display: grid; grid-template-columns: minmax(300px, 33%) 1fr; border-top: var(--line); }
.queue { padding: 10px 16px 0 0; border-right: var(--line); max-height: 76vh; overflow: auto; }
.item { display: grid; gap: 9px; text-align: left; padding: 16px 12px; width: 100%; background: transparent; border: none; border-top: var(--line); font: inherit; color: inherit; cursor: pointer; font-size: .88rem; }
.item:hover { background: var(--md-sys-color-surface-container); }
.item[aria-current=true] { background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container); }
.summary { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.5; overflow-wrap: anywhere; }
article { min-width: 0; padding: 24px clamp(16px, 3vw, 40px); overflow-wrap: anywhere; }
small, dt, .hint, .empty { color: var(--muted); font-size: .83rem; }
.empty { margin: 64px auto; }
p { white-space: pre-wrap; line-height: 1.7; }
pre { max-height: 48vh; overflow: auto; white-space: pre-wrap; font-size: .8rem; line-height: 1.65; }
pre, .reason { background: var(--md-sys-color-surface-container); padding: 12px 16px; border-radius: 8px; }
summary, a { color: var(--md-sys-color-primary); cursor: pointer; }
a { padding-block: 6px; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 8px 18px; }
.compose { justify-content: flex-end; }
textarea, input { border: 1px solid var(--md-sys-color-outline); background: var(--md-sys-color-surface); color: inherit; border-radius: 8px; padding: 10px; font: inherit; }
input { min-width: 0; flex: 1; }
textarea { width: 100%; resize: vertical; line-height: 1.6; }
.update { padding-top: 16px; margin-top: 20px; border-top: var(--line); }
.failed, [role=alert] { color: var(--md-sys-color-error); }
.back { display: none; }
@media (max-width: 850px) {
  .inbox { display: block; }
  .queue, article { padding-inline: 0; border: 0; max-height: none; }
  .reading .queue, .empty { display: none; }
  .back { display: inline-flex; margin-bottom: 12px; }
}
</style>
