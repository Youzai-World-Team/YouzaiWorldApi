export const FEEDBACK_UPLOAD_LIMIT = 64 * 1024 * 1024
export const FEEDBACK_ENVIRONMENT = {
  os: '操作系统', java: 'Java', launcher: '启动器', cpu: '处理器', gpu: '显卡',
  memory: '最大堆内存', minecraft: '游戏版本', core: '模组版本',
}

export interface FeedbackReport {
  username: string
  uuid: string
  online: boolean
  description: string
  notify: boolean
  reason: string
  environment: Record<keyof typeof FEEDBACK_ENVIRONMENT, string>
}

export interface FeedbackSummary {
  ticket: string
  username: string
  created: number
  summary: string
  updates: number
}

export type FeedbackDelivery = 'declined' | 'unavailable' | 'sending' | 'failed' | 'sent'

export interface FeedbackDetail extends FeedbackReport {
  ticket: string
  created: number
  contactable: boolean
  files: { id: number, name: string, size: number, log: boolean }[]
  history: { message: string, created: number, author: string, delivery: FeedbackDelivery }[]
}
