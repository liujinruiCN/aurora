import { useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { nextStarEvents, reconcileSpawn, STAR_CAP, type SpawnFlight } from './star-feed'

/**
 * 折纸星玻璃罐的 R3F 画布层（Plan 4 T5），仅在 WebGL 探测通过后被 lazy 加载，
 * jsdom 测试整体 mock 本模块（真实 three 渲染不可在 jsdom 验证）。
 *
 * 性能约定：星全部在一张 instancedMesh 上；几何/材质 useMemo 创建、卸载时 dispose；
 * 挂载后点数只增不减时会触发「从罐口落入」的补星动画（1.2s，ease-out + 轻微翻转）。
 */

/** 补星下落时长（毫秒） */
export const SPAWN_MS = 1200
/** 里程碑闪光时长（毫秒） */
export const FLASH_MS = 600
/** 罐口高度（世界坐标），补星从这里落入 */
const MOUTH_Y = 1.5

/**
 * 星色 = tokens.css 的 --accent / --accent-2 硬编码值：
 * WebGL 材质颜色只接受数值，运行时读 CSS 变量既贵又依赖样式加载，接受这一处例外。
 */
const STAR_TINTS = ['#8b5cf6', '#6366f1'] as const

export interface Jar3DCanvasProps {
  points: number
  active?: boolean
  /** prefers-reduced-motion：跳过下落动画与呼吸浮动，里程碑灯光保持关闭 */
  reducedMotion?: boolean
}

/** mulberry32：确定性伪随机（同一 seed 每次布局一致，避免每次渲染星星跳位） */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 罐体内部半径（近似内壁收口），保证星堆不穿出玻璃 */
function innerRadiusAt(y: number): number {
  if (y <= 0.75) return 0.72
  const t = Math.min(1, (y - 0.75) / (1.28 - 0.75))
  return 0.72 - t * 0.28
}

interface StarSlot {
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  /** 非均匀缩放：八面体压扁成「折纸星」的纸片感 */
  scale: THREE.Vector3
}

/**
 * 罐内星位（底→顶层序）：漏斗式伪随机填充，索引即「从罐底往上」的入罐顺序，
 * 因此点数增长时新星总是出现在堆顶；索引顺序单调递增 y，天然满足 bottom-up 排序。
 */
function buildStarLayout(): StarSlot[] {
  const rng = mulberry32(0x5eed2026)
  const slots: StarSlot[] = []
  const perLayer = 16
  const bottomY = -0.98
  const layerGap = 0.152
  const starHalf = 0.1
  const euler = new THREE.Euler()

  for (let i = 0; i < STAR_CAP; i++) {
    const layer = Math.floor(i / perLayer)
    const y = bottomY + layer * layerGap + (rng() - 0.5) * 0.03
    const maxRadius = Math.max(0.12, innerRadiusAt(y) - starHalf)
    const angle = rng() * Math.PI * 2
    const radius = Math.sqrt(rng()) * maxRadius
    const position = new THREE.Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius)
    euler.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI)
    const size = 0.85 + rng() * 0.3
    slots.push({
      position,
      quaternion: new THREE.Quaternion().setFromEuler(euler),
      scale: new THREE.Vector3(size, size * 0.55, size)
    })
  }
  return slots
}

interface SceneProps {
  points: number
  reducedMotion: boolean
}

function Scene({ points, reducedMotion }: SceneProps): React.JSX.Element {
  const layout = useMemo(buildStarLayout, [])
  const tints = useMemo(() => STAR_TINTS.map((hex) => new THREE.Color(hex)), [])
  const starGeometry = useMemo(() => new THREE.OctahedronGeometry(0.115, 0), [])
  const starMaterial = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        roughness: 0.55,
        metalness: 0.08,
        emissive: new THREE.Color('#312e81'),
        emissiveIntensity: 0.35
      }),
    []
  )
  // 手动创建的几何/材质不归 R3F 管，卸载时显式释放
  useEffect(
    () => () => {
      starGeometry.dispose()
      starMaterial.dispose()
    },
    [starGeometry, starMaterial]
  )

  const jarProfile = useMemo(
    () => [
      new THREE.Vector2(0, -1.18),
      new THREE.Vector2(0.62, -1.18),
      new THREE.Vector2(0.8, -1.1),
      new THREE.Vector2(0.86, -0.6),
      new THREE.Vector2(0.9, 0.4),
      new THREE.Vector2(0.86, 0.85),
      new THREE.Vector2(0.7, 1.12),
      new THREE.Vector2(0.56, 1.26),
      new THREE.Vector2(0.54, 1.34)
    ],
    []
  )

  const meshRef = useRef<THREE.InstancedMesh>(null)
  const groupRef = useRef<THREE.Group>(null)
  const lightRef = useRef<THREE.PointLight>(null)
  const prevPointsRef = useRef(points)
  /**
   * 在飞补星快照（Plan 5 T7）：每颗星保留自己的 startedAt。
   * 动画未结束就再次刷新点数时，旧星的矩阵不被重写（否则起点跳变 = pop），
   * 只有本次新增的星从罐口开始下落；见 reconcileSpawn。
   */
  const spawnRef = useRef<SpawnFlight[]>([])
  const flashStartsRef = useRef<number[]>([])

  // 复用临时对象，避免每帧/每次点数变化分配
  const scratch = useMemo(
    () => ({
      matrix: new THREE.Matrix4(),
      position: new THREE.Vector3(),
      quaternion: new THREE.Quaternion(),
      spin: new THREE.Quaternion(),
      spinAxis: new THREE.Vector3(0.4, 1, 0.2).normalize()
    }),
    []
  )

  // 点数变化 → 重写实例矩阵（≤200 个，成本可忽略），并启动补星/里程碑事件。
  // 挂载时 prev === points，只铺底不播放下落动画；动画事件全部来自纯函数 nextStarEvents。
  useEffect(() => {
    const mesh = meshRef.current
    if (mesh === null) return

    const prevRaw = prevPointsRef.current
    prevPointsRef.current = points
    const { spawn, milestonesReached } = nextStarEvents(prevRaw, points, STAR_CAP)

    const count = Math.min(points, STAR_CAP)
    const prevCount = Math.min(prevRaw, STAR_CAP)
    mesh.count = count

    const newVisible = Math.max(0, count - prevCount)
    const spawnable = reducedMotion ? 0 : Math.min(spawn, newVisible)
    const firstSpawn = count - spawnable

    // 合并旧的在飞补星：未播完的保留各自 startedAt，只有新增索引从罐口开始下落；
    // reducedMotion 时不播任何补星动画（直接落位）。
    const now = performance.now()
    const { kept, added } = reconcileSpawn(firstSpawn, count, spawnRef.current)
    const flying = reducedMotion
      ? []
      : kept.filter((flight) => now - flight.startedAt < SPAWN_MS)
    const fresh = reducedMotion ? [] : added
    spawnRef.current = [...flying, ...fresh.map((index) => ({ index, startedAt: now }))]
    const keptIndices = new Set(flying.map((flight) => flight.index))
    const freshIndices = new Set(fresh)

    for (let i = 0; i < count; i++) {
      const slot = layout[i]
      if (slot === undefined) break
      // 在飞中的旧星：保留当前矩阵，由 useFrame 按各自起点继续推进（避免刷新时 pop）
      if (keptIndices.has(i)) continue
      if (freshIndices.has(i)) {
        // 新星先放在罐口上方的小半径内，由 useFrame 落到槽位
        const angle = (i / Math.max(count, 1)) * Math.PI * 2
        scratch.position.set(Math.cos(angle) * 0.14, MOUTH_Y, Math.sin(angle) * 0.14)
        scratch.matrix.compose(scratch.position, slot.quaternion, slot.scale)
      } else {
        scratch.matrix.compose(slot.position, slot.quaternion, slot.scale)
      }
      mesh.setMatrixAt(i, scratch.matrix)
      mesh.setColorAt(i, tints[i % tints.length]!)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true

    if (!reducedMotion && milestonesReached.length > 0) {
      flashStartsRef.current = [
        ...flashStartsRef.current,
        ...milestonesReached.map(() => now)
      ].slice(-3)
    }
  }, [points, layout, reducedMotion, tints, scratch])

  useFrame((state) => {
    const mesh = meshRef.current
    if (mesh === null) return
    const now = performance.now()

    // 闲时呼吸浮动：整组星轻微上下（reduced motion 时保持静止）
    if (groupRef.current !== null) {
      groupRef.current.position.y = reducedMotion
        ? 0
        : Math.sin(state.clock.elapsedTime * 1.1) * 0.02
    }

    // 补星：从罐口落向槽位，ease-out + 下落中轻微翻转。
    // 每颗星按自己的 startedAt 推进：刷新中途加入的新星不与旧星共享时间轴。
    const flights = spawnRef.current
    if (flights.length > 0) {
      const remaining: SpawnFlight[] = []
      for (const flight of flights) {
        const index = flight.index
        if (index >= mesh.count) continue // 点数回退后已不可见
        const slot = layout[index]
        if (slot === undefined) continue
        const t = Math.min(1, (now - flight.startedAt) / SPAWN_MS)
        const eased = 1 - Math.pow(1 - t, 3)
        const angle = (index / Math.max(mesh.count, 1)) * Math.PI * 2
        scratch.position.set(Math.cos(angle) * 0.14, MOUTH_Y, Math.sin(angle) * 0.14)
        scratch.position.lerp(slot.position, eased)
        scratch.spin.setFromAxisAngle(scratch.spinAxis, (1 - eased) * Math.PI * 2)
        scratch.quaternion.copy(slot.quaternion).multiply(scratch.spin)
        scratch.matrix.compose(scratch.position, scratch.quaternion, slot.scale)
        mesh.setMatrixAt(index, scratch.matrix)
        if (t < 1) remaining.push(flight)
      }
      mesh.instanceMatrix.needsUpdate = true
      if (remaining.length !== flights.length) spawnRef.current = remaining
    }

    // 里程碑：点光强度脉冲；每个里程碑各贡献一个 0.6s 正弦脉冲
    const light = lightRef.current
    if (light !== null) {
      if (reducedMotion) {
        light.intensity = 0
      } else {
        let intensity = 0
        for (const startedAt of flashStartsRef.current) {
          const remain = FLASH_MS - (now - startedAt)
          if (remain > 0) {
            intensity = Math.max(intensity, Math.sin((1 - remain / FLASH_MS) * Math.PI) * 2.6)
          }
        }
        light.intensity = intensity
      }
    }
  })

  return (
    <>
      <ambientLight intensity={0.5} />
      <directionalLight position={[3.2, 4.5, 4]} intensity={1.2} color="#e6e1ff" />
      <directionalLight position={[-4, 1.5, -3]} intensity={0.4} color="#818cf8" />
      <pointLight
        ref={lightRef}
        position={[0, 1.2, 1.8]}
        intensity={0}
        distance={7}
        decay={2}
        color="#c4b5fd"
      />

      {/* 玻璃罐：Lathe 旋转体（烧杯曲线）+ 物理透射材质 */}
      <mesh>
        <latheGeometry args={[jarProfile, 64]} />
        <meshPhysicalMaterial
          color="#dcd6ff"
          transmission={0.92}
          roughness={0.15}
          thickness={0.4}
          ior={1.4}
          transparent
          clearcoat={0.7}
          clearcoatRoughness={0.18}
        />
      </mesh>

      {/* 罐底内侧微光光环 */}
      <mesh position={[0, -1.08, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.5, 0.84, 48]} />
        <meshBasicMaterial
          color="#8b5cf6"
          transparent
          opacity={0.16}
          side={THREE.DoubleSide}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
        />
      </mesh>

      <group ref={groupRef}>
        <instancedMesh ref={meshRef} args={[starGeometry, starMaterial, STAR_CAP]} frustumCulled={false} />
      </group>
    </>
  )
}

/** 画布入口：dpr 上限 2；active=false 时 frameloop='never' 冻结整帧。 */
export default function Jar3DCanvas({
  points,
  active = true,
  reducedMotion = false
}: Jar3DCanvasProps): React.JSX.Element {
  return (
    <Canvas
      dpr={[1, 2]}
      frameloop={active ? 'always' : 'never'}
      camera={{ fov: 35, position: [0, 0.15, 5.4], near: 0.1, far: 20 }}
      gl={{ antialias: true }}
    >
      <Scene points={points} reducedMotion={reducedMotion} />
    </Canvas>
  )
}
