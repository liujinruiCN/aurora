// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/renderer/src/lib/i18n'
import { CalibrationBar } from '../src/renderer/src/components/teleprompter/calibration-bar'

beforeAll(() => { initI18n('zh-CN') })

describe('CalibrationBar', () => {
  it('数字输入更新偏移并支持重置', async () => {
    const onChange = vi.fn()
    render(<CalibrationBar offsetMs={100} onChange={onChange} />)
    const input = screen.getByTestId('cal-input')
    await userEvent.clear(input)
    await userEvent.type(input, '250')
    expect(onChange).toHaveBeenLastCalledWith(250)
    await userEvent.click(screen.getByTestId('cal-reset'))
    expect(onChange).toHaveBeenLastCalledWith(0)
  })
})
