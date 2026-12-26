import { getStatusSnapshot } from '../../utils/status'

export default defineTask({
  meta: {
    name: 'status:archive',
    description: '从状态 Worker 同步监控样本到 API 服务端数据库',
  },
  async run() {
    const snapshot = await getStatusSnapshot()
    if (Object.keys(snapshot.errors).length) {
      console.warn('[status:archive] 状态同步存在异常', {
        node: snapshot.node?.status, minecraft: snapshot.minecraft?.status, errors: snapshot.errors,
      })
    }
    return {
      result: snapshot.stale ? 'stale' : Object.keys(snapshot.errors).length ? 'partial' : 'ok',
      generatedAt: snapshot.generatedAt,
    }
  },
})
