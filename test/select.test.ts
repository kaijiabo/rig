import { expect, test } from 'bun:test'
import { RateLimitError, type SandboxInfo } from 'e2b'
import { parseArgs } from '../src/args'
import { forEachBox, lastUsed, leftForADay, MOST_NAMED, parseAge, refuseWithoutPerson } from '../src/select'

const box = (id: string, state: 'running' | 'paused' = 'paused', endAt = new Date()) =>
  ({ sandboxId: id, state, endAt, metadata: {} }) as unknown as SandboxInfo

test('reads ages in minutes, hours and days', () => {
  expect(parseAge('30m')).toBe(30 * 60_000)
  expect(parseAge('12h')).toBe(12 * 3_600_000)
  expect(parseAge('7d')).toBe(7 * 86_400_000)
  expect(() => parseAge('7 days')).toThrow()
})

test('a paused box was last used one idle window before it paused', () => {
  const pausedAt = new Date('2026-09-01T12:15:00Z')
  expect(lastUsed(box('a', 'paused', pausedAt)).toISOString()).toBe('2026-09-01T12:00:00.000Z')
  expect(Date.now() - lastUsed(box('b', 'running')).getTime()).toBeLessThan(1000)
})

test('acts on thousands of boxes, a few at a time', async () => {
  const boxes = Array.from({ length: 2000 }, (_, i) => box(`b${i}`))
  let inFlight = 0
  let peak = 0
  const seen = new Set<string>()
  const result = await forEachBox(boxes, 'test', async (id) => {
    peak = Math.max(peak, ++inFlight)
    await Bun.sleep(0)
    seen.add(id)
    inFlight--
  })
  expect(result).toEqual({ done: 2000, failed: 0 })
  expect(seen.size).toBe(2000)
  expect(peak).toBeLessThanOrEqual(8)
})

test('retries rate limits, and one failure never stops the rest', async () => {
  const boxes = [box('flaky'), box('broken'), box('fine')]
  let flakyCalls = 0
  const result = await forEachBox(boxes, 'test', async (id) => {
    if (id === 'flaky' && ++flakyCalls < 2) throw new RateLimitError('429')
    if (id === 'broken') throw new Error('boom')
  })
  expect(flakyCalls).toBe(2)
  expect(result).toEqual({ done: 2, failed: 1 })
})

test('without a person at the terminal a filter changes nothing, and boxes are named a few at a time', () => {
  for (const line of ['--here', '--all', '--repo acme/web', '--branch fix', '--state paused', '--older-than 30d', '--here --branch fix']) {
    for (const verb of ['kill', 'pause']) {
      const a = parseArgs([verb, ...line.split(' ')])
      expect(() => refuseWithoutPerson(verb, a, false)).toThrow('needs a person at the terminal')
      expect(() => refuseWithoutPerson(verb, a, true)).not.toThrow()
    }
  }
  expect(() => refuseWithoutPerson('kill', parseArgs(['kill', 'mine-1', 'mine-2']), false)).not.toThrow()
  expect(() => refuseWithoutPerson('kill', parseArgs(['kill']), false)).not.toThrow()
  const many = Array.from({ length: MOST_NAMED + 1 }, (_, i) => `box-${i}`)
  expect(() => refuseWithoutPerson('kill', parseArgs(['kill', ...many]), false)).toThrow('at most 10')
  expect(() => refuseWithoutPerson('kill', parseArgs(['kill', ...many]), true)).not.toThrow()
})

test('for an agent, prune leaves running boxes and those of the last day alone', () => {
  const now = Date.parse('2026-12-27T15:26:00Z'), ago = (hours: number) => new Date(now - hours * 3_600_000)
  const boxes = [box('running', 'running'), box('an hour ago', 'paused', ago(1)), box('two days ago', 'paused', ago(48))]
  expect(leftForADay(boxes, now).map((b) => b.sandboxId)).toEqual(['two days ago'])
})
