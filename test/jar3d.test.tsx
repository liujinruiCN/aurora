// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Jar3D } from '../src/renderer/src/components/star-jar/jar3d'

// jsdom 里真实渲染 three 不可行：把 lazy 的 Canvas 层整体换成探针桩，
// 只断言「WebGL 探测 → 选路 → props 透传」的接线，不假装验证 3D 画面。
vi.mock('../src/renderer/src/components/star-jar/jar3d-canvas', () => ({
  default: (props: { points: number; active?: boolean; reducedMotion?: boolean }) => (
    <div
      data-testid="jar3d-canvas"
      data-points={String(props.points)}
      data-active={String(props.active)}
      data-reduced={String(props.reducedMotion)}
    />
  )
}))

const originalGetContext = HTMLCanvasElement.prototype.getContext

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext
  vi.restoreAllMocks()
})

describe('Jar3D（WebGL 探测与降级）', () => {
  it('无 WebGL（getContext 返回 null）：渲染静态玻璃罐降级视图并显示点数', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    render(<Jar3D points={45} />)

    const fallback = screen.getByTestId('jar3d-fallback')
    expect(fallback).toHaveAttribute('data-points', '45')
    expect(fallback).toHaveTextContent('45')
    expect(screen.queryByTestId('jar3d-canvas')).toBeNull()
  })

  it('getContext 抛异常也按不可用处理（降级而非崩溃）', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('boom')
    })
    render(<Jar3D points={7} size="sm" />)

    expect(screen.getByTestId('jar3d-fallback')).toHaveTextContent('7')
    expect(screen.queryByTestId('jar3d-canvas')).toBeNull()
  })

  it('webgl2 不可用但 webgl 可用：仍走 Canvas 层（探测回退链）', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (contextId: string) => (contextId === 'webgl' ? ({} as WebGLRenderingContext) : null)
    )
    render(<Jar3D points={12} />)

    expect(await screen.findByTestId('jar3d-canvas')).toHaveAttribute('data-points', '12')
    expect(screen.queryByTestId('jar3d-fallback')).toBeNull()
  })

  it('WebGL 可用：通过 lazy 边界渲染 jar3d-canvas，并透传 points/active', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({}) as WebGL2RenderingContext
    )
    render(<Jar3D points={120} size="lg" active={false} />)

    const canvas = await screen.findByTestId('jar3d-canvas')
    expect(canvas).toHaveAttribute('data-points', '120')
    expect(canvas).toHaveAttribute('data-active', 'false')
    expect(screen.queryByTestId('jar3d-fallback')).toBeNull()
  })

  it('默认 active=true；prefers-reduced-motion 命中时透传 reducedMotion', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({}) as WebGL2RenderingContext
    )
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes('prefers-reduced-motion'),
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn()
        }) as unknown as MediaQueryList
    )
    render(<Jar3D points={3} />)

    const canvas = await screen.findByTestId('jar3d-canvas')
    expect(canvas).toHaveAttribute('data-active', 'true')
    expect(canvas).toHaveAttribute('data-reduced', 'true')
  })
})
