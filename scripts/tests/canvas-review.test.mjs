// Opt-in: point PI_TEST_REVIEW_DIR at isolated copies, never at the working project.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import fc from 'fast-check'

const dir = process.env.PI_TEST_REVIEW_DIR
const report = dir && join(dir, 'jlc', 'review.json')
const assembly = dir && join(dir, 'cad', 'report.json')

function exportSnapshot(kind, input, out) {
  const result = spawnSync('uv', ['run', 'scripts/canvas-review.py', kind, input, '-o', out], { timeout: 90000 })
  assert.ifError(result.error)
  if (result.status !== 0) return null
  return JSON.parse(readFileSync(out, 'utf8').split('\n')[1])
}

test('LCEDA export: validate both phases and withhold ambiguous or mismatched links', {
  skip: !report || !existsSync(report),
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-review-report-'))
  try {
    const input = join(root, 'review.json'), out = join(root, 'board.pi-review')
    const native = JSON.parse(readFileSync(report, 'utf8'))
    const run = edit => {
      const data = structuredClone(native)
      edit?.(data, Object.values(data.reopened.pcb.components))
      writeFileSync(input, JSON.stringify(data))
      const views = exportSnapshot('lceda', input, out)
      return views && views[0].targets.filter(t => t.key.startsWith('component:')).length
    }
    const count = run()
    assert.ok(count >= 2)
    const original = readFileSync(out)
    // Every verified component retains even its unconnected pins. Only real copper gets a link.
    const [pcb, index] = JSON.parse(original.toString('utf8').split('\n')[1])
    const keys = new Set(pcb.targets.map(t => t.key))
    const placements = Object.values(native.reopened.pcb.components)
    for (const row of index.rows.filter(r => r.key.startsWith('component:'))) {
      const part = placements.find(c => 'component:' + c.props['Unique ID'] === row.key)
      const pins = Object.values(part.pinInfoMap)
      assert.equal(row.links.length, pins.length)
      for (const pin of pins) {
        const label = String(pin.number) + ': ' + (pin.net || '—')
        const link = row.links.find(l => l.label === label)
        assert.ok(link && link.key === (keys.has('net:' + pin.net) ? 'net:' + pin.net : undefined))
      }
    }
    for (const edit of [
      d => { d.reopened.pcb.projectId += '-other' },
      d => { d.committed.schPassed = false },
      d => { d.reopened.check.state = 'failed' },
      d => { d.reopened.copper.shift() },
      d => { d.committed.geometry.components[0][2] += 200 },
      d => { d.committed.geometry.vias.pop() },
      d => { d.reopened.geometry.lines[0][0] += '-other' },
      d => { d.committed.filled = null },
      (_, [a]) => { a.pinInfoMap.repeated = Object.values(a.pinInfoMap)[0] },
    ]) {
      assert.equal(run(edit), null)
      assert.ok(readFileSync(out).equals(original), 'Failed export must not alter the last good snapshot')
    }
    assert.equal(run((_, [a, b]) => { a.props['Unique ID'] = b.props['Unique ID'] }), count - 2)
    // Only numeric positions go into the counterexample, never a private project ID or net name.
    const verified = index.rows.filter(r => r.key.startsWith('component:'))
    fc.assert(fc.property(fc.constantFrom('committed', 'reopened'), fc.constantFrom('sch', 'pcb'),
      fc.integer({ max: verified.length - 1, min: 0 }), fc.nat(), (phase, side, i, j) => {
        const key = verified[i].key
        assert.equal(run(d => {
          const matches = Object.values(d[phase][side].components).filter(c => c.props['Convert to PCB'] !== 'no')
          const pins = Object.values(matches.find(c => 'component:' + c.props['Unique ID'] === key).pinInfoMap)
          pins[j % pins.length].net += '-other'
        }), count - 1)
        const [changed] = JSON.parse(readFileSync(out, 'utf8').split('\n')[1])
        assert.ok(!changed.targets.some(t => t.key === key))
      }), { seed: 0x5702, numRuns: 12, examples: [['committed', 'pcb', 0, 0], ['reopened', 'pcb', 0, 0]] })
    assert.equal(run(d => { d.committed.geometry.lines.reverse(); d.committed.geometry.lines[0][2] += 0.00003 }), count)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('CAD export: distinguish a reported check failure from an inconsistent summary or missing mesh', {
  skip: !assembly || !existsSync(assembly),
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-review-model-'))
  try {
    cpSync(join(dir, 'cad', 'parts'), join(root, 'parts'), { recursive: true })
    const native = JSON.parse(readFileSync(assembly, 'utf8'))
    const names = Object.keys(native.parts)
    assert.ok(names.length >= 2 && native.ok)
    const input = join(root, 'report.json'), out = join(root, 'model.pi-review')
    const run = edit => {
      const data = structuredClone(native)
      edit?.(data, data.parts[names[0]])
      writeFileSync(input, JSON.stringify(data))
      return exportSnapshot('cad', input, out)
    }
    assert.equal(run()?.[0].parts.length, names.length)
    const pair = { pair: names.slice(0, 2), volume_mm3: null }
    for (const edit of [
      (_, p) => { p.is_valid = false },
      (_, p) => { p.stl = 'missing.stl' },
      (_, p) => { p.bbox_mm.size[0] += 1 },
      d => { d.interferences.push(pair) },
      d => { d.ok = false; d.interferences.push({ ...pair, pair: [names[0], 'missing'] }) },
    ]) assert.ok(run(edit) === null)
    const part = fc.integer({ min: 0, max: names.length - 1 })
    fc.assert(fc.property(part, fc.integer({ min: 1, max: names.length - 1 }), (i, step) => {
      const clash = [names[i], names[(i + step) % names.length]]
      const [, table] = run(d => { d.ok = false; d.interferences.push({ ...pair, pair: clash }) })
      assert.doesNotMatch(table.notice, /OK/)
      for (const row of table.rows) assert.equal(row.values.at(-1).includes('check failed'), clash.includes(row.values[0]))
      assert.equal(table.rows.filter(r => r.values.at(-1).includes('check failed')).length, 2)
    }), { seed: 0x5702, numRuns: 6, examples: [[0, 1]] })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('KiCad export: identical inputs produce identical bytes and retain verified links', {
  skip: !dir || !existsSync(join(dir, 'ki')),
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-review-kicad-'))
  try {
    const folder = join(dir, 'ki'), out = join(root, 'kicad.pi-review')
    const input = join(folder, readdirSync(folder).find(f => f.endsWith('.kicad_sch')))
    const views = exportSnapshot('kicad', input, out)
    assert.ok(views)
    const [sch, pcb, bom] = views
    assert.ok(pcb.targets.length > 0 && pcb.targets.every(t => sch.targets.some(s => s.key === t.key) &&
      bom.rows.some(r => r.key === t.key && r.values[3] === '↔')))
    const bytes = readFileSync(out)
    assert.ok(exportSnapshot('kicad', input, out))
    assert.ok(readFileSync(out).equals(bytes))
  } finally { rmSync(root, { recursive: true, force: true }) }
})
