/**
 * 人类可读体积（设置页缓存行）：MB/GB 两位单位、一位小数（Ruling U3 展示口径）。
 * 与 shared/models.formatBytes（模型卡片、含 KB/B 档）不同——缓存行固定 MB/GB。
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}
