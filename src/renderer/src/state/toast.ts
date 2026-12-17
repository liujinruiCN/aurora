import { create } from 'zustand'

/**
 * 全局轻提示（Plan 4 T6 / Ruling R5）：TTS 降级等需要跨页面可见的一次性提示。
 * 与 recognize store 的页面内 toast 不同，本 store 由 App 根部渲染（AppToast），
 * 导航到提词器后仍然可见，自动淡出（4s）或点击关闭。
 */
interface ToastState {
  message: string | null
  show(message: string): void
  dismiss(): void
}

export const useToastStore = create<ToastState>((set) => ({
  message: null,
  show: (message) => set({ message }),
  dismiss: () => set({ message: null })
}))
