<script setup lang="ts">
import { hasRequiredModDownloads } from '#shared/required-mods'
import type { RequiredModsDraft, RequiredModsSnapshot } from '#shared/required-mods'
const access = useAdminAccess()
const canEdit = computed(() => access.levelForKey('updates') === 'edit')
const { showToast } = useToast()
const published = ref<RequiredModsSnapshot | null>(null)
const draft = ref<RequiredModsDraft | null>(null)
const loading = ref(true)
const busy = ref(false)
const failure = ref('')
const exclusions = ref<string[]>([])
const input = ref<HTMLInputElement | null>(null)
const labels = { added: '新增', changed: '版本或文件变化', unchanged: '未变化', removed: '已移除' }
const rows = computed(() => (draft.value?.entries || published.value?.entries || []).filter(hasRequiredModDownloads))
const included = computed(() => rows.value.filter(row => row.change !== 'removed' && !exclusions.value.includes(row.key)).length)
function adopt(value: RequiredModsDraft | null) {
  draft.value = value
  exclusions.value = (value?.entries || published.value?.entries || []).filter(row => row.excluded).map(row => row.key)
}
onMounted(async () => {
  try {
    const result = await $fetch<{ published: RequiredModsSnapshot; draft: RequiredModsDraft | null }>('/api/admin/required-mods')
    published.value = result.published; adopt(result.draft)
  } catch (error: any) { failure.value = error?.data?.statusMessage || '必需模组清单加载失败' }
  finally { loading.value = false }
})
async function upload(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  if (file.size > 2 * 1024 * 1024) { failure.value = 'index 文件不能超过 2 MiB'; return }
  busy.value = true; failure.value = ''
  try {
    const body = new FormData(); body.append('file', file)
    adopt(await $fetch<RequiredModsDraft>('/api/admin/required-mods/parse', { method: 'POST', body, timeout: 30 * 60 * 1000 }))
    showToast('解析完成，请确认剔除项后发布', 'success')
  } catch (error: any) { failure.value = error?.data?.statusMessage || '解析失败，请检查 index 和平台连接' }
  finally { busy.value = false; if (input.value) input.value.value = '' }
}
async function publish() {
  if (!draft.value) return
  busy.value = true; failure.value = ''
  try {
    published.value = await $fetch<RequiredModsSnapshot>('/api/admin/required-mods/publish', { method: 'POST', body: { token: draft.value.token, excludedKeys: exclusions.value } })
    adopt(null); showToast('必需模组清单已发布', 'success')
  } catch (error: any) { failure.value = error?.data?.statusMessage || '发布失败' }
  finally { busy.value = false }
}
</script>

<template>
  <section class="card required-mods" aria-labelledby="required-mods-heading">
    <div class="required-header">
      <div><h2 id="required-mods-heading" class="card-title">必需模组检查</h2><p class="muted">仅显示有在线下载地址的模组。上传 index 后勾选剔除项并发布；没有下载条目的项自动忽略。</p></div>
      <md-outlined-button v-if="canEdit" :disabled="busy || loading" @click="input?.click()">{{ busy ? '正在处理…' : '上传 index' }}</md-outlined-button>
      <input ref="input" type="file" accept=".json,application/json" hidden @change="upload" />
    </div>
    <p v-if="loading || busy" role="status" class="muted">{{ loading ? '正在读取清单…' : '正在校验平台文件和 Fabric 元数据，请稍候…' }}</p>
    <p v-if="failure" role="alert" class="failure">{{ failure }}</p>
    <p v-if="!loading" class="muted">{{ draft ? '待发布预览' : published?.revision ? '当前已发布清单' : '尚未发布清单' }} · Minecraft {{ draft?.minecraft || published?.minecraft || '—' }} · {{ included }} 个必需模组</p>
    <div v-if="rows.length" class="table-scroll">
      <table class="data-table">
        <thead><tr><th scope="col">剔除</th><th scope="col">模组名称 / Fabric id</th><th scope="col">作者</th><th scope="col">版本变化</th><th scope="col">状态</th></tr></thead>
        <tbody><tr v-for="row in rows" :key="row.key" :class="{ excluded: exclusions.includes(row.key) }">
          <td><input v-model="exclusions" type="checkbox" :value="row.key" :aria-label="`剔除 ${row.displayName}`" :disabled="!canEdit || !draft || busy || row.change === 'removed'" /></td>
          <td><div class="mod-name"><img v-if="row.icon" :src="row.icon" alt="" width="28" height="28" /><span>{{ row.displayName }}<small>{{ row.name || row.path }}</small></span></div></td>
          <td>{{ row.authors.join('、') || '未知作者' }}</td>
          <td>{{ row.previousVersion && row.previousVersion !== row.version ? `${row.previousVersion} → ` : '' }}{{ row.change === 'removed' ? '已移除' : row.version || '无法解析' }}</td>
          <td><span>{{ labels[row.change] }}</span><p v-if="row.error" class="failure">{{ row.error }}</p></td>
        </tr></tbody>
      </table>
    </div>
    <p v-else-if="!loading" class="muted">上传清单后将在这里显示名称、作者、版本变化和移除项。</p>
    <div v-if="draft && canEdit" class="publish-row"><md-filled-button :disabled="busy" @click="publish">确认剔除并发布（{{ included }} 个）</md-filled-button><span class="muted">发布后客户端下次启动生效；剔除选择按 Fabric id 记忆。</span></div>
  </section>
</template>

<style scoped>
.required-mods { margin-top: 24px; padding: 24px; }
.required-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.muted, small { color: var(--md-sys-color-on-surface-variant); font-size: 13px; line-height: 1.6; }
.failure { color: var(--md-sys-color-error); font-size: 13px; overflow-wrap: anywhere; }
.table-scroll { overflow-x: auto; margin: 20px 0; }
table { width: 100%; border-collapse: collapse; text-align: left; }
th, td { padding: 12px; border-bottom: 1px solid var(--md-sys-color-outline-variant); vertical-align: top; }
th { font-size: 12px; color: var(--md-sys-color-on-surface-variant); white-space: nowrap; }
td { font-size: 14px; overflow-wrap: anywhere; }
.mod-name { display: flex; align-items: center; gap: 10px; min-width: 150px; }
small { display: block; }
.excluded td { color: var(--md-sys-color-on-surface-variant); }
input[type="checkbox"] { width: 20px; height: 20px; accent-color: var(--md-sys-color-primary); }
.publish-row { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
@media (max-width: 640px) { .required-mods { padding: 16px; } .required-header { flex-wrap: wrap; } }
</style>
