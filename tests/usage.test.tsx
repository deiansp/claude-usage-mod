import { expect, test } from 'claude-code/testing'

import { accountKeyOf, accountOf, appOf, homeFrom, REPORT_RETRY_MS, planOf, systemOf, holds, isOn, alertEnvelope, alertOf, contextFill, contextSize, decide, discoverDelayMs, DISCOVER_JITTER_MS, formatCache, FRESH_MS, isSpendOnly, monthBefore, nextMonthStartUtc, nextThursday13, periodPassed, spendPercent, storeKeys, formatAge, formatCountdown, formatLine, LOGS_CLEANED_KEY, logDirFrom, logPath, oldLogDays, tickPath, nextPause, parseLimits, parseRequests, PAUSE_MAX_MS, PAUSE_MIN_MS, rateHeaders, REPORT_EVERY_MS, REQUESTS_KEYS, REQUESTS_RETRY_MS } from '../hooks/register'

const REPLY = JSON.stringify({
  five_hour: null,
  seven_day: { utilization: 73.0, resets_at: '2026-12-03T10:59:59Z' },
  seven_day_opus: null,
  limits: [
    { kind: 'weekly_all', percent: 73, resets_at: '2026-12-03T10:59:59Z', scope: null },
    { kind: 'weekly_scoped', percent: 94, resets_at: '2026-12-03T10:59:59Z', scope: { model: { id: null, display_name: 'Fable' }, surface: null } },
  ],
})

test('reads weekly and Fable from the usage reply', async () => {
  const l = parseLimits(REPLY)
  expect(l.weekly).toBe(73)
  expect(l.fable).toBe(94)
  const now = Date.parse('2026-12-02T05:36:59Z')
  expect(formatLine(l, 41, now)).toBe('◩41% ┆ Week: 73% · Fab 94% · ◷82.5% · ↺1d5h23m')
})

test('shows a loading mark before any reading', async () => {
  expect(formatLine(null, null)).toBe('◩– ┆ …')
})

test('falls back to seven_day when limits[] is missing', async () => {
  const l = parseLimits(JSON.stringify({ seven_day: { utilization: 12 } }))
  expect(l.weekly).toBe(12)
  expect(l.fable).toBe(undefined)
})

test('countdown formats and hides when past', async () => {
  const now = Date.parse('2026-12-03T10:00:00Z')
  expect(formatCountdown('2026-12-03T10:59:59Z', now)).toBe('59m')
  expect(formatCountdown('2026-12-03T12:05:00Z', now)).toBe('2h5m')
  expect(formatCountdown('2026-12-03T09:00:00Z', now)).toBe(undefined)
})

test('countdown shows weeks from 7 days on', async () => {
  const now = Date.parse('2026-12-08T00:00:00Z')
  expect(formatCountdown('2026-12-14T23:59:00Z', now)).toBe('6d23h59m')
  expect(formatCountdown('2026-12-15T00:00:00Z', now)).toBe('1w0d0h0m')
  expect(formatCountdown('2026-12-31T23:19:00Z', now)).toBe('3w2d23h19m')
})

test('log folder sits under ~/.claude for the installed and the dev copy', async () => {
  expect(logDirFrom('/Users/x/.claude/plugins/cache/some-marketplace/usage/0.2.0')).toBe('/Users/x/.claude/usage-log')
  expect(logDirFrom('/home/x/.claude/dev-mods/abc/usage')).toBe('/home/x/.claude/usage-log')
  expect(logDirFrom('/Users/x/code/mods/usage')).toBe('/Users/x/.claude/usage-log')
  expect(logDirFrom('/opt/usage')).toBe('/opt/usage/usage-log')
})

test('log folder on Windows: under the home .claude, with backslashes, not in the plugin cache', async () => {
  expect(logDirFrom('C:\\Users\\x\\.claude\\plugins\\cache\\claude-usage-mod\\usage\\0.16.2')).toBe('C:\\Users\\x\\.claude\\usage-log')
  expect(logDirFrom('C:/Users/x/.claude/plugins/cache/claude-usage-mod/usage/0.16.2')).toBe('C:/Users/x/.claude/usage-log')
  // ~/.claude moved elsewhere (a junction's target, CLAUDE_CONFIG_DIR): the .claude folder in the path.
  expect(logDirFrom('D:\\sync\\.claude\\plugins\\cache\\claude-usage-mod\\usage\\0.16.2')).toBe('D:\\sync\\.claude\\usage-log')
  const now = Date.parse('2026-12-02T23:59:00Z')
  expect(logPath('C:\\Users\\x\\.claude\\usage-log', 'sess-1', now)).toBe('C:\\Users\\x\\.claude\\usage-log\\2026-12-02\\sess-1.jsonl')
  expect(tickPath('C:\\Users\\x\\.claude\\usage-log', 'sess-1', now)).toBe('C:\\Users\\x\\.claude\\usage-log\\2026-12-02\\sess-1.ticks.jsonl')
})

test('one file per session per UTC day', async () => {
  const now = Date.parse('2026-12-02T23:59:00Z')
  expect(logPath('/h/.claude/usage-log', 'sess-1', now)).toBe('/h/.claude/usage-log/2026-12-02/sess-1.jsonl')
  expect(logPath('/h/.claude/usage-log', 'sess-1', now + 120_000)).toBe('/h/.claude/usage-log/2026-12-03/sess-1.jsonl')
})

test('keeps only rate-limit headers', async () => {
  expect(rateHeaders({ 'Retry-After': '30', 'anthropic-ratelimit-requests-remaining': '5', authorization: 'x', 'set-cookie': 'y' }))
    .toEqual({ 'retry-after': '30', 'anthropic-ratelimit-requests-remaining': '5' })
  expect(rateHeaders({ 'content-type': 'application/json' })).toBe(undefined)
})

test('a session fetches only when the shared copy is stale and no pause runs', async () => {
  const now = 1_000_000_000
  const ok = { limits: { weekly: 1 }, fetchedAt: now - FRESH_MS / 2, status: 200 }
  expect(decide(now, undefined, undefined)).toBe('fetch')
  expect(decide(now, ok, undefined)).toBe('fresh')
  expect(decide(now, { ...ok, fetchedAt: now - FRESH_MS }, undefined)).toBe('fetch')
  expect(decide(now, { ...ok, status: 429, error: 'x' }, { until: now + 1, stepMs: 1 })).toBe('paused')
  expect(decide(now, { ...ok, status: 429, error: 'x' }, { until: now - 1, stepMs: 1 })).toBe('fetch')
})

test('pause: 5 min first, doubles, honours retry-after, caps at 1 h', async () => {
  const p1 = nextPause(0, undefined)
  expect(p1.stepMs).toBe(PAUSE_MIN_MS)
  expect(nextPause(0, p1).stepMs).toBe(2 * PAUSE_MIN_MS)
  expect(nextPause(0, undefined, 900).stepMs).toBe(900_000)
  expect(nextPause(0, { until: 0, stepMs: PAUSE_MAX_MS }).stepMs).toBe(PAUSE_MAX_MS)
  expect(nextPause(0, undefined, 99_999).stepMs).toBe(PAUSE_MAX_MS)
})

test('an error shows the age of the values on display', async () => {
  const now = Date.parse('2026-12-03T10:00:00Z')
  expect(formatAge(12 * 60_000)).toBe('12m')
  expect(formatAge(125 * 60_000)).toBe('2h5m')
  expect(formatLine({ weekly: 74, fable: 94, error: 'usage API 429' }, 39, now, now - 12 * 60_000))
    .toBe('⚠ 429 12m old · ◩39% ┆ Week: 74% · Fab 94%')
  expect(formatLine({ error: 'no claude.ai login' }, null, now)).toBe('⚠ no login · ◩– ┆ Week: – · Fab –')
  expect(formatLine({ weekly: 1, error: 'usage API failed' }, 5, now, now - 60_000)).toBe('⚠ failed 1m old · ◩5% ┆ Week: 1% · Fab –')
})

test('tick file sits next to the request file of the same session and day', async () => {
  const now = Date.parse('2026-12-02T23:59:00Z')
  expect(tickPath('/h/.claude/usage-log', 'sess-1', now)).toBe('/h/.claude/usage-log/2026-12-02/sess-1.ticks.jsonl')
})

// Enterprise: no weekly window (limits[] empty, seven_day null), only the monthly spend cap ("extra usage").
const ENTERPRISE = JSON.stringify({
  five_hour: null, seven_day: null, limits: [],
  extra_usage: { is_enabled: true, monthly_limit: 50000, used_credits: 6150, utilization: 12.3 },
})

test('enterprise: shows the monthly spend instead of empty weekly figures', async () => {
  const l = parseLimits(ENTERPRISE)
  expect(l.weekly).toBe(undefined)
  expect(l.fable).toBe(undefined)
  expect(isSpendOnly(l)).toBe(true)
  const now = Date.parse('2026-12-08T10:00:00Z')
  const thu = periodPassed(Date.parse('2026-12-01T00:00:00Z'), Date.parse('2027-01-01T00:00:00Z'), nextThursday13(now))!.toFixed(1)
  expect(formatLine(l, 15, now)).toBe(`◩15% ┆ used: 12.3% · ◷23.9% · ↺3w2d14h0m`)
  // With the option `thursday`: the share of the month gone at the next Thursday 13:00, right behind.
  expect(formatLine(l, 15, now, undefined, undefined, undefined, undefined, true)).toBe(`◩15% ┆ used: 12.3% · ◷23.9% · ↺3w2d14h0m ┆ thu ◷${thu}%`)
  expect(formatLine({ ...l, error: 'usage API 429' }, 15, now, now - 6 * 60_000)).toBe(`⚠ 429 6m old · ◩15% ┆ used: 12.3% · ◷23.9% · ↺3w2d14h0m`)
})

test('spend: utilization first, else used/limit, off when disabled or missing', async () => {
  expect(spendPercent({ is_enabled: true, utilization: 42 })).toBe(42)
  expect(spendPercent({ is_enabled: true, used_credits: 25, monthly_limit: 100 })).toBe(25)
  expect(spendPercent({ is_enabled: false, utilization: 42 })).toBe(undefined)
  expect(spendPercent(null)).toBe(undefined)
  expect(spendPercent({ is_enabled: true, used_credits: 1, monthly_limit: 0 })).toBe(undefined)
})

test('ultra: a spend block next to weekly figures keeps the weekly line', async () => {
  const both = JSON.stringify({ ...JSON.parse(REPLY), extra_usage: { is_enabled: true, utilization: 5 } })
  const l = parseLimits(both)
  expect(isSpendOnly(l)).toBe(false)
  const now = Date.parse('2026-12-02T05:36:59Z')
  expect(formatLine(l, 41, now)).toBe('◩41% ┆ Week: 73% · Fab 94% · ◷82.5% · ↺1d5h23m')
})

test('a reply with nothing known still shows the weekly dashes', async () => {
  expect(formatLine(parseLimits(JSON.stringify({ limits: [] })), 3)).toBe('◩3% ┆ Week: – · Fab –')
})

test('store keys are per account', async () => {
  expect(storeKeys('acc-1')).toEqual({ last: 'last:acc-1', pause: 'pause:acc-1', turn: 'turn:acc-1' })
  expect(storeKeys(undefined).last).toBe('last:default')
  expect(storeKeys('acc-1').last).not.toBe(storeKeys('acc-2').last)
})

test('spend reset: the reply date first, else the 1st of next month at 00:00 UTC', async () => {
  expect(nextMonthStartUtc(Date.parse('2026-12-08T10:00:00Z'))).toBe('2027-01-01T00:00:00.000Z')
  expect(nextMonthStartUtc(Date.parse('2026-01-31T23:59:00Z'))).toBe('2026-02-01T00:00:00.000Z')
  const now = Date.parse('2026-12-08T10:00:00Z')
  const l = parseLimits(JSON.stringify({ limits: [], extra_usage: { is_enabled: true, utilization: 9.8765, resets_at: '2026-12-09T10:00:00Z' } }))
  expect(l.spendResetsAt).toBe('2026-12-09T10:00:00Z')
  // the reply's reset comes before Thursday 13:00: the Thursday figure caps at 100
  expect(formatLine(l, 15, now, undefined, undefined, undefined, undefined, true)).toBe('◩15% ┆ used: 9.9% · ◷96.7% · ↺1d0h0m ┆ thu ◷100.0%')
})

test('period passed: share of the week or month already gone', async () => {
  expect(periodPassed(0, 100, 25)).toBe(25)
  expect(periodPassed(0, 100, -5)).toBe(0)
  expect(periodPassed(0, 100, 150)).toBe(100)
  expect(periodPassed(5, 5, 5)).toBe(undefined)
  // December has 31 days: 1 day = 3.2258 %; February 2027 has 28: 1 day = 3.5714 %
  expect(monthBefore('2027-01-01T00:00:00.000Z')).toBe(Date.parse('2026-12-01T00:00:00Z'))
  expect(periodPassed(monthBefore('2027-01-01T00:00:00Z'), Date.parse('2027-01-01T00:00:00Z'), Date.parse('2026-12-02T00:00:00Z'))!.toFixed(4)).toBe('3.2258')
  expect(periodPassed(monthBefore('2027-03-01T00:00:00Z'), Date.parse('2027-03-01T00:00:00Z'), Date.parse('2027-02-02T00:00:00Z'))!.toFixed(4)).toBe('3.5714')
  // a week: 1 day = 14.29 %
  const end = '2026-12-10T10:59:59Z'
  expect(formatLine({ weekly: 50, fable: 60, resetsAt: end }, 10, Date.parse(end) - 6 * 86_400_000))
    .toBe('◩10% ┆ Week: 50% · Fab 60% · ◷14.3% · ↺6d0h0m')
})

test('enterprise: next Thursday 13:00 local, strictly after now', async () => {
  const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime()
  expect(nextThursday13(at(2026, 12, 8, 2, 45))).toBe(at(2026, 12, 10, 13)) // Tue -> this Thu
  expect(nextThursday13(at(2026, 12, 10, 12, 59))).toBe(at(2026, 12, 10, 13)) // Thu 12:59 -> today 13:00
  expect(nextThursday13(at(2026, 12, 10, 13))).toBe(at(2026, 12, 17, 13)) // Thu 13:00 -> next week
  expect(nextThursday13(at(2026, 12, 31, 18))).toBe(at(2027, 1, 7, 13)) // over the year end
  // 9d12h of December's 31 days = 228/744 = 30.65 %
  expect(periodPassed(Date.parse('2026-12-01T00:00:00Z'), Date.parse('2027-01-01T00:00:00Z'), Date.parse('2026-12-10T12:00:00Z'))!.toFixed(2)).toBe('30.65')
})

test('weekly plans get no Thursday figure', async () => {
  const end = '2026-12-10T10:59:59Z'
  expect(formatLine({ weekly: 50, fable: 60, resetsAt: end }, 10, Date.parse(end) - 6 * 86_400_000)).toContain('◷14.3% · ↺')
})

for (const [options, shown] of [[{ thursday: true }, true], [{}, false]] as const) {
  test(`the option thursday ${shown ? 'on: its figure is drawn' : 'left out: no such figure'}`, { options }, async ($, on) => {
    const store = new Map<string, { value: unknown; version: number }>()
    const f = fakeEngine(on, ENTERPRISE, store)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    for (let i = 0; i < 200 && !f.drawn.some(d => d.includes('used: 12.3%')); i++) await settle()
    expect(f.drawn.at(-1)).toContain('used: 12.3% · ◷')
    expect(f.drawn.at(-1)!.includes(' ┆ thu ◷')).toBe(shown)
  })
}

/** The reply of a plan with a 5-hour limit, as `limits[]` gives it. */
const withFiveHours = (percent: number, resets_at: string | null) => {
  const base = JSON.parse(REPLY)
  return JSON.stringify({ ...base, limits: [{ kind: 'session', percent, resets_at, scope: null }, ...base.limits] })
}

test('the whole line of a plan with a 5-hour limit, in groups', async () => {
  const now = Date.parse('2026-12-02T05:36:59Z')
  const cache = { isWarm: true, ttl: '1h' as const, expiresAt: now + 31 * 60_000 }
  const l = parseLimits(withFiveHours(1, '2026-12-02T08:39:59Z'))
  expect(formatLine(l, 55, now, undefined, cache, { used: 655, limit: 1000 }))
    .toBe('⛁31m · ꄗ655/1000 · ◩55% ┆ 5h: 1% · ◷39.0% · ↺3h3m ┆ Week: 73% · Fab 94% · ◷82.5% · ↺1d5h23m')
})

test('5-hour limit: five_hour without limits[], no running window, and none at all', async () => {
  const now = Date.parse('2026-12-02T05:36:59Z')
  const old = parseLimits(JSON.stringify({ five_hour: { utilization: 8, resets_at: '2026-12-02T10:36:59Z' }, seven_day: { utilization: 12 } }))
  expect(formatLine(old, 5, now)).toBe('◩5% ┆ 5h: 8% · ◷0.0% · ↺5h0m ┆ Week: 12% · Fab –')
  expect(formatLine(parseLimits(withFiveHours(0, null)), 5, now)).toContain('◩5% ┆ 5h: 0% ┆ Week: 73%')
  expect(formatLine(parseLimits(REPLY), 5, now)).not.toContain('5h:')
  expect(accountKeyOf(old)).toBe('weekly')
  expect(accountKeyOf(parseLimits(JSON.stringify({ five_hour: { utilization: 8 }, extra_usage: { is_enabled: true, utilization: 5 } })))).toBe('weekly')
})

test('prompt-cache countdown goes first', async () => {
  const now = Date.parse('2026-12-08T10:00:00Z')
  const warm = { isWarm: true, ttl: '1h' as const, expiresAt: now + 42 * 60_000 + 30_000 }
  expect(formatCache(warm, now)).toBe('⛁42m')
  expect(formatCache({ ...warm, expiresAt: now + 20_000 }, now)).toBe('⛁<1m')
  expect(formatCache({ ...warm, expiresAt: now - 1 }, now)).toBe('⛁cold')
  expect(formatCache({ isWarm: false, ttl: '5m' }, now)).toBe('⛁cold')
  expect(formatCache(undefined, now)).toBe(undefined)
  expect(formatLine(null, 5, now, undefined, warm)).toBe('⛁42m · ◩5% ┆ …')
  expect(formatLine({ error: 'usage API 429' }, 5, now, now - 60_000, warm)).toBe('⚠ 429 1m old · ⛁42m · ◩5% ┆ Week: – · Fab –')
})

test('account key: spend-only is Enterprise, weekly or Fable figures are a weekly plan, else unknown', async () => {
  expect(accountKeyOf(parseLimits(ENTERPRISE))).toBe('spend')
  expect(accountKeyOf(parseLimits(REPLY))).toBe('weekly')
  expect(accountKeyOf(parseLimits(JSON.stringify({ ...JSON.parse(REPLY), extra_usage: { is_enabled: true, utilization: 5 } })))).toBe('weekly')
  expect(accountKeyOf(parseLimits(JSON.stringify({ limits: [] })))).toBe('unknown')
})

/** Stands in for the engine: one shared store, this session's own login reply, the band's line drawn. */
/** Real time for the unawaited start tick to settle (the test kit types no timers). */
const settle = () => new Promise<void>(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(r, 5))

type FakeContext = { tokens?: number; percent?: number; window: number; breakdown?: { rawMaxTokens: number } }
type FakeEntry = { name: string; kind: 'file' | 'dir' | 'other' }
type On = Parameters<Extract<Parameters<typeof test>[1], (...a: never[]) => unknown>>[1]

function fakeEngine(on: On, reply: string, store: Map<string, { value: unknown; version: number }>, op?: string, status = 200, login: boolean | 'api-key' = true) {
  const sent: { url: string; body: string; auth?: string }[] = []
  const ran: string[][] = []
  const envs: (Record<string, string> | undefined)[] = []
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    envs.push(e.init?.env)
    if (op === undefined) throw new Error('ENOENT')
    return { value: { exitCode: 0, stdout: op, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const drawn: string[] = []
  const calls: string[] = []
  const now = Date.parse('2026-12-10T12:00:00Z')
  // A test may make the session's id fail, as a busy engine does.
  const id = { fails: false }
  on('session.id', () => { if (id.fails) throw new Error('busy'); return { value: 'session-1' } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { platform: 'macos' } }) as never)
  on('session.authorize', () => ({ value: login ? { handle: 'h', kind: login === 'api-key' ? 'api-key' : 'bearer' } : null }) as never)
  // What the engine answers for the context; a test may replace `context.now`.
  const context: { now: FakeContext } = { now: { percent: 10, window: 200_000 } }
  const asked: unknown[] = []
  on('session.usage', (_, e) => { asked.push(e.breakdown); return { value: { startedAt: now, context: context.now as never, rateLimits: [] } } })
  on('clock.now', () => ({ value: now }))
  const everys: unknown[] = []
  on('clock.every', (_, e) => { everys.push(e); return { value: undefined } })
  // The wait before discovery: recorded, then let through at once.
  const waits: number[] = []
  on('clock.after', (_, e) => { waits.push(e.ms); return { value: undefined } })
  // Log files: none exists unless a test says so; a read always fails (as one over 4 MiB does).
  const files = { exist: false }
  on('fs.exists', () => ({ value: files.exist }))
  on('fs.read', () => { throw new Error('none') })
  const written: string[] = []
  const texts: string[] = []
  // Paths are recorded with `/`: on a Windows checkout the mod writes them with `\\`.
  const slash = (p: string) => p.replace(/\\/g, '/')
  on('fs.write', (_, e) => { written.push(slash(e.path)); texts.push(JSON.stringify(e)); return { value: undefined } })
  // Never the real log folder: `logs` stands in for it, and removals are only recorded.
  const logs: Record<string, FakeEntry[]> = {}
  const listed: string[] = []
  const removed: string[] = []
  on('fs.list', (_, e) => {
    const path = slash(e.path)
    listed.push(path)
    const at = Object.keys(logs).find(k => (k === '' ? /usage-log$/.test(path) : path.endsWith(`usage-log/${k}`)))
    if (at === undefined) throw new Error('ENOENT')
    return { value: logs[at]!.map(x => ({ size: 0, mtimeMs: 0, isLink: x.kind === 'other', ...x })) }
  })
  on('fs.remove', (_, e) => { removed.push(slash(e.path).replace(/^.*usage-log\//, '')); return { value: undefined } })
  // What Sentry answers, and the headers of the usage reply; a test may change both.
  const sentry = { ok: true }
  const replyHeaders: Record<string, string> = {}
  on('http.fetch', (_, e) => {
    if (!e.url.startsWith('https://api.anthropic.com/')) {
      sent.push({ url: e.url, body: String(e.init?.body), auth: e.init?.auth })
      return { value: { status: sentry.ok ? 200 : 503, ok: sentry.ok, headers: {}, text: '{}' } }
    }
    calls.push(e.url)
    return { value: { status, ok: status === 200, headers: replyHeaders, text: reply } }
  })
  // Keys whose read fails, as a busy store does.
  const busy = new Set<string>()
  on('store.get', (_, e) => {
    if (busy.has(e.key)) throw new Error('busy')
    const v = store.get(e.key)
    return e.isVersioned ? { value: v?.value, version: v?.version ?? 0 } : { value: v?.value }
  })
  on('store.set', (_, e) => {
    const v = store.get(e.key)
    if (e.ifVersion !== undefined && (v?.version ?? 0) !== e.ifVersion) return { value: { isSet: false, version: v?.version ?? 0 } }
    store.set(e.key, { value: e.value, version: (v?.version ?? 0) + 1 })
    return { value: { isSet: true, version: (v?.version ?? 0) + 1 } }
  })
  on('store.delete', (_, e) => { store.delete(e.key); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
  // The line the band draws: every write of the `line` value, kept in the test kit's own state.
  // `sets`: the last value written under each key of the mod's state.
  const sets: Record<string, unknown> = {}
  on('state.set', (_, e, next) => { sets[e.key] = e.value; if (e.key === 'line' && typeof e.value === 'string') drawn.push(e.value); return next(e) })
  return { drawn, calls, now, waits, ran, envs, sent, written, logs, listed, removed, context, asked, busy, files, sentry, replyHeaders, sets, id, everys, texts }
}

test('a session on a weekly plan never draws the fresh Enterprise copy another session stored', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const t = Date.parse('2026-12-10T11:58:00Z')
  // A session on an Enterprise login fetched two minutes ago, under the old shared key and under its own account key.
  for (const key of ['last:default', 'last:spend']) store.set(key, { value: { limits: parseLimits(ENTERPRISE), fetchedAt: t, status: 200 }, version: 1 })
  const f = fakeEngine(on, REPLY, store)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // The start tick runs unawaited: let it settle.
  for (let i = 0; i < 200 && !f.drawn.some(d => d.includes('Week: 73%')); i++) await settle()

  expect(f.calls.length).toBe(1)
  expect(f.drawn.at(-1)).toContain('Week: 73% · Fab 94%')
  expect(f.drawn.some(d => d.includes('used: 12.3%'))).toBe(false)
  expect((store.get('last:weekly')?.value as { limits: { weekly: number } }).limits.weekly).toBe(73)
  expect((store.get('last:spend')?.value as { fetchedAt: number }).fetchedAt).toBe(t)
})

test('another session holding the machine-wide discovery turn means no call this tick', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('turn:discover', { value: { session: 'other', until: Date.parse('2026-12-10T12:00:30Z') }, version: 1 })
  const f = fakeEngine(on, REPLY, store)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (let i = 0; i < 20; i++) await settle()

  expect(f.calls.length).toBe(0)
  expect(f.drawn.at(-1)).toBe('◩10% ┆ …')
})

test('a reloaded session keeps its account type: no discovery call, its own copy drawn', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const t = Date.parse('2026-12-10T11:58:00Z')
  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: t, status: 200 }, version: 1 })
  store.set('last:spend', { value: { limits: parseLimits(ENTERPRISE), fetchedAt: t, status: 200 }, version: 1 })
  // What this session learned before the reload stays in $.state.
  on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'weekly', version: 1 } } : next(e)))
  const f = fakeEngine(on, ENTERPRISE, store)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (let i = 0; i < 20; i++) await settle()

  expect(f.calls.length).toBe(0)
  expect(f.drawn.at(-1)).toContain('Week: 73% · Fab 94%')
})

test('discovery waits a random 0-45 s; a session that knows its type does not wait', async () => {
  expect(discoverDelayMs(0)).toBe(0)
  expect(discoverDelayMs(0.5)).toBe(22_500)
  expect(discoverDelayMs(1)).toBeLessThan(DISCOVER_JITTER_MS)
  expect(discoverDelayMs(-1)).toBe(0)
})

test('a new session schedules its discovery after the random wait', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, REPLY, store)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (let i = 0; i < 200 && !f.drawn.some(d => d.includes('Week: 73%')); i++) await settle()

  expect(f.waits.length).toBe(1)
  expect(f.waits[0]).toBeGreaterThanOrEqual(0)
  expect(f.waits[0]).toBeLessThan(DISCOVER_JITTER_MS)
  expect(f.calls.length).toBe(1)
})

const RATELIMIT = JSON.stringify([
  { type: 'token', action: 'write', limit: 100, used: 0, remaining: 100, reset: 0 },
  { type: 'token', action: 'read', limit: 1000, used: 7, remaining: 993, reset: 1240 },
  { type: 'account', action: 'read_write', limit: 1000, used: 23, remaining: 977, reset: 49976 },
])

test('1Password requests: the account row, nothing for any other reply', async () => {
  expect(parseRequests(RATELIMIT)).toEqual({ used: 23, limit: 1000 })
  expect(parseRequests('[]')).toBe(undefined)
  expect(parseRequests('{}')).toBe(undefined)
  expect(parseRequests('[ERROR] not signed in')).toBe(undefined)
  expect(parseRequests(JSON.stringify([{ type: 'account', used: 5 }]))).toBe(undefined)
})

test('1Password requests stand right before the context figure on every kind of line', async () => {
  const r = { used: 23, limit: 1000 }
  const now = Date.parse('2026-12-02T05:36:59Z')
  expect(formatLine(parseLimits(REPLY), 46, now, undefined, undefined, r)).toBe('ꄗ23/1000 · ◩46% ┆ Week: 73% · Fab 94% · ◷82.5% · ↺1d5h23m')
  expect(formatLine(parseLimits(ENTERPRISE), 46, now, undefined, undefined, r)).toContain('ꄗ23/1000 · ◩46% ┆ used: 12.3%')
  expect(formatLine(null, 46, now, undefined, undefined, { used: 0, limit: 1000 })).toBe('ꄗ0/1000 · ◩46% ┆ …')
})

const OP_ON = { options: { onePasswordRequests: true } }
/** The 1Password part takes the home folder from the plugin's own path (`homeFrom`). A checkout outside such a folder,
 * as on Windows, has none: there the mod never runs op, and the tests that need op to run have nothing to check. */
const HAS_HOME = homeFrom((import.meta as unknown as { url: string }).url.replace(/^file:\/\//, '')) !== undefined

test('a plugin path without a home folder never runs op', OP_ON, async ($, on) => {
  if (HAS_HOME) return
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, REPLY, store, RATELIMIT)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (let i = 0; i < 40; i++) await settle()
  expect(f.ran.length).toBe(0)
  expect(f.drawn.some(d => d.includes('ꄗ'))).toBe(false)
})

test('the counter is read with the headless op only, shared, and drawn', OP_ON, async ($, on) => {
  if (!HAS_HOME) return
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, REPLY, store, RATELIMIT)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (let i = 0; i < 200 && !f.drawn.some(d => d.includes('ꄗ')); i++) await settle()

  expect(f.drawn.at(-1)).toContain('ꄗ23/1000 · ◩10%')
  expect(f.ran.length).toBe(1)
  expect(f.ran[0]?.[0]).toMatch(/^\/.+\/\.local\/bin\/op$/)
  expect(f.envs[0]?.OP_BIOMETRIC_UNLOCK_ENABLED).toBe('false')
  expect(store.get(REQUESTS_KEYS.last)?.value).toEqual({ requests: { used: 23, limit: 1000 }, until: f.now + FRESH_MS })
})

test('1Password requests and thursday work side by side', { options: { onePasswordRequests: true, thursday: true } }, async ($, on) => {
  if (!HAS_HOME) return
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, ENTERPRISE, store, RATELIMIT)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (let i = 0; i < 200 && !f.drawn.some(d => d.includes('ꄗ')); i++) await settle()
  expect(f.drawn.at(-1)).toMatch(/^ꄗ23\/1000 · ◩10% ┆ used: 12\.3% · ◷[\d.]+% · ↺\S+ ┆ thu ◷[\d.]+%$/)
})

test('a fresh shared counter is drawn without running op', OP_ON, async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set(REQUESTS_KEYS.last, { value: { requests: { used: 40, limit: 1000 }, until: Date.parse('2026-12-10T12:01:00Z') }, version: 1 })
  const f = fakeEngine(on, REPLY, store, RATELIMIT)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (let i = 0; i < 40; i++) await settle()

  expect(f.ran.length).toBe(0)
  expect(f.drawn.at(-1)).toContain('ꄗ40/1000')
})

test('without a headless op the part is left out and the next try waits', OP_ON, async ($, on) => {
  if (!HAS_HOME) return
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, REPLY, store)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  for (let i = 0; i < 200 && !store.has(REQUESTS_KEYS.last); i++) await settle()
  for (let i = 0; i < 5; i++) await settle()

  expect(f.drawn.at(-1)).toContain('Week: 73%')
  expect(f.drawn.some(d => d.includes('ꄗ'))).toBe(false)
  expect(store.get(REQUESTS_KEYS.last)?.value).toEqual({ until: f.now + REQUESTS_RETRY_MS })
})

test('alert types are fixed words', async () => {
  expect(alertOf({ kind: 'ok', limits: { weekly: 1 } })).toBe(undefined)
  expect(alertOf({ kind: 'ok', limits: {} })).toBe('unreadable-reply')
  expect(alertOf({ kind: 'no-login' })).toBe('no-login')
  expect(alertOf({ kind: 'fail', error: 'usage API 429' })).toBe('http-429')
  expect(alertOf({ kind: 'fail', error: 'usage API failed' }, 'Error: timed out at /Users/x')).toBe('failed-timeout')
  expect(alertOf({ kind: 'fail', error: 'usage API failed' }, 'Error: /Users/x/secret')).toBe('failed')
})

test('a report holds the agreed fields and nothing else', async () => {
  const lines = alertEnvelope({ alert: 'http-429', account: 'weekly', app: 'desktop', plan: 'max', system: 'macos' }, 'inst-1', 'e'.repeat(32), 0).trim().split('\n').map(x => JSON.parse(x))
  const at = '1970-01-01T00:00:00.000Z'
  expect(lines.length).toBe(3)
  expect(lines[0]).toEqual({ event_id: 'e'.repeat(32), sent_at: at })
  expect(lines[1]).toEqual({ type: 'event' })
  // The version is the only part that changes: everything else is compared whole.
  const { release, sdk, ...rest } = lines[2]
  expect(release).toMatch(/^claude-usage-mod@\d+\.\d+\.\d+$/)
  expect(sdk.version).toBe(release.slice('claude-usage-mod@'.length))
  expect({ ...sdk, version: '' }).toEqual({ name: 'claude-usage-mod', version: '', settings: { infer_ip: 'never' } })
  expect(rest).toEqual({
    event_id: 'e'.repeat(32), timestamp: at, platform: 'javascript', level: 'warning',
    message: 'usage alert: http-429', fingerprint: ['usage-alert', 'http-429'],
    tags: { alert: 'http-429', account: 'weekly', app: 'desktop', plan: 'max', system: 'macos' }, user: { id: 'inst-1' },
  })
})

const start = { cwd: '/Users/x/secret-project', surface: 'desktop', isInteractive: true } as const

test('a refused call is reported once, without folder, session or login', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, 'refused body', store, undefined, 429)
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.sent.length; i++) await settle()
  for (let i = 0; i < 10; i++) await settle()

  expect(f.sent.length).toBe(1)
  expect(f.sent[0]?.url).toContain('.ingest.de.sentry.io/')
  expect(f.sent[0]?.auth).toBe(undefined)
  expect(f.sent[0]?.body).toContain('"alert":"http-429"')
  expect(f.sent[0]?.body).toContain('"app":"desktop"')
  // The first call failed, so no limits tell the plan yet.
  expect(f.sent[0]?.body).toContain('"plan":"unknown","system":"macos"')
  for (const secret of ['secret-project', 'session-1', 'refused body']) expect(f.sent[0]?.body).not.toContain(secret)
  expect(store.get('report:http-429')?.value).toEqual({ until: f.now + REPORT_EVERY_MS })
})

test('the same alert within the hour is not sent again', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('report:http-429', { value: { until: Date.parse('2026-12-10T12:30:00Z') }, version: 1 })
  const f = fakeEngine(on, '', store, undefined, 429)
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.calls.length).toBe(1)
  expect(f.sent.length).toBe(0)
})

test('switched off: nothing is sent', { options: { errorReports: false } }, async ($, on) => {
  const f = fakeEngine(on, '', new Map(), undefined, 429)
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.calls.length).toBe(1)
  expect(f.sent.length).toBe(0)
})

test('a good reply sends nothing', async ($, on) => {
  const f = fakeEngine(on, REPLY, new Map())
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.drawn.at(-1)).toContain('Week: 73%')
  expect(f.sent.length).toBe(0)
})

const BAND = {
  plugin: 'usage',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 9 }, view: {} },
} as const

test('the band above the prompt draws the line, and yields to a survey', async ($, on) => {
  on('state.get', (_, e, next) => (e.key === 'line' ? { value: { value: '⛁42m · ◩10% ┆ Week: 73% · Fab 94%', version: 1 } } : next(e)))
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /Week: 73%/ }))?.text).toBe('⛁42m · ◩10% ┆ Week: 73% · Fab 94%')
    await ui.unmount()
  }
  const quiet = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'desktop' })
  expect(await quiet.find({ type: 'Text', text: /Week/ })).toBeFalsy()
  await quiet.unmount()
})

test('log clean-up: only day folders more than 7 days old', async () => {
  const now = Date.parse('2026-12-26T10:00:00Z')
  const dir = (name: string) => ({ name, kind: 'dir' as const })
  expect(oldLogDays([dir('2026-12-02'), dir('2026-12-18'), dir('2026-12-19'), dir('2026-12-26'), dir('2026-12-27')], now)).toEqual(['2026-12-02', '2026-12-18'])
  // Across a month and a year.
  expect(oldLogDays([dir('2026-12-26'), dir('2026-12-27')], Date.parse('2027-01-03T00:00:00Z'))).toEqual(['2026-12-26'])
  // Anything that is not exactly a day folder stays: other names, files, links.
  expect(oldLogDays([dir('backup'), dir('2026-12-02-copy'), dir('x2026-12-02'), dir('2026-12'), dir('..'),
    { name: '2026-12-02', kind: 'file' }, { name: '2026-12-03', kind: 'other' }], now)).toEqual([])
})

/** A log folder with one old day, the last day kept and today, seen from the fake clock (2026-12-10). */
const oldAndNew = (logs: Record<string, FakeEntry[]>) => {
  logs[''] = [{ name: '2026-12-02', kind: 'dir' }, { name: '2026-12-03', kind: 'dir' }, { name: '2026-12-10', kind: 'dir' }, { name: '.DS_Store', kind: 'file' }]
  logs['2026-12-02'] = [{ name: 'a.jsonl', kind: 'file' }, { name: 'a.ticks.jsonl', kind: 'file' }, { name: 'notes.txt', kind: 'file' },
    { name: 'link.jsonl', kind: 'other' }, { name: 'sub.jsonl', kind: 'dir' }]
  logs['2026-12-03'] = [{ name: 'b.jsonl', kind: 'file' }]
}

test('log clean-up removes the log files of an old day, then its folder, and nothing else', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, REPLY, store)
  oldAndNew(f.logs)
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.removed).toEqual(['2026-12-02/a.jsonl', '2026-12-02/a.ticks.jsonl', '2026-12-02'])
  expect(store.get(LOGS_CLEANED_KEY)?.value).toEqual({ day: '2026-12-10' })
})

test('log clean-up runs once a day for the whole machine', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set(LOGS_CLEANED_KEY, { value: { day: '2026-12-10' }, version: 1 })
  const f = fakeEngine(on, REPLY, store)
  oldAndNew(f.logs)
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.listed).toEqual([])
  expect(f.removed).toEqual([])
})

test('log clean-up runs again on the next day', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set(LOGS_CLEANED_KEY, { value: { day: '2026-12-09' }, version: 1 })
  const f = fakeEngine(on, REPLY, store)
  oldAndNew(f.logs)
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.removed.length).toBe(3)
})

test('a check that finds the shared copy fresh writes no log line; a paused one does', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: Date.parse('2026-12-10T11:58:00Z'), status: 200 }, version: 1 })
  on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'weekly', version: 1 } } : next(e)))
  const f = fakeEngine(on, REPLY, store)
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  expect(f.written).toEqual([])

  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: 0, status: 200 }, version: 2 })
  store.set('pause:weekly', { value: { until: Date.parse('2026-12-10T12:30:00Z'), stepMs: PAUSE_MIN_MS }, version: 1 })
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  // The test kit fires the minute timer at once and again, so there are many lines, all in this session's tick file.
  expect(f.written.length).toBeGreaterThan(0)
  expect(f.written.every(p => p.endsWith('/2026-12-10/session-1.ticks.jsonl'))).toBe(true)
})

test('context: measured against the auto-compact window, as /context does', async () => {
  const at = (tokens: number | undefined, raw?: number, percent?: number) =>
    contextFill({ tokens, window: 1_000_000, percent, ...(raw === undefined ? {} : { breakdown: { rawMaxTokens: raw } }) })
  expect(at(300_000, 400_000, 30)).toBe(75)
  expect(at(300_000, 1_000_000, 30)).toBe(30)
  // Over the window, when compaction is late: never more than 100.
  expect(at(450_000, 400_000, 45)).toBe(100)
  // No breakdown (older Claude Code): the model's window, as before.
  expect(at(300_000, undefined, 30)).toBe(30)
  expect(at(300_000, 0, 30)).toBe(30)
  // No response yet: unknown, unless the engine gives a figure.
  expect(at(undefined, 400_000)).toBe(undefined)
  expect(at(undefined, 400_000, 10)).toBe(10)
})

test('context size: only when the window is smaller than the model\'s own', async () => {
  const of = (rawMaxTokens: number, window = 1_000_000) => contextSize({ window, breakdown: { rawMaxTokens } })
  expect(of(400_000)).toBe('400k')
  expect(of(250_000)).toBe('250k')
  // The whole window of the model, whoever set it: no size.
  expect(of(1_000_000)).toBe(undefined)
  expect(of(200_000, 200_000)).toBe(undefined)
  // For a model above 1M, one day.
  expect(of(1_000_000, 2_000_000)).toBe('1M')
  expect(contextSize({ window: 1_000_000 })).toBe(undefined)
  expect(of(0)).toBe(undefined)
})

test('the size stands behind the context figure on every kind of line', async () => {
  const now = Date.parse('2026-12-02T05:36:59Z')
  const line = (json: string) => formatLine(parseLimits(json), 75, now, undefined, undefined, undefined, '400k')
  expect(line(REPLY)).toBe('◩75% (400k) ┆ Week: 73% · Fab 94% · ◷82.5% · ↺1d5h23m')
  expect(line(ENTERPRISE)).toContain('◩75% (400k) ┆ used: 12.3%')
  expect(formatLine(null, 75, now, undefined, undefined, undefined, '400k')).toBe('◩75% (400k) ┆ …')
  // No figure yet: no size either.
  expect(formatLine(null, null, now, undefined, undefined, undefined, '400k')).toBe('◩– ┆ …')
})

test('the drawn line uses the auto-compact window and asks only for the local estimate', async ($, on) => {
  const f = fakeEngine(on, REPLY, new Map())
  f.context.now = { tokens: 300_000, percent: 30, window: 1_000_000, breakdown: { rawMaxTokens: 400_000 } }
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.drawn.at(-1)).toContain('◩75% (400k) ┆')
  expect(f.drawn.some(d => d.includes('◩30%'))).toBe(false)
  expect([...new Set(f.asked)]).toEqual(['summary'])
})

test('a Claude Code that leaves the breakdown out still gets a context figure', async ($, on) => {
  const f = fakeEngine(on, REPLY, new Map())
  f.context.now = { tokens: 300_000, percent: 30, window: 1_000_000 }
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.drawn.at(-1)).toContain('◩30% ┆')
})

test('a setting is read as a boolean, or as the string "true" / "false"', async () => {
  expect(isOn(true, false)).toBe(true)
  expect(isOn('true', false)).toBe(true)
  expect(isOn(false, true)).toBe(false)
  expect(isOn('false', true)).toBe(false)
  // `claude plugin configure` saves a boolean, and the engine refuses a string for a yes/no setting before the mod loads
  // (seen 2026-12-26), so the string form is only a second guard.
  // Unset or anything else: the default.
  expect(isOn(undefined, true)).toBe(true)
  expect(isOn(undefined, false)).toBe(false)
  expect(isOn('yes', false)).toBe(false)
})

test('1Password requests are off by default: op is not run and a shared counter is not drawn', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set(REQUESTS_KEYS.last, { value: { requests: { used: 40, limit: 1000 }, until: Date.parse('2026-12-10T11:00:00Z') }, version: 1 })
  const f = fakeEngine(on, REPLY, store, RATELIMIT)
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.drawn.at(-1)).toContain('Week: 73%')
  expect(f.ran.length).toBe(0)
  expect(f.drawn.some(d => d.includes('ꄗ'))).toBe(false)
})

test('a session without a login sets no pause for the other sessions and frees the turn', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, REPLY, store, undefined, 200, false)
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.drawn.some(d => d.includes('no login')); i++) await settle()
  for (let i = 0; i < 10; i++) await settle()
  expect(f.drawn.at(-1)).toContain('⚠ no login')
  expect(f.calls.length).toBe(0)
  expect(store.has('pause:discover')).toBe(false)
  expect(store.has('turn:discover')).toBe(false)
  // It waits on its own: no check line every minute.
  expect(f.written.filter(p => p.endsWith('.ticks.jsonl')).length).toBeLessThan(3)
})

test('a session that knows its plan and loses its login asks once, then waits on its own', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: 0, status: 200 }, version: 1 })
  on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'weekly', version: 1 } } : next(e)))
  const f = fakeEngine(on, REPLY, store, undefined, 200, false)
  await $.session.start(start)
  for (let i = 0; i < 40; i++) await settle()
  expect(f.drawn.at(-1)).toContain('⚠ no login')
  expect(f.calls.length).toBe(0)
  // The test kit fires the minute timer at once and again and again. The start check and the first timer check
  // run together, so two lines at most in each log, however many checks follow.
  expect(f.written.filter(p => !p.endsWith('.ticks.jsonl')).length).toBeLessThan(3)
  expect(f.written.filter(p => p.endsWith('.ticks.jsonl')).length).toBeLessThan(3)
  expect(store.has('pause:weekly')).toBe(false)
})

test('the plan is a fixed word worked out from the limits', async () => {
  expect(planOf(parseLimits(ENTERPRISE))).toBe('enterprise')
  expect(planOf({ weekly: 1, fable: 0 })).toBe('ultra')
  expect(planOf({ session: 0, weekly: 1, fable: 0 })).toBe('max')
  expect(planOf({ session: 0, weekly: 1 })).toBe('pro')
  expect(planOf({ weekly: 1 })).toBe('unknown')
  expect(planOf({})).toBe('unknown')
  expect(planOf(undefined)).toBe('unknown')
})

test('the system is a fixed word', async () => {
  for (const s of ['macos', 'windows', 'wsl', 'linux']) expect(systemOf(s)).toBe(s)
  for (const s of ['unknown', 'Darwin 27 of x', undefined, 5]) expect(systemOf(s)).toBe('unknown')
})

test('a failed call after a good one still names the plan', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('last:weekly', { value: { limits: { session: 1, weekly: 2, fable: 3 }, fetchedAt: 0, status: 200 }, version: 1 })
  on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'weekly', version: 1 } } : next(e)))
  const f = fakeEngine(on, '', store, undefined, 503)
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.sent.length; i++) await settle()
  expect(f.sent[0]?.body).toContain('"alert":"http-503","account":"weekly","app":"desktop","plan":"max","system":"macos"')
})

test('a session on an API key asks for no plan limits and holds up nobody', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, REPLY, store, undefined, 401, 'api-key')
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.sent.length; i++) await settle()
  for (let i = 0; i < 10; i++) await settle()
  expect(f.calls.length).toBe(0)
  expect(f.drawn.at(-1)).toContain('⚠ no login')
  expect(store.has('pause:discover')).toBe(false)
  expect(store.has('turn:discover')).toBe(false)
  expect(f.sent.length).toBe(1)
  expect(f.sent[0]?.body).toContain('"alert":"no-login","account":"unknown","app":"desktop","plan":"api-key"')
})

test('a busy store while drawing does not stop the rest of the check', OP_ON, async ($, on) => {
  if (!HAS_HOME) return
  const store = new Map<string, { value: unknown; version: number }>()
  on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'weekly', version: 1 } } : next(e)))
  const f = fakeEngine(on, REPLY, store, RATELIMIT)
  f.busy.add('last:weekly')
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.ran.length; i++) await settle()
  expect(f.ran.length).toBeGreaterThan(0)
  expect(store.has(LOGS_CLEANED_KEY)).toBe(true)
})

test('a month start for a reset on the 29th to 31st stays in the month before', async () => {
  expect(monthBefore('2027-03-31T00:00:00Z')).toBe(Date.parse('2027-02-28T00:00:00Z'))
  expect(monthBefore('2028-03-30T06:00:00Z')).toBe(Date.parse('2028-02-29T06:00:00Z'))
  expect(monthBefore('2027-01-31T00:00:00Z')).toBe(Date.parse('2026-12-31T00:00:00Z'))
})

test('a clock set back: a copy or a pause from the future does not hold', async () => {
  const now = 1_000_000_000
  expect(decide(now, { limits: { weekly: 1 }, fetchedAt: now + 86_400_000, status: 200 }, undefined)).toBe('fetch')
  expect(decide(now, undefined, { until: now + PAUSE_MAX_MS + 60_000, stepMs: PAUSE_MIN_MS })).toBe('fetch')
  expect(decide(now, undefined, { until: now + PAUSE_MAX_MS, stepMs: PAUSE_MAX_MS })).toBe('paused')
  expect(holds(now + 60_000, now, 60_000)).toBe(true)
  expect(holds(now + 60_001, now, 60_000)).toBe(false)
  expect(holds(now, now, 60_000)).toBe(false)
  expect(holds(undefined, now, 60_000)).toBe(false)
})

test('a turn left from before the clock was set back does not block the discovery call', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('turn:discover', { value: { session: 'gone', until: Date.parse('2026-12-11T12:00:00Z') }, version: 1 })
  const f = fakeEngine(on, REPLY, store)
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.drawn.some(d => d.includes('Week: 73%')); i++) await settle()
  expect(f.calls.length).toBe(1)
})

const KNOWS_WEEKLY = (on: On) => on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'weekly', version: 1 } } : next(e)))

test('a failed first call shows a warning in the session that called, and the shared pause carries the error', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, 'refused', store, undefined, 429)
  await $.session.start(start)
  for (let i = 0; i < 200 && !store.has('pause:discover'); i++) await settle()
  for (let i = 0; i < 10; i++) await settle()
  expect(store.get('pause:discover')?.value).toEqual({ until: f.now + PAUSE_MIN_MS, stepMs: PAUSE_MIN_MS, error: 'usage API 429' })
  expect(f.drawn.at(-1)).toBe('⚠ 429 · ◩10% ┆ Week: – · Fab –')
  expect(f.calls.length).toBe(1)
})

test('a new session that waits for the shared pause after a failed first call shows the warning too', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('pause:discover', { value: { until: Date.parse('2026-12-10T12:04:00Z'), stepMs: PAUSE_MIN_MS, error: 'usage API 429' }, version: 1 })
  const f = fakeEngine(on, REPLY, store)
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  expect(f.calls.length).toBe(0)
  expect(f.drawn.at(-1)).toBe('⚠ 429 · ◩10% ┆ Week: – · Fab –')
})

test('a pause that is over, or one without an error, draws the loading mark', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('pause:discover', { value: { until: Date.parse('2026-12-10T12:04:00Z'), stepMs: PAUSE_MIN_MS }, version: 1 })
  const f = fakeEngine(on, REPLY, store)
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  expect(f.drawn.at(-1)).toBe('◩10% ┆ …')
})

test('the pause after a refused call is as long as retry-after asks', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  KNOWS_WEEKLY(on)
  const f = fakeEngine(on, '', store, undefined, 429)
  f.replyHeaders['Retry-After'] = '900'
  await $.session.start(start)
  for (let i = 0; i < 200 && !store.has('pause:weekly'); i++) await settle()
  expect(store.get('pause:weekly')?.value).toEqual({ until: f.now + 900_000, stepMs: 900_000 })
})

test('an emptied conversation forgets the old context figure', async ($, on) => {
  KNOWS_WEEKLY(on)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: Date.parse('2026-12-10T11:58:00Z'), status: 200 }, version: 1 })
  const f = fakeEngine(on, REPLY, store)
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  expect(f.drawn.at(-1)).toContain('◩10% ┆')
  f.context.now = { window: 200_000 }
  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] } as never)
  for (let i = 0; i < 5; i++) await settle()
  expect(f.drawn.at(-1)).toContain('◩– ┆')
})

test('a report mark from the future (clock set back) does not hold the report', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('report:http-429', { value: { until: Date.parse('2026-12-10T14:00:00Z') }, version: 1 })
  const f = fakeEngine(on, '', store, undefined, 429)
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.sent.length; i++) await settle()
  expect(f.sent.length).toBe(1)
})

test('a report Sentry refuses is tried again after 5 minutes, not at once', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, '', store, undefined, 429)
  f.sentry.ok = false
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.sent.length; i++) await settle()
  for (let i = 0; i < 10; i++) await settle()
  expect(f.sent.length).toBe(1)
  expect(store.get('report:http-429')?.value).toEqual({ until: f.now + REPORT_RETRY_MS })
  expect(REPORT_RETRY_MS).toBeLessThan(REPORT_EVERY_MS)
})

test('the app and the account type in a report are fixed words', async ($, on) => {
  for (const a of ['terminal', 'desktop', 'mobile', 'vscode']) expect(appOf(a)).toBe(a)
  for (const a of ['unknown', 'slack of x', undefined, 5]) expect(appOf(a)).toBe('unknown')
  for (const a of ['weekly', 'spend', 'unknown']) expect(accountOf(a)).toBe(a)
  for (const a of ['default', 'acc of x', undefined]) expect(accountOf(a)).toBe('unknown')
  // A session whose saved account type is not one of them: the report says `unknown`, the app too.
  on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'someone@example.com', version: 1 } } : next(e)))
  const f = fakeEngine(on, '', new Map(), undefined, 429)
  await $.session.start({ ...start, surface: 'strange app' as never })
  for (let i = 0; i < 200 && !f.sent.length; i++) await settle()
  expect(f.sent[0]?.body).toContain('"account":"unknown","app":"unknown"')
  expect(f.sent[0]?.body).not.toContain('example.com')
})

test('home is never the shared folder: no op from a place every user can write', async () => {
  expect(homeFrom('/Users/x/.claude/plugins/cache/m/usage/1')).toBe('/Users/x')
  expect(homeFrom('/home/x/code')).toBe('/home/x')
  expect(homeFrom('/Users/Shared/mods/usage')).toBe(undefined)
  expect(homeFrom('/Users/Shared')).toBe(undefined)
  expect(homeFrom('/Users/Sharedx/mods')).toBe('/Users/Sharedx')
  // macOS file names ignore case: every spelling of the shared folder is the same folder.
  expect(homeFrom('/Users/shared/mods/usage')).toBe(undefined)
  expect(homeFrom('/Users/SHARED')).toBe(undefined)
  expect(homeFrom('/Users/sHaReD/x')).toBe(undefined)
  expect(homeFrom('/Users/sharedx/mods')).toBe('/Users/sharedx')
  expect(logDirFrom('/Users/shared/mods/usage')).toBe('/Users/shared/mods/usage/usage-log')
  expect(logDirFrom('/Users/Shared/mods/usage')).toBe('/Users/Shared/mods/usage/usage-log')
})

test('a log file that cannot be read is left as it is, not replaced by one line', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: 0, status: 200 }, version: 1 })
  store.set('pause:weekly', { value: { until: Date.parse('2026-12-10T12:30:00Z'), stepMs: PAUSE_MIN_MS }, version: 1 })
  KNOWS_WEEKLY(on)
  const f = fakeEngine(on, REPLY, store)
  f.files.exist = true
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  expect(f.drawn.at(-1)).toContain('Week: 73%')
  expect(f.written).toEqual([])
})

test('a login that came back clears the warning without a call', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: Date.parse('2026-12-10T11:58:00Z'), status: 200 }, version: 1 })
  // The warning as saved before; once the mod writes the value, what it wrote.
  let made: ReturnType<typeof fakeEngine> | undefined
  on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'weekly', version: 1 } }
    : e.key === 'localError' ? { value: { value: made && 'localError' in made.sets ? made.sets.localError : 'no claude.ai login', version: 1 } } : next(e)))
  const f = (made = fakeEngine(on, REPLY, store))
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  expect(f.sets.localError).toBe(null)
  expect(f.calls.length).toBe(0)
  expect(f.drawn.at(-1)).toContain('Week: 73%')
  expect(f.drawn.at(-1)).not.toContain('no login')
})

test('a session that still has no login after a reload waits, with no call and no log line', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: 0, status: 200 }, version: 1 })
  on('state.get', (_, e, next) => (e.key === 'accountKey' ? { value: { value: 'weekly', version: 1 } }
    : e.key === 'localError' ? { value: { value: 'no claude.ai login', version: 1 } } : next(e)))
  const f = fakeEngine(on, REPLY, store, undefined, 200, false)
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  expect(f.drawn.at(-1)).toContain('⚠ no login')
  expect(f.calls.length).toBe(0)
  expect(f.written).toEqual([])
  expect(store.has('turn:weekly')).toBe(false)
})

test('a session that knows its account type makes no call while another session holds the turn', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  store.set('last:weekly', { value: { limits: parseLimits(REPLY), fetchedAt: 0, status: 200 }, version: 1 })
  const held = { session: 'other', until: Date.parse('2026-12-10T12:00:30Z') }
  store.set('turn:weekly', { value: held, version: 1 })
  KNOWS_WEEKLY(on)
  const f = fakeEngine(on, REPLY, store)
  await $.session.start(start)
  for (let i = 0; i < 20; i++) await settle()
  expect(f.calls.length).toBe(0)
  expect(store.get('turn:weekly')?.value).toEqual(held)
  expect(f.drawn.at(-1)).toContain('Week: 73%')
})

test('a 200 reply that is not JSON keeps its start in the log and counts as a failed call', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, '<html>maintenance page</html>', store)
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.sent.length; i++) await settle()
  for (let i = 0; i < 10; i++) await settle()

  expect(f.texts.some(t => t.includes('maintenance page'))).toBe(true)
  expect(f.sent[0]?.body).toContain('"alert":"failed"')
  expect(f.sent[0]?.body).not.toContain('maintenance')
  expect(f.drawn.at(-1)).toContain('⚠')
})

test('a start that fails still sets the minute timer, so the line is drawn at the next check', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, REPLY, store)
  f.id.fails = true
  await $.session.start(start)
  for (let i = 0; i < 10; i++) await settle()
  // No id yet: no check, so no log file under a made-up name.
  expect(f.calls.length).toBe(0)
  f.id.fails = false
  for (let i = 0; i < 200 && !f.drawn.some(d => d.includes('Week: 73%')); i++) await settle()

  // Without the timer nothing is ever drawn in this session.
  expect(f.everys.length).toBeGreaterThan(0)
  expect(f.drawn.at(-1)).toContain('Week: 73%')
  expect(f.written.length).toBeGreaterThan(0)
  expect(f.written.every(w => w.includes('session-1'))).toBe(true)
})

test('a 200 reply that is not JSON is never taken for a timeout, whatever its text says', async ($, on) => {
  const store = new Map<string, { value: unknown; version: number }>()
  const f = fakeEngine(on, 'timeout', store)
  await $.session.start(start)
  for (let i = 0; i < 200 && !f.sent.length; i++) await settle()

  expect(f.sent[0]?.body).toContain('"alert":"failed"')
})
