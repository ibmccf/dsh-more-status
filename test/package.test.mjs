import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import test from 'node:test'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

test('manifest declares the bundle, client module, locales, and icon', () => {
  assert.equal(manifest.name, 'dsh-more-status')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.exports['.'], './index.js')
  assert.equal(manifest.exports['./client'], './client.js')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.4 || ^0.4.0-alpha.1')

  for (const relative of [
    manifest.exports['.'],
    manifest.exports['./client'],
    manifest.exports['./icon'],
    manifest.dsh.bundle.patch,
    'projection.js',
    'locale/en.json',
    'locale/zh.json',
    'README.md',
    'LICENSE',
  ]) {
    assert.ok(existsSync(path.join(root, relative)), `missing ${relative}`)
  }
})

test('bundle metadata is localized and describes where the row appears', () => {
  const en = JSON.parse(readFileSync(path.join(root, 'locale/en.json'), 'utf8'))
  const zh = JSON.parse(readFileSync(path.join(root, 'locale/zh.json'), 'utf8'))
  assert.equal(en.meta.title, 'More reply status')
  assert.equal(zh.meta.title, '每轮回复状态')
  assert.match(en.meta.description, /completed turn/)
  assert.match(en.meta.description, /TPS/)
  assert.match(zh.meta.description, /每一轮/)
  assert.match(zh.meta.description, /自动唤醒/)
  assert.match(zh.meta.description, /TPS/)
  assert.equal('detail' in en.meta, false)
  assert.equal('detail' in zh.meta, false)
})

test('icon is self-contained and contains no script or external reference', () => {
  const icon = readFileSync(path.join(root, manifest.exports['./icon']), 'utf8')
  assert.match(icon, /<svg[^>]+width="36"/)
  assert.match(icon, /viewBox="0 0 36 36"/)
  assert.doesNotMatch(icon, /<script|onload=|onclick=|href="|url\(|foreignObject|<image|<style/i)
})

test('bundle patch inserts the package row', () => {
  const patch = readFileSync(path.join(root, manifest.dsh.bundle.patch), 'utf8')
  assert.match(patch, /id:\s*dsh-more-status/)
  assert.match(patch, /name:\s*dsh-more-status/)
})
