import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Card } from '../../../components/ui/card'
import { Jar3D } from '../../../components/star-jar/jar3d'

/** 窗口是否可见（Electron 最小化/切走时冻结 3D 帧循环） */
function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden')
  useEffect(() => {
    const onChange = (): void => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])
  return visible
}

/**
 * 仪表盘小星罐卡（Plan 4 T5）：2D 占位升级为 3D 折纸星玻璃罐（small）；
 * 无 WebGL 的环境自动降级为静态玻璃罐 + 点数，data-points 保持给测试与调试用。
 */
export function StarJar({ points }: { points: number }): React.JSX.Element {
  const { t } = useTranslation()
  const routeVisible = useDocumentVisible()
  return (
    <Card className="relative overflow-hidden p-4" data-testid="star-jar" data-points={points}>
      <h3 className="text-sm font-semibold">{t('dashboard.sectionStarJar')}</h3>
      <div className="mt-3">
        <Jar3D points={points} size="sm" active={routeVisible} />
      </div>
      <p className="mt-3 text-center text-[11px] leading-relaxed text-faint">{t('dashboard.starJarHint')}</p>
    </Card>
  )
}
