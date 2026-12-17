/**
 * 本地媒体文件的自定义协议 URL（主/渲染进程共用）。
 * dev 下页面来自 http 源，file:// 子资源会被 Chromium 拦截；统一经
 * aurora-media://file/<encodeURIComponent(path)> 由主进程 protocol 服务。
 */
export const MEDIA_URL_PREFIX = 'aurora-media://file/'

export function toMediaUrl(filePath: string): string {
  return MEDIA_URL_PREFIX + encodeURIComponent(filePath)
}

export function fromMediaUrl(url: string): string {
  const encoded = url.startsWith(MEDIA_URL_PREFIX) ? url.slice(MEDIA_URL_PREFIX.length) : url
  return decodeURIComponent(encoded)
}
