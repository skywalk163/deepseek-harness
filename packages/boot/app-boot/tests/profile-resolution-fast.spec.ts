import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  createHelpRuntimeResolution,
  createRuntimeResolution,
  initProfile,
  loadProfileDirectory,
} from '../src/index.ts'
import { installRuntimeInterception } from '../src/profile-resolution/resolver.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function rootDir(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function packageAt(dir: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): void {
  writeFile(join(dir, 'package.json'), JSON.stringify(manifest))
  for (const [name, content] of Object.entries(files)) writeFile(join(dir, name), content)
}

describe('installation scope cache', () => {
  it('reuses the persisted installation scope and invalidates on manifest or install changes', async () => {
    const root = rootDir('dsh-resolution-cache-')
    const installDir = join(root, 'install')
    const anchor = join(installDir, 'package.json')
    const home = join(root, 'home')
    mkdirSync(home)
    packageAt(installDir, { name: 'cache-app', version: '1.0.0', dependencies: { dep: '1.0.0' } })
    packageAt(join(installDir, 'node_modules', 'dep'), { name: 'dep', version: '1.0.0' })

    const first = await createRuntimeResolution({ installAnchor: anchor, home })
    expect(first.entries.map(entry => entry.name)).toEqual(['cache-app', 'dep'])
    const cacheDir = join(home, 'cache', 'runtime-resolution')
    const cacheFiles = readdirSync(cacheDir)
    expect(cacheFiles).toHaveLength(1)
    expect(cacheFiles[0]).toMatch(/\.json$/u)

    // A version without a declared package version survives the cache round trip.
    packageAt(join(installDir, 'node_modules', 'dep'), { name: 'dep' })
    writeFile(anchor, JSON.stringify({ name: 'cache-app', version: '1.0.0', dependencies: { dep: '1.0.0', extra: '1.0.0' } }))
    packageAt(join(installDir, 'node_modules', 'extra'), { name: 'extra', version: '2.0.0' })
    const updated = await createRuntimeResolution({ installAnchor: anchor, home })
    expect(updated.entries.map(entry => entry.name)).toEqual(['cache-app', 'dep', 'extra'])
    expect(updated.entries.find(entry => entry.name === 'dep')?.version).toBeUndefined()
    const currentCachePath = join(cacheDir, readdirSync(cacheDir).filter(name => name.endsWith('.json'))
      .find(name => readFileSync(join(cacheDir, name), 'utf8').includes('"extra"'))!)

    // A corrupt cache file is ignored and rewritten rather than failing resolution.
    writeFileSync(currentCachePath, '{not json')
    await expect(createRuntimeResolution({ installAnchor: anchor, home })).resolves.toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ name: 'extra' })]),
    })
    expect(JSON.parse(readFileSync(currentCachePath, 'utf8'))).toMatchObject({ format: 1 })

    // A shape-mismatched or duplicate cache payload also falls back to recomputation.
    writeFileSync(currentCachePath, JSON.stringify({ format: 1, key: 'wrong', packages: [] }))
    expect((await createRuntimeResolution({ installAnchor: anchor, home })).entries.some(entry => entry.name === 'extra')).toBe(true)
    const currentKey = JSON.parse(readFileSync(currentCachePath, 'utf8')).key as string
    writeFileSync(currentCachePath, JSON.stringify({
      format: 1,
      key: currentKey,
      packages: [{ name: 'duplicate', packageDir: '/a', declarer: '/a/package.json', version: null },
        { name: 'duplicate', packageDir: '/b', declarer: '/b/package.json', version: null }],
    }))
    expect((await createRuntimeResolution({ installAnchor: anchor, home })).entries.some(entry => entry.name === 'extra')).toBe(true)
  })

  it('still resolves when the cache directory cannot be written', async () => {
    const root = rootDir('dsh-resolution-cache-error-')
    const installDir = join(root, 'install')
    const anchor = join(installDir, 'package.json')
    const home = join(root, 'home')
    mkdirSync(home)
    writeFile(join(home, 'cache'), 'not a directory')
    packageAt(installDir, { name: 'cache-error-app', version: '1.0.0' })
    await expect(createRuntimeResolution({ installAnchor: anchor, home })).resolves.toMatchObject({
      entries: [expect.objectContaining({ name: 'cache-error-app' })],
    })
  })
})

describe('createHelpRuntimeResolution', () => {
  it('lazily resolves installation packages through the runtime resolver', async () => {
    const root = rootDir('dsh-help-resolution-')
    const installDir = join(root, 'install')
    const anchor = join(installDir, 'package.json')
    const home = join(root, 'home')
    mkdirSync(home)
    packageAt(installDir, { name: 'help-app', version: '1.0.0' })
    packageAt(join(installDir, 'node_modules', 'lazy-pkg'), {
      name: 'lazy-pkg', version: '1.0.0', main: './index.cjs',
    }, { 'index.cjs': 'module.exports = {}\n' })
    const profileDir = join(home, 'profiles', 'test')
    initProfile(profileDir, [])
    const profile = loadProfileDirectory('dsh', profileDir, anchor)
    const resolution = await createHelpRuntimeResolution({ installAnchor: anchor, profile, home })
    expect(resolution.entries).toEqual([])
    expect(Object.keys(resolution)).not.toContain('resolveInstallationEntry')
    expect(resolution.resolveInstallationEntry?.('missing-pkg')).toBeUndefined()

    const registration = installRuntimeInterception(resolution)
    try {
      const caller = join(profileDir, 'caller.cjs')
      expect(createRequire(caller).resolve('lazy-pkg')).toBe(join(installDir, 'node_modules', 'lazy-pkg', 'index.cjs'))
      expect(createRequire(caller).resolve('lazy-pkg')).toBe(join(installDir, 'node_modules', 'lazy-pkg', 'index.cjs'))
    } finally {
      registration.dispose()
    }
  })

  it('handles no profile and unreadable lazy package manifests', async () => {
    const root = rootDir('dsh-help-resolution-plain-')
    const installDir = join(root, 'install')
    const anchor = join(installDir, 'package.json')
    const home = join(root, 'home')
    mkdirSync(home)
    packageAt(installDir, { name: 'help-plain-app', version: '1.0.0' })
    writeFile(join(installDir, 'node_modules', 'broken-pkg', 'package.json'), '{not json')
    const resolution = await createHelpRuntimeResolution({ installAnchor: anchor, home })
    expect(resolution.entries).toEqual([])
    expect(resolution.localPackageNames).toEqual([])
    expect(resolution.linkedRoots).toEqual([])
    expect(resolution.resolveInstallationEntry?.('broken-pkg')).toBeUndefined()
  })
})
