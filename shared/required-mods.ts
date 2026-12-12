/** 必需模组的上传预览与公开接口协议，名称始终使用 Fabric id。 */
export interface RequiredModEntry {
  key: string
  name: string
  displayName: string
  version: string
  authors: string[]
  icon: string
  path: string
  filename: string
  downloads: string[]
  hash: string
  hashAlgorithm: 'sha512' | 'sha1'
  fileSize: number
  projectId: string
  error: string
  excluded: boolean
  change: 'added' | 'changed' | 'unchanged' | 'removed'
  previousVersion: string
}
export interface RequiredModsSnapshot {
  revision: string
  minecraft: string
  publishedAt: string
  entries: RequiredModEntry[]
}
export interface RequiredModsDraft extends RequiredModsSnapshot {
  token: string
  baselineRevision: string
}

/** 只有 index 明确提供下载条目的模组才进入后台清单与客户端检查。 */
export function hasRequiredModDownloads(entry: { downloads?: unknown }): boolean {
  return Array.isArray(entry.downloads) && entry.downloads.some(url => typeof url === 'string' && url.trim().length > 0)
}
