import { execFileSync } from 'node:child_process'
import { copyFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The regular desktop build remains usable without Rust. Shipping Windows packages
// and developers who opt into the live source must build the matching N-API binary.
export function buildCanvasWindow() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Canvas window capture requires Windows x64')
  const cwd = fileURLToPath(new URL('../native/canvas-window/', import.meta.url))
  const env = { ...process.env, CARGO_TARGET_DIR: join(cwd, 'target') }
  const args = ['rustc', '--release', '--locked', '--lib']
  const rustc = (...args) => execFileSync('rustc', args, { cwd, encoding: 'utf8' }).trim()
  if (rustc('-Vv').includes('host: x86_64-pc-windows-gnu')) {
    const dir = join(rustc('--print', 'sysroot'), 'lib/rustlib/x86_64-pc-windows-gnu/bin/self-contained')
    env.PATH = dir + delimiter + process.env.PATH
    // GNU ld produced a DLL with ERROR_DLL_INIT_FAILED on the self-contained toolchain.
    args.push('--', '-C', 'linker=rust-lld', '-C', 'linker-flavor=ld.lld')
  }
  execFileSync('cargo', args, { cwd, env, stdio: 'inherit' })
  const dest = join(cwd, 'canvas-window.node')
  copyFileSync(join(env.CARGO_TARGET_DIR, 'release/pi_canvas_window.dll'), dest)
  const addon = createRequire(import.meta.url)(dest)
  if (typeof addon.start !== 'function' || typeof addon.startTask !== 'function' || typeof addon.windows !== 'function') throw new Error('Invalid capture module')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildCanvasWindow()
