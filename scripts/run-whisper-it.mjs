/**
 * 运行 whisper-cli 真实集成测试（CPU 密集，默认 `npm test` 中 skip）。
 * 置 AURORA_RUN_WHISPER_IT=1 解锁 test/whisper-provider.test.ts 的 real-run describe；
 * 缺少 whisper 资产时测试内部仍会跳过。
 */
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'

execFileSync(npx, ['vitest', 'run', 'test/whisper-provider.test.ts', '--testTimeout=120000'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, AURORA_RUN_WHISPER_IT: '1' },
  // Windows 下 .cmd 需经 shell 启动（Node 对 CVE-2024-27980 的修复禁止直接 execFile .cmd）
  shell: process.platform === 'win32'
})
