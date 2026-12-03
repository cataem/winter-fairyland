import { expect, test } from 'claude-code/testing'

// Each hook here stands for the engine beneath the mod, and records what the
// mod asked of it.
function engine(on: Parameters<Parameters<typeof test>[1]>[1], surfaces: readonly string[]) {
  const seen = { status: [] as (string | undefined)[], commands: [] as string[], themes: 0 }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.surfaces', () => ({ value: surfaces as never }))
  on('theme.set', () => {
    seen.themes++
    return { value: { isDrawn: false, reason: 'no client draws themes' } }
  })
  on('command.register', (_, e) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.status', (_, e) => {
    seen.status.push(e as never)
    return { value: undefined as never }
  })
  return seen
}

test('a terminal session gets no status line, command or log', async ($, on) => {
  const seen = engine(on, ['terminal'])

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(seen.themes).toBe(1)
  expect(seen.commands).toEqual([])
  expect(seen.status).toEqual([])
})

test('a desktop session gets /snow and the status line', async ($, on) => {
  const seen = engine(on, ['desktop'])

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  expect(seen.commands).toEqual(['snow'])
  expect(seen.status.length).toBeGreaterThan(0)
})
