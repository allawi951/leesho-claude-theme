import { expect, mock, test } from 'claude-code/testing'
import { DAMMAM, clock, prayerDay } from '../hooks/prayer'
import type { On } from 'claude-code'
import { isNewerReading, limitViews, limitsBand } from '../hooks/register'

// The engine's state, in memory: what the mod's atoms read and write.
function memoryState(on: On) {
  const rows = new Map<string, { value: unknown; version: number }>()
  on('state.get', (_, e) => ({ value: rows.get(`${e.plugin}/${e.key}`) ?? { value: undefined, version: 0 } }))
  on('state.set', (_, e) => {
    const k = `${e.plugin}/${e.key}`
    const version = (rows.get(k)?.version ?? 0) + 1
    rows.set(k, { value: e.value, version })

    return { value: { isSet: true, version } }
  })
}

const BACKDROP = {
  plugin: 'leesho-theme',
  component: 'Backdrop',
  requestId: 'backdrop',
  surface: 'desktop',
  props: { scene: 'leesho-classroom', plugin: 'leesho-theme', glass: false },
} as const

async function alt($: any): Promise<string | undefined> {
  const ui = await $.ui.mount(BACKDROP)
  const svg = await ui.find({ type: 'Svg' })
  await ui.unmount()

  return svg?.props?.alt
}

test('a failed tool makes Leesho facepalm, then he goes back to work', async ($, on) => {
  memoryState(on)
  mock.store(on)
  const clock = mock.clock(on)
  on('tool.call', () => ({ result: { error: 'boom' }, isError: true }))

  await $.tool.call({ tool: 'Bash', command: 'false' })
  expect(await alt($)).toMatch(/facepalm/)

  await clock.advance(3600)
  expect(await alt($)).toMatch(/chalkboard/)
})

test('a good tool call returns Leesho from writing to working', async ($, on) => {
  memoryState(on)
  mock.store(on)
  mock.clock(on)
  on('tool.call', () => ({ result: { stdout: 'ok' } }))

  await $.tool.call({ tool: 'Bash', command: 'true' })
  expect(await alt($)).toMatch(/chalkboard/)
})

test('each reply sits on a glass box on desktop', async ($, on) => {
  memoryState(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>reply text</Text>
  })
  const ui = await $.ui.mount({
    plugin: 'leesho-theme',
    component: 'AssistantMessage',
    requestId: 'm1',
    surface: 'desktop',
    props: { text: 'reply text', isFirstOfReply: true },
  } as any)
  const box = await ui.find({ type: 'Box' })
  expect(box?.props?.backgroundColor).toMatch(/rgba\(250, 244, 230, 0\.82\)/)
  expect((await ui.find({ type: 'Text', text: /reply text/ }))?.text).toBe('reply text')
  await ui.unmount()
})

test('Hadi times for Dammam match the printed calendar (23 Nov 2026)', () => {
  const got = prayerDay({ year: 2026, month: 11, day: 23 }, DAMMAM, 'hadi').map(l => `${l.id} ${clock(l.minutes)}`)
  expect(got).toEqual([
    'imsak 04:34',
    'fajr 04:44',
    'sunrise 06:04',
    'dhuhr 11:26',
    'sunset 04:48',
    'maghrib 05:03',
    'midnight 10:46',
  ])
})

test('/leesho alerts keeps only the prayers the calendar has', async ($, on) => {
  memoryState(on)
  mock.store(on)
  mock.clock(on, { now: Date.UTC(2026, 10, 23, 9, 0) })
  on('ui.notify', () => ({ value: { isSent: true, channel: 'client' } }))
  on('ui.cancelNotify', () => ({ value: { isSent: true } }))
  await $.command.run({ command: 'leesho', args: 'calendar hadi' } as any)
  const out = await $.command.run({ command: 'leesho', args: 'alerts fajr,asr,maghrib' } as any)
  expect((out as any).text).toMatch(/^Alerts: fajr, maghrib\./)
})

async function startAndAsk($: any, on: On, store?: Record<string, unknown>): Promise<string> {
  memoryState(on)
  mock.store(on, store)
  mock.clock(on, { now: Date.UTC(2026, 10, 23, 9, 0) })
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('ui.notify', () => ({ value: { isSent: true, channel: 'client' } }))
  on('ui.cancelNotify', () => ({ value: { isSent: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('command.register', (_, e) => ({ value: { command: (e as any).name } }))
  on('ui.toast', () => ({ value: undefined }))
  await $.session.start({ surface: 'terminal', cwd: 'C:/' } as any).catch(() => undefined)
  const out = await $.command.run({ command: 'leesho', args: '' } as any)

  return (out as any).text as string
}

test('a fresh install takes the city and calendar chosen at install', { options: { city: 'riyadh', calendar: 'ummalqura', alerts: 'none' } }, async ($, on) => {
  const text = await startAndAsk($, on)
  expect(text).toMatch(/تقويم أم القرى — الرياض/)
  expect(text).toMatch(/Alerts: none/)
})

test('a fresh install defaults to Umm al-Qura in Makkah with every alert', async ($, on) => {
  const text = await startAndAsk($, on)
  expect(text).toMatch(/تقويم أم القرى — مكة المكرمة/)
  expect(text).toMatch(/Alerts: fajr, dhuhr, asr, maghrib, isha/)
})

test('an install from before the options keeps its own Hadi settings in Dammam', async ($, on) => {
  const text = await startAndAsk($, on, {
    'prayer-settings': { calendar: 'hadi', alerts: ['fajr', 'dhuhr', 'maghrib'], hijriOffset: -1 },
  })
  expect(text).toMatch(/تقويم الهادي — الدمام/)
  expect(text).toMatch(/Alerts: fajr, dhuhr, maghrib/)
})

test('the limits band shows each window against its pace, and when it resets', () => {
  const now = Date.parse('2026-11-28T10:00:00Z')
  const views = limitViews(
    {
      // 5-hour: 2h10m left of 5h, so 56.7% of the time gone; 6% used is on pace.
      five_hour: { percent: 6, resetsAt: '2026-11-28T12:10:00Z', at: now },
      // Weekly: 2d18h left of 7d, so 60.7% gone; 46% used is on pace too.
      seven_day: { percent: 46, resetsAt: '2026-12-01T04:00:00Z', at: now - 20 * 60000 },
    },
    now,
  )
  expect(views.map(v => Math.round(v.pace!))).toEqual([57, 61])
  expect(views[1]!.isStale).toBe(true)
  const band = limitsBand(views)!
  expect(band.source).toContain('يتجدد بعد 2ي 18س')
  expect(band.source).toContain('المتوقع 61% · على المعدل')
  expect(band.alt).toContain('الحد الأسبوعي ~46%')

  // Ahead of pace: 80% used a fifth of the way in fills before the reset.
  const ahead = limitViews({ five_hour: { percent: 80, resetsAt: '2026-11-28T14:00:00Z', at: now } }, now)
  expect(limitsBand(ahead)!.source).toContain('يخلص بعد ~15د')
  expect(limitViews({ five_hour: { percent: 50, resetsAt: '2026-11-28T09:00:00Z', at: now } }, now)).toEqual([])
})
test('a fresh reading replaces a higher one in the same window, as after a plan upgrade', () => {
  const at = Date.UTC(2026, 11, 2, 16)
  const resetsAt = '2026-12-08T14:00:00.000Z'
  const old = { percent: 65, resetsAt, at: at - 3600000 }
  // A session's first figures may be an old reply's: they only raise.
  expect(isNewerReading(old, { percentUsed: 3, resetsAt }, at, false)).toBe(false)
  expect(isNewerReading(old, { percentUsed: 66, resetsAt }, at, false)).toBe(true)
  // A reply just in that moved the figures: the account's share now.
  expect(isNewerReading(old, { percentUsed: 3, resetsAt }, at, true)).toBe(true)
  expect(isNewerReading(undefined, { percentUsed: 3, resetsAt }, at, false)).toBe(true)
})
