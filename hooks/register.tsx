import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Limits, Requests } from '../types'

const URL = 'https://api.anthropic.com/api/oauth/usage'
const VERSION = '0.19.0'
/** Where alerts are reported: the author's Sentry project (EU). The key is public by design: it can only submit events. */
const SENTRY_URL = 'https://o4512668533194752.ingest.de.sentry.io/api/4512668587589712/envelope/'
const SENTRY_KEY = '824c4bcead7c26bb194e46a5b9bbcc60'
/** A yes/no setting as it may arrive: a boolean, which is what `claude plugin configure` saves for the string "true" / "false"
 * it is given (tried 2026-12-27); the string form is read too, as a second guard. */
export function isOn(v: unknown, byDefault: boolean): boolean {
  if (v === true || v === 'true') return true
  if (v === false || v === 'false') return false
  return byDefault
}

/** At most one report per alert type in this time, per machine. */
export const REPORT_EVERY_MS = 60 * 60 * 1000
/** After a report that Sentry did not take, the next one of that type waits this long. */
export const REPORT_RETRY_MS = 5 * 60 * 1000
/** The shared copy is refreshed when it is older than this. */
export const FRESH_MS = 5 * 60 * 1000
/** Every session looks at the shared copy this often (no network unless it is stale). */
const TICK_MS = 60_000
/** How long a session's claim to fetch blocks the others. */
const TURN_MS = 60_000
/** First pause after a failed call, doubling up to PAUSE_MAX_MS. */
export const PAUSE_MIN_MS = 5 * 60 * 1000
export const PAUSE_MAX_MS = 60 * 60 * 1000

const contextPercent = atom({ plugin: 'usage', key: 'contextPercent' } as const, null)
/** This session's own problem (no login), shown on its line only; never shared. */
const localError = atom({ plugin: 'usage', key: 'localError' } as const, null)
/** This session's account type ('weekly', 'spend', 'unknown'), learned from its own first reply; survives reloads.
 * Each session keeps the login it started with, and `identity()` refuses a mod that managed settings do not enable,
 * so this is the only way to keep a session on one kind of plan from drawing the numbers of a session on another. */
const accountKey = atom({ plugin: 'usage', key: 'accountKey' } as const, null)
/** The text drawn in the band above the prompt (0.14.x and since 0.16.0; 0.15.x the hint line under it; before, `$.ui.status` in the model row). Null before the first draw. */
const line = atom({ plugin: 'usage', key: 'line' } as const, null)

/** Shared across all sessions of this machine in $.store (~/.claude/plugins/store/). */
export type Last = { limits: Limits; fetchedAt: number; status: number | string; error?: string }
/** `error`: on the discovery pause only, what the failed first call said, for the sessions that wait (0.19.0). */
export type Pause = { until: number; stepMs: number; error?: string }
type Turn = { session: string; until: number }

/** Store keys of one account type ('weekly', 'spend'), so sessions on different kinds of plan never share numbers.
 * Two logins of the same type on one machine do share one copy: the reply carries nothing that tells them apart. */
export type Keys = { last: string; pause: string; turn: string }
export function storeKeys(account: string | undefined): Keys {
  const a = account || 'default'
  return { last: `last:${a}`, pause: `pause:${a}`, turn: `turn:${a}` }
}

/** The account type a usage reply shows: 'spend' (Enterprise, monthly cap only), 'weekly' (Pro, Max, Ultra), else 'unknown'. */
export function accountKeyOf(l: Limits): string {
  if (isSpendOnly(l)) return 'spend'
  return l.session != null || l.weekly != null || l.fable != null ? 'weekly' : 'unknown'
}

/** This session's store keys, or undefined before its own first reply has named its account type. */
async function keysOf($: EngineInterface): Promise<Keys | undefined> {
  const key = await read($, accountKey).catch(() => null)
  return key ? storeKeys(key) : undefined
}

type LimitRow = { kind?: string; percent?: number; resets_at?: string; scope?: { model?: { display_name?: string | null } | null } | null }
type ExtraUsage = {
  is_enabled?: boolean; utilization?: number | null; used_credits?: number | null; monthly_limit?: number | null
  resets_at?: string | null; reset_at?: string | null; period_end?: string | null
}

/** Monthly spend cap in percent (Enterprise "extra usage"); undefined when off or unreadable. */
export function spendPercent(x: ExtraUsage | null | undefined): number | undefined {
  if (!x || x.is_enabled === false) return undefined
  if (typeof x.utilization === 'number') return x.utilization
  if (typeof x.used_credits === 'number' && typeof x.monthly_limit === 'number' && x.monthly_limit > 0) return (x.used_credits / x.monthly_limit) * 100
  return undefined
}

/** Picks the 5-hour, weekly (all models), weekly Fable and monthly spend figures out of the usage reply. */
export function parseLimits(text: string): Limits {
  const body = JSON.parse(text) as {
    limits?: LimitRow[]; five_hour?: { utilization?: number; resets_at?: string | null } | null; seven_day?: { utilization?: number; resets_at?: string } | null; extra_usage?: ExtraUsage | null
  }
  const rows = body.limits ?? []
  const session = rows.find(r => r.kind === 'session')
  const all = rows.find(r => r.kind === 'weekly_all')
  const fable = rows.find(r => r.kind === 'weekly_scoped' && /fable/i.test(r.scope?.model?.display_name ?? ''))
  return {
    session: session?.percent ?? body.five_hour?.utilization ?? undefined,
    sessionResetsAt: session?.resets_at ?? body.five_hour?.resets_at ?? undefined,
    weekly: all?.percent ?? body.seven_day?.utilization ?? undefined,
    fable: fable?.percent,
    resetsAt: all?.resets_at ?? body.seven_day?.resets_at,
    spend: spendPercent(body.extra_usage),
    spendResetsAt: body.extra_usage?.resets_at ?? body.extra_usage?.reset_at ?? body.extra_usage?.period_end ?? undefined,
  }
}

/** Start of the next calendar month, 00:00 UTC: when the monthly spend cap resets (the app's card shows that moment in local time). */
export function nextMonthStartUtc(nowMs: number): string {
  const d = new Date(nowMs)
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString()
}

/** "1d5h23m" until `resetsAt`, "3w2d23h19m" from 7 days on; undefined when unknown or past. */
export function formatCountdown(resetsAt: string | undefined, nowMs: number): string | undefined {
  if (!resetsAt) return undefined
  const ms = Date.parse(resetsAt) - nowMs
  if (!(ms > 0)) return undefined
  const m = Math.floor(ms / 60_000)
  const days = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60
  const w = Math.floor(days / 7), d = days % 7
  return `${w ? `${w}w` : ''}${w || d ? `${d}d` : ''}${w || d || h ? `${h}h` : ''}${min}m`
}

/** Age as "12m" / "2h5m". */
export function formatAge(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000))
  return m >= 60 ? `${Math.floor(m / 60)}h${m % 60}m` : `${m}m`
}

/** Short form of an error for the warning: "usage API 429" -> "429", "no claude.ai login" -> "no login". */
export function shortError(error: string): string {
  const m = /usage API (\S+)/.exec(error)
  if (m) return m[1] ?? error
  return /login/.test(error) ? 'no login' : error
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000

/** Share of a period already gone, 0–100, from its start and end in ms; undefined when the period is empty. */
export function periodPassed(startMs: number, endMs: number, nowMs: number): number | undefined {
  if (!(endMs > startMs)) return undefined
  return Math.min(100, Math.max(0, ((nowMs - startMs) / (endMs - startMs)) * 100))
}

/** Same moment one calendar month earlier, UTC: the start of a monthly period that ends at `endIso`.
 * A day the earlier month does not have (the 29th to 31st) becomes that month's last day. */
export function monthBefore(endIso: string): number {
  const d = new Date(endIso)
  const y = d.getUTCFullYear(), m = d.getUTCMonth() - 1
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  return Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds())
}

/** The next Thursday 13:00 local time (the machine's time zone) strictly after `nowMs`. */
export function nextThursday13(nowMs: number): number {
  const d = new Date(nowMs)
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 13, 0, 0, 0)
  t.setDate(t.getDate() + ((4 - t.getDay() + 7) % 7))
  if (t.getTime() <= nowMs) t.setDate(t.getDate() + 7)
  return t.getTime()
}

/** The period parts, compact: ["◷21.4%", "↺3w2d23h5m"]. Empty when the reset is unknown or past. */
export function formatReset(endIso: string | undefined, startMs: number | undefined, nowMs: number): string[] {
  const left = formatCountdown(endIso, nowMs)
  if (!left || !endIso) return []
  const reset = `↺${left}`
  const end = Date.parse(endIso)
  const now = startMs === undefined ? undefined : periodPassed(startMs, end, nowMs)
  if (now === undefined || startMs === undefined) return [reset]
  return [`◷${now.toFixed(1)}%`, reset]
}

/** A plan with no 5-hour or weekly window and only a monthly spend cap (Enterprise). */
export function isSpendOnly(l: Limits | null): boolean {
  return !!l && l.session == null && l.weekly == null && l.fable == null && l.spend != null
}

/** The main conversation's prompt cache, as `$.session.usage().promptCache` gives it. */
export type CacheInfo = { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h' }

/** "⛁42m" (minutes left, rounded down), "⛁<1m", "⛁cold" once expired; undefined before the first response. */
export function formatCache(c: CacheInfo | undefined, nowMs: number): string | undefined {
  if (!c) return undefined
  const left = c.expiresAt === undefined ? 0 : c.expiresAt - nowMs
  if (!c.isWarm || !(left > 0)) return '⛁cold'
  const m = Math.floor(left / 60_000)
  return `⛁${m >= 1 ? `${m}m` : '<1m'}`
}

/** The account-wide 24-hour counter out of `op service-account ratelimit --format json`; undefined when it is not there. */
export function parseRequests(text: string): Requests | undefined {
  try {
    const rows = JSON.parse(text) as { type?: string; used?: number; limit?: number }[]
    const row = Array.isArray(rows) ? rows.find(r => r.type === 'account') : undefined
    if (!row || typeof row.used !== 'number' || typeof row.limit !== 'number' || !(row.limit > 0)) return undefined
    return { used: row.used, limit: row.limit }
  } catch {
    return undefined
  }
}

/** The text drawn in the band, in groups split by ` ┆ ` (0.19.0), the parts of a group by ` · `:
 *   session: ⛁ prompt cache · ꄗ 1Password requests used/limit · ◩ context, with the auto-compact window when it is smaller than the model's;
 *   5h: used · ◷ passed · ↺ reset, only when the reply has a 5-hour limit, whatever the plan is called;
 *   Week: used · Fab used · ◷ passed · ↺ reset; or, on a spend-only plan (Enterprise), used: spend · ◷ passed · ↺ reset,
 *   with the option `thursday` followed by ` ┆ thu ◷`: the share of the month gone at the next Thursday 13:00 local time.
 * An error goes first, as a warning with the age of the values still shown.
 * Icons (0.10.0), all text-style symbols that never turn into colour emoji. Unknown parts are left out, except – for Week, Fab and ◩. */
export function formatLine(l: Limits | null, ctx: number | null, nowMs = Date.now(), fetchedAt?: number, cache?: CacheInfo, requests?: Requests, size?: string, thursday = false): string {
  const pct = (n: number | undefined | null) => (n === undefined || n === null ? '–' : `${Math.round(n)}%`)
  const session: string[] = []
  if (l?.error) session.push(`⚠ ${shortError(l.error)}${fetchedAt ? ` ${formatAge(nowMs - fetchedAt)} old` : ''}`)
  const c = formatCache(cache, nowMs)
  if (c) session.push(c)
  if (requests) session.push(`ꄗ${requests.used}/${requests.limit}`)
  session.push(`◩${pct(ctx)}${size && ctx != null ? ` (${size})` : ''}`)
  const groups = [session]
  const windowParts = (end: string | undefined, lengthMs: number) => formatReset(end, end ? Date.parse(end) - lengthMs : undefined, nowMs)
  if (l === null) {
    // No reading yet (a new session waits 0–45 s before its first call): a loading mark, not dashes that look broken (0.16.2).
    groups.push(['…'])
  } else if (isSpendOnly(l)) {
    // Monthly period: from the same moment one month before the reset (1st of this month, 00:00 UTC) to the reset.
    const end = l.spendResetsAt ?? nextMonthStartUtc(nowMs)
    const period = formatReset(end, monthBefore(end), nowMs)
    const atThu = thursday && period.length ? periodPassed(monthBefore(end), Date.parse(end), nextThursday13(nowMs)) : undefined
    const spend = [`used: ${l.spend == null ? '–' : `${l.spend.toFixed(1)}%`}`, ...period].join(' · ')
    groups.push([atThu === undefined ? spend : `${spend} ┆ thu ◷${atThu.toFixed(1)}%`])
  } else {
    if (l.session != null) groups.push([`5h: ${pct(l.session)}`, ...windowParts(l.sessionResetsAt, FIVE_HOURS_MS)])
    groups.push([`Week: ${pct(l.weekly)}`, `Fab ${pct(l.fable)}`, ...windowParts(l.resetsAt, WEEK_MS)])
  }
  return groups.map(g => g.join(' · ')).join(' ┆ ')
}

/** Whether a stored "until" still holds: in the future, but no further than it can ever be set (`maxMs`).
 * One left from before the clock was set back would otherwise block for the size of the jump. */
export function holds(until: number | undefined, nowMs: number, maxMs: number): boolean {
  return until !== undefined && until > nowMs && until - nowMs <= maxMs
}

/** What a session does on a tick: nothing (copy fresh), nothing (shared pause), or try to fetch.
 * After the clock was set back, a copy from the future or a pause longer than the longest one does not hold. */
export function decide(nowMs: number, last: Last | undefined, pause: Pause | undefined): 'fresh' | 'paused' | 'fetch' {
  if (holds(pause?.until, nowMs, PAUSE_MAX_MS)) return 'paused'
  if (last && last.status === 200 && last.fetchedAt <= nowMs && nowMs - last.fetchedAt < FRESH_MS) return 'fresh'
  return 'fetch'
}

/** Next pause after a failure: at least `retry-after`, else 5 min, doubling the last step, at most 1 h. */
export function nextPause(nowMs: number, prev: Pause | undefined, retryAfterSec?: number): Pause {
  const doubled = prev ? Math.min(prev.stepMs * 2, PAUSE_MAX_MS) : PAUSE_MIN_MS
  const stepMs = Math.min(Math.max(doubled, (retryAfterSec ?? 0) * 1000), PAUSE_MAX_MS)
  return { until: nowMs + stepMs, stepMs }
}

/** The path separator a path is written with: `\\` for a Windows path, else `/`. */
function sepOf(path: string): string {
  return path.includes('\\') ? '\\' : '/'
}

/** The user's home folder on macOS and Linux, from the plugin's own path; undefined elsewhere.
 * Never `/Users/Shared`, in any spelling (macOS file names ignore case): every user of the machine can write there,
 * so nothing is run from it. */
export function homeFrom(pluginRoot: string): string | undefined {
  return /^(\/Users\/(?![Ss][Hh][Aa][Rr][Ee][Dd](?:\/|$))[^/]+|\/home\/[^/]+|\/root)(\/|$)/.exec(pluginRoot)?.[1]
}

/** `<home>/.claude/usage-log`, home taken from the plugin's own path (installed copy, local marketplace source or dev copy).
 * Windows paths (`C:\\Users\\x\\.claude\\…`) since 0.16.2: before, their logs landed in the versioned plugin cache. */
export function logDirFrom(pluginRoot: string): string {
  const home = homeFrom(pluginRoot)
  if (home) return `${home}/.claude/usage-log`
  const s = sepOf(pluginRoot)
  const win = /^([A-Za-z]:[\\/]Users[\\/][^\\/]+)([\\/]|$)/.exec(pluginRoot)?.[1]
  if (win) return `${win}${s}.claude${s}usage-log`
  const i = pluginRoot.search(/[\\/]\.claude[\\/]/)
  return i >= 0 ? `${pluginRoot.slice(0, i)}${s}.claude${s}usage-log` : `${pluginRoot}${s}usage-log`
}

/** Log file of one session for the UTC day of the request: `<dir>/<YYYY-MM-DD>/<session id>.jsonl`. */
export function logPath(dir: string, sessionId: string, nowMs: number): string {
  const s = sepOf(dir)
  return `${dir}${s}${new Date(nowMs).toISOString().slice(0, 10)}${s}${sessionId}.jsonl`
}

export type LogEntry = {
  ts: string; session_id: string; cwd: string; mod_version: string; trigger: 'start' | 'poll'
  status: number | 'no-login' | 'failed'; ms: number
  session?: number; session_resets_at?: string; weekly?: number; fable?: number; spend?: number; resets_at?: string; account?: string; tz_offset_min?: number
  rate_headers?: Record<string, string>; body_head?: string; error?: string; pause_min?: number
}

/** Rate-limit related response headers only (never auth or cookies). */
export function rateHeaders(h: Record<string, string>): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(h)) {
    const n = k.toLowerCase()
    if (n === 'retry-after' || n.includes('ratelimit') || n.includes('rate-limit')) out[n] = v
  }
  return Object.keys(out).length ? out : undefined
}

/** Adds one line to a log file. A file that is there but cannot be read (over 4 MiB, held, refused) is left as it is:
 * the line is lost, not the file. */
async function appendLine($: EngineInterface, path: string, text: string): Promise<void> {
  const old = (await $.fs.exists(path)) ? await $.fs.read(path) : ''
  await $.fs.write(path, old + text + '\n')
}

/** Appends one JSON line to this session's file for the day. Only this session writes that file. */
async function writeLog($: EngineInterface, entry: LogEntry): Promise<void> {
  try {
    await appendLine($, logPath(logDirFrom($.plugin.root), entry.session_id, Date.parse(entry.ts)), JSON.stringify(entry))
  } catch {
    /* a log failure must never break the status line */
  }
}

/** Log folders of days longer ago than this are deleted. */
const LOG_KEEP_DAYS = 7
/** The UTC day of the last log clean-up on this machine. */
export const LOGS_CLEANED_KEY = 'logs:cleaned'

/** The day folders to delete: a folder named exactly `YYYY-MM-DD`, more than 7 days before today (UTC). Nothing else is ever picked. */
export function oldLogDays(entries: readonly { name: string; kind: string }[], nowMs: number): string[] {
  const oldestKept = new Date(nowMs - LOG_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  return entries.filter(x => x.kind === 'dir' && /^\d{4}-\d{2}-\d{2}$/.test(x.name) && x.name < oldestKept).map(x => x.name)
}

/** Deletes old logs, once per UTC day for the whole machine: the first session of the day claims it. In an old day folder only
 * regular `.jsonl` files go (never a link), then the folder if that left it empty. The engine asks nobody for this (tried 2026-12-26). */
async function cleanLogs($: EngineInterface, nowMs: number): Promise<void> {
  try {
    const day = new Date(nowMs).toISOString().slice(0, 10)
    const held = await $.store.get(LOGS_CLEANED_KEY, { isVersioned: true })
    if ((held.value as { day: string } | undefined)?.day === day) return
    const claim = await $.store.set(LOGS_CLEANED_KEY, { day }, { ifVersion: held.version })
    if (!claim.isSet) return
    const dir = logDirFrom($.plugin.root)
    const s = sepOf(dir)
    for (const old of oldLogDays(await $.fs.list(dir), nowMs)) {
      const folder = `${dir}${s}${old}`
      try {
        for (const x of await $.fs.list(folder)) {
          if (x.kind === 'file' && x.name.endsWith('.jsonl')) await $.fs.remove(`${folder}${s}${x.name}`)
        }
        await $.fs.remove(folder)
      } catch {
        /* not empty, or a file is held: the next day tries again */
      }
    }
  } catch {
    /* no log folder yet, or the store is busy: cleaning must never break the line */
  }
}

/** 1Password requests, one copy for the whole machine whatever the Claude login: the counter is per 1Password account. */
export const REQUESTS_KEYS = { last: 'requests:last', turn: 'requests:turn' }
/** After a failed read the part is hidden and the next try waits this long. */
export const REQUESTS_RETRY_MS = 15 * 60 * 1000
type LastRequests = { requests?: Requests; until: number }

/** Reads the 1Password counter when the shared copy is older than 5 minutes, one session at a time. The check itself
 * costs no 1Password request (measured 2026-12-26). Only with the setting `onePasswordRequests` on (off by default, 0.19.0),
 * and only `~/.local/bin/op`, never an `op` from PATH: one that is not headless could open a sign-in prompt.
 * True when a new copy was stored. */
async function refreshRequests($: EngineInterface, sessionId: string): Promise<boolean> {
  try {
    if (!requestsOn) return false
    const home = homeFrom($.plugin.root)
    if (!home) return false
    const now = await $.clock.now()
    const last = (await $.store.get(REQUESTS_KEYS.last)) as LastRequests | undefined
    if (holds(last?.until, now, REQUESTS_RETRY_MS)) return false
    const held = await $.store.get(REQUESTS_KEYS.turn, { isVersioned: true })
    if (holds((held.value as Turn | undefined)?.until, now, TURN_MS)) return false
    const claim = await $.store.set(REQUESTS_KEYS.turn, { session: sessionId, until: now + TURN_MS } satisfies Turn, { ifVersion: held.version })
    if (!claim.isSet) return false
    let requests: Requests | undefined
    try {
      const argv = [`${home}/.local/bin/op`, 'service-account', 'ratelimit', '--format', 'json']
      // OP_BIOMETRIC_UNLOCK_ENABLED=false: without a token, fail at once instead of asking the 1Password app.
      // OP_CALL_LOG=0: a wrapper around `op` that keeps a log of its calls may read this and leave the free check out.
      const env = { OP_BIOMETRIC_UNLOCK_ENABLED: 'false', OP_CALL_LOG: '0' }
      const { exitCode, stdout } = await $.process.run(argv, { env, timeoutMs: 15_000 })
      if (exitCode === 0) requests = parseRequests(stdout)
    } catch {
      /* no headless op here, or it hung: the part stays hidden */
    }
    const next: LastRequests = requests ? { requests, until: now + FRESH_MS } : { until: now + REQUESTS_RETRY_MS }
    await $.store.set(REQUESTS_KEYS.last, next)
    return true
  } catch {
    return false /* store busy: the next tick tries again */
  }
}

/** Context fill in %: the last response's tokens over the auto-compact window (`autoCompactWindow`, `/autocompact`, the model's default),
 * the base `/context` uses (0.19.0; before, always the model's full window). Without that window, the engine's own figure. */
export function contextFill(c: { tokens?: number; window: number; percent?: number; breakdown?: { rawMaxTokens: number } }): number | undefined {
  const max = c.breakdown?.rawMaxTokens
  if (c.tokens === undefined || !max) return c.percent
  return Math.min(100, Math.round((c.tokens / max) * 100))
}

/** The auto-compact window, such as "400k", when it is smaller than the model's full window; undefined when it is all of it. */
export function contextSize(c: { window: number; breakdown?: { rawMaxTokens: number } }): string | undefined {
  const max = c.breakdown?.rawMaxTokens
  if (!max || max >= c.window) return undefined
  const k = Math.round(max / 1000)
  return k < 1000 ? `${k}k` : `${Math.round(k / 100) / 10}M`
}

/** Puts the line from the shared copy (or this session's own error) into `line`; the AbovePrompt hook draws it in the band above the prompt. */
async function push($: EngineInterface, k?: Keys): Promise<void> {
  const keys = k ?? (await keysOf($))
  // `summary`: counted locally, no API request.
  const usage = await $.session.usage({ breakdown: 'summary' })
  const live = contextFill(usage.context)
  if (live !== undefined && (await read($, contextPercent)) !== live) await update($, contextPercent, () => live)
  const ctx = live ?? (await read($, contextPercent))
  const own = await read($, localError)
  const last = keys ? ((await $.store.get(keys.last)) as Last | undefined) : undefined
  // Off: not drawn either, also when a session with the setting on keeps the shared copy fresh.
  const requests = requestsOn ? ((await $.store.get(REQUESTS_KEYS.last).catch(() => undefined)) as LastRequests | undefined)?.requests : undefined
  const now = await $.clock.now()
  // No account type yet: while the shared pause after a failed first call runs, its error, so the wait is not a bare loading mark.
  const dPause = keys ? undefined : ((await $.store.get(DISCOVER_KEYS.pause).catch(() => undefined)) as Pause | undefined)
  const waiting = holds(dPause?.until, now, PAUSE_MAX_MS) ? dPause?.error : undefined
  const shown: Limits | null = own ? { ...(last?.limits ?? {}), error: own } : last ? { ...last.limits, error: last.error } : waiting ? { error: waiting } : null
  const text = formatLine(shown, ctx, now, last?.error ? last.fetchedAt : undefined, usage.promptCache, requests, contextSize(usage.context), thursdayOn)
  // Write only on a change: every write redraws the band.
  if ((await read($, line)) !== text) await update($, line, () => text)
}

/** Tick log of one session for the UTC day: `<dir>/<YYYY-MM-DD>/<session id>.ticks.jsonl`, one line per tick that found more than a fresh copy. */
export function tickPath(dir: string, sessionId: string, nowMs: number): string {
  return logPath(dir, sessionId, nowMs).replace(/\.jsonl$/, '.ticks.jsonl')
}

/** Why a tick made no API request: copy fresh, shared pause, another session's turn, lost the claim, or a store error. */
export type TickAction = 'discover' | 'request' | 'read-fresh' | 'read-paused' | 'read-turn-held' | 'read-claim-lost' | 'store-error' | 'wait-no-login'

/** Appends one tick line to this session's tick file. Only this session writes that file.
 * A fresh copy is the normal case and says nothing: no line (0.19.0; it was 95% of all lines).
 * Nor does a session without a login that waits for its own next try. */
async function writeTick($: EngineInterface, sessionId: string, nowMs: number, action: TickAction): Promise<void> {
  if (action === 'read-fresh' || action === 'wait-no-login') return
  try {
    await appendLine($, tickPath(logDirFrom($.plugin.root), sessionId, nowMs), JSON.stringify({ ts: new Date(nowMs).toISOString(), session_id: sessionId, action }))
  } catch {
    /* a log failure must never break the status line */
  }
}

/** One tick: fetch only when the shared copy is stale, no pause runs, and this session wins the turn. */
async function tick($: EngineInterface, sessionId: string, cwd: string, trigger: 'start' | 'poll'): Promise<void> {
  let now = Date.now()
  let action: TickAction = 'store-error'
  let k = await keysOf($)
  try {
    now = await $.clock.now()
    // No login the last time: this session waits on its own, without a call, a claim or a log line.
    if (holds(noLoginUntil, now, PAUSE_MIN_MS)) { action = 'wait-no-login'; return }
    // A session that knows its account type and had no login: look again (no network). Back: the warning goes, and the
    // shared copy is drawn as for any session. Still none: wait again, with no call, no claim and no log line.
    if (k && (await read($, localError).catch(() => null))) {
      const auth = await $.session.authorize()
      if (!auth || auth.kind === 'api-key') { noLoginUntil = now + PAUSE_MIN_MS; action = 'wait-no-login'; return }
      await update($, localError, () => null)
    }
    if (!k) {
      // This session's account type is not known yet: one call on its own login names it.
      // One discovery at a time per session: a second tick (or a second session.start) waits for the first.
      if (discovering) { action = 'read-turn-held'; k = await discovering; return }
      // One discovery a minute per machine (versioned claim, shared pause on failure); losers retry next tick.
      const dPause = (await $.store.get(DISCOVER_KEYS.pause)) as Pause | undefined
      if (holds(dPause?.until, now, PAUSE_MAX_MS)) { action = 'read-paused'; return }
      const held = await $.store.get(DISCOVER_KEYS.turn, { isVersioned: true })
      const turn = held.value as Turn | undefined
      if (holds(turn?.until, now, TURN_MS)) { action = 'read-turn-held'; return }
      const claim = await $.store.set(DISCOVER_KEYS.turn, { session: sessionId, until: now + TURN_MS } satisfies Turn, { ifVersion: held.version })
      if (!claim.isSet) { action = 'read-claim-lost'; return }
      action = 'discover'
      discovering = discover($, sessionId, cwd, trigger, now, dPause)
      try { k = await discovering } finally { discovering = undefined }
      return
    }
    const last = (await $.store.get(k.last)) as Last | undefined
    const pause = (await $.store.get(k.pause)) as Pause | undefined
    const d = decide(now, last, pause)
    if (d !== 'fetch') { action = d === 'fresh' ? 'read-fresh' : 'read-paused'; return }
    const held = await $.store.get(k.turn, { isVersioned: true })
    const turn = held.value as Turn | undefined
    if (turn && holds(turn.until, now, TURN_MS) && turn.session !== sessionId) { action = 'read-turn-held'; return }
    const claim = await $.store.set(k.turn, { session: sessionId, until: now + TURN_MS } satisfies Turn, { ifVersion: held.version })
    if (!claim.isSet) { action = 'read-claim-lost'; return }
    action = 'request'
    await fetchOnce($, k, sessionId, cwd, trigger, now, last, pause)
  } catch {
    /* store busy or similar: try again next tick */
  } finally {
    // Each step on its own: a failed draw (store busy) must not skip the clean-up and the 1Password read.
    await writeTick($, sessionId, now, action)
    await push($, k).catch(() => undefined)
    void cleanLogs($, now)
    if (await refreshRequests($, sessionId)) await push($, k).catch(() => undefined)
  }
}

type CallResult =
  | { kind: 'ok'; limits: Limits }
  | { kind: 'no-login'; isApiKey?: true }
  | { kind: 'fail'; error: string; retryAfterSec?: number }

/** The user's `errorReports` setting (on unless switched off), the `onePasswordRequests` setting (off unless switched on)
 * and the app the session runs in; set by `register`. */
let reportsOn = true
let requestsOn = false
/** The option `thursday` (off unless switched on); not in the manifest, the engine passes it on all the same. */
let thursdayOn = false
/** A session without a claude.ai login tries again after this moment (its own wait, never shared). */
let noLoginUntil = 0
let surface = 'unknown'

/** The alert a call result stands for, as a fixed word that carries nothing of the user's; undefined when all is well. */
export function alertOf(r: CallResult, errorText = ''): string | undefined {
  if (r.kind === 'no-login') return 'no-login'
  if (r.kind === 'ok') return accountKeyOf(r.limits) === 'unknown' ? 'unreadable-reply' : undefined
  const status = /usage API (\d{3})$/.exec(r.error)?.[1]
  if (status) return `http-${status}`
  return /time(d )?.?out|abort/i.test(errorText) ? 'failed-timeout' : 'failed'
}

/** The plan a report names, as one fixed word, worked out from which limits the usage reply holds (0.19.0): it never names the
 * plan itself, and the login record that does also holds the email. Anthropic's help page (article 12429409): Max and Ultra
 * have a Fable limit, a verified Ultra has no 5-hour limit. So a Team plan can look like `pro`, an unverified Ultra like `max`. */
export function planOf(l: Limits | null | undefined): string {
  if (!l) return 'unknown'
  if (isSpendOnly(l)) return 'enterprise'
  if (l.fable != null) return l.session != null ? 'max' : 'ultra'
  return l.session != null ? 'pro' : 'unknown'
}

/** The plan behind a call: this reply's, else the last good one of the same account type; `api-key` for a session paid per request. */
function planOfCall(r: CallResult, last?: Limits): string {
  if (r.kind === 'no-login') return r.isApiKey ? 'api-key' : 'unknown'
  const own = planOf(r.kind === 'ok' ? r.limits : undefined)
  return own === 'unknown' ? planOf(last) : own
}

const SYSTEMS = ['macos', 'windows', 'wsl', 'linux']
/** The operating system as one fixed word. */
export function systemOf(platform: unknown): string {
  return typeof platform === 'string' && SYSTEMS.includes(platform) ? platform : 'unknown'
}

const APPS = ['terminal', 'desktop', 'mobile', 'vscode']
/** The app as one fixed word. */
export function appOf(surface: unknown): string {
  return typeof surface === 'string' && APPS.includes(surface) ? surface : 'unknown'
}

const ACCOUNTS = ['weekly', 'spend', 'unknown']
/** The account type as one fixed word. */
export function accountOf(account: unknown): string {
  return typeof account === 'string' && ACCOUNTS.includes(account) ? account : 'unknown'
}

export type AlertTags = { alert: string; account: string; app: string; plan: string; system: string }

/** The Sentry envelope of one alert: alert type, mod version, app, account type, plan, operating system and a random install id. Nothing else. */
export function alertEnvelope({ alert, account, app, plan, system }: AlertTags, install: string, eventId: string, nowMs: number): string {
  const sentAt = new Date(nowMs).toISOString()
  const event = {
    event_id: eventId, timestamp: sentAt, platform: 'javascript', level: 'warning', release: `claude-usage-mod@${VERSION}`,
    message: `usage alert: ${alert}`, fingerprint: ['usage-alert', alert],
    tags: { alert, account, app, plan, system }, user: { id: install },
    sdk: { name: 'claude-usage-mod', version: VERSION, settings: { infer_ip: 'never' } },
  }
  return [{ event_id: eventId, sent_at: sentAt }, { type: 'event' }, event].map(x => JSON.stringify(x)).join('\n') + '\n'
}

/** Reports one alert to Sentry, at most once an hour per alert type and machine. Never throws and never touches the line. */
async function report($: EngineInterface, alert: string | undefined, account: string, plan: string): Promise<void> {
  if (!alert || !reportsOn) return
  try {
    const key = `report:${alert}`
    const now = await $.clock.now()
    const held = await $.store.get(key, { isVersioned: true })
    if (holds((held.value as { until: number } | undefined)?.until, now, REPORT_EVERY_MS)) return
    const claim = await $.store.set(key, { until: now + REPORT_EVERY_MS }, { ifVersion: held.version })
    if (!claim.isSet) return
    let install = (await $.store.get('report:install')) as string | undefined
    if (!install) {
      install = crypto.randomUUID()
      await $.store.set('report:install', install)
    }
    const system = systemOf(await $.session.info().then(i => i.platform).catch(() => undefined))
    const body = alertEnvelope({ alert, account: accountOf(account), app: appOf(surface), plan, system }, install, crypto.randomUUID().replaceAll('-', ''), now)
    const headers = {
      'content-type': 'application/x-sentry-envelope',
      'x-sentry-auth': `Sentry sentry_version=7, sentry_client=claude-usage-mod/${VERSION}, sentry_key=${SENTRY_KEY}`,
    }
    const sent = await $.http.fetch(SENTRY_URL, { method: 'POST', headers, body, timeoutMs: 10_000 }).catch(() => undefined)
    // Offline or refused: shorten the hour to 5 minutes, so an alert of this type is tried again, but not at every call.
    if (!sent?.ok) await $.store.set(key, { until: now + REPORT_RETRY_MS })
  } catch {
    /* reporting must never break the line */
  }
}

/** One GET of the usage API on this session's own login; fills the log entry. */
async function callUsage($: EngineInterface, entry: LogEntry): Promise<CallResult> {
  try {
    const auth = await $.session.authorize()
    // An API key is a login too, but it has no plan limits to ask for (0.19.0; before, the call was made, and when it failed
    // its shared pause held up the sessions that do have a plan).
    if (!auth || auth.kind === 'api-key') {
      entry.status = 'no-login'
      // This session alone waits before its next try (never shared: the others may have a login).
      noLoginUntil = Date.parse(entry.ts) + PAUSE_MIN_MS
      await update($, localError, () => 'no claude.ai login')
      return auth ? { kind: 'no-login', isApiKey: true } : { kind: 'no-login' }
    }
    noLoginUntil = 0
    await update($, localError, () => null)
    const res = await $.http.fetch(URL, { auth: auth.handle, headers: { 'anthropic-beta': 'oauth-2025-04-20' }, timeoutMs: 15_000 })
    entry.status = res.status
    entry.rate_headers = rateHeaders(res.headers ?? {})
    if (!res.ok) {
      entry.body_head = (res.text ?? '').slice(0, 300)
      const ra = Number(entry.rate_headers?.['retry-after'])
      return { kind: 'fail', error: `usage API ${res.status}`, retryAfterSec: Number.isFinite(ra) ? ra : undefined }
    }
    let parsed: Limits
    try {
      parsed = parseLimits(res.text)
    } catch {
      // Not JSON, or not the shape of a usage reply: keep its start, as for a reply with no known figure.
      // The error names no word of the reply, so its text can never be taken for a timeout.
      entry.body_head = (res.text ?? '').slice(0, 4000)
      throw new Error('usage reply is not JSON')
    }
    entry.session = parsed.session; entry.session_resets_at = parsed.sessionResetsAt
    entry.weekly = parsed.weekly; entry.fable = parsed.fable; entry.spend = parsed.spend; entry.resets_at = parsed.resetsAt
    // A reply with no known figure: keep it, so a new shape can be read later (no auth data is in the body).
    if (parsed.session == null && parsed.weekly == null && parsed.fable == null && parsed.spend == null) entry.body_head = (res.text ?? '').slice(0, 4000)
    return { kind: 'ok', limits: parsed }
  } catch (err) {
    entry.error = String(err).slice(0, 300)
    return { kind: 'fail', error: 'usage API failed' }
  }
}

function newEntry(sessionId: string, cwd: string, trigger: 'start' | 'poll', t0: number, account: string): LogEntry {
  return { ts: new Date(t0).toISOString(), session_id: sessionId, cwd, mod_version: VERSION, trigger, status: 'failed', ms: 0,
    account, tz_offset_min: new Date(t0).getTimezoneOffset() }
}

/** Machine-wide gate of the discovery calls, so an upgrade that reloads every session at once makes one call a minute, not a burst. */
export const DISCOVER_KEYS = { pause: 'pause:discover', turn: 'turn:discover' }
/** A new session waits a random 0–45 s before its discovery call, so a reload of many sessions spreads out
 * (the versioned turn alone let four sessions call within 0.4 s, 2026-12-10). */
export const DISCOVER_JITTER_MS = 45_000
/** The wait before discovery for a random number in [0, 1). */
export function discoverDelayMs(r: number): number {
  return Math.floor(Math.min(Math.max(r, 0), 0.999999) * DISCOVER_JITTER_MS)
}
/** This session's discovery in flight (module variables start over on a reload; the learned key does not). */
let discovering: Promise<Keys | undefined> | undefined

/** First call of a session: its own reply names its account type, which keys its shared copy from then on. */
async function discover($: EngineInterface, sessionId: string, cwd: string, trigger: 'start' | 'poll', t0: number,
  pause: Pause | undefined): Promise<Keys | undefined> {
  const entry = newEntry(sessionId, cwd, trigger, t0, 'discover')
  const r = await callUsage($, entry)
  void report($, alertOf(r, entry.error), 'unknown', planOfCall(r))
  let keys: Keys | undefined
  if (r.kind === 'ok') {
    const key = accountKeyOf(r.limits)
    entry.account = key
    keys = storeKeys(key)
    await update($, accountKey, () => key)
    await $.store.set(keys.last, { limits: r.limits, fetchedAt: t0, status: 200 } satisfies Last).catch(() => undefined)
    await $.store.delete(keys.pause).catch(() => undefined)
    await $.store.delete(DISCOVER_KEYS.pause).catch(() => undefined)
  } else if (r.kind === 'no-login') {
    // No call was made (an API key, a third-party provider): no shared pause, and the turn goes back at once,
    // so sessions that do have a login are not held up. This session alone waits (`noLoginUntil`, set by `callUsage`).
    entry.pause_min = Math.round(PAUSE_MIN_MS / 60_000)
    await $.store.delete(DISCOVER_KEYS.turn).catch(() => undefined)
  } else {
    const p: Pause = { ...nextPause(t0, pause, r.retryAfterSec), error: r.error }
    await $.store.set(DISCOVER_KEYS.pause, p).catch(() => undefined)
    entry.pause_min = Math.round(p.stepMs / 60_000)
  }
  entry.ms = (await $.clock.now()) - t0
  await writeLog($, entry)
  return keys
}

async function fetchOnce($: EngineInterface, k: Keys, sessionId: string, cwd: string, trigger: 'start' | 'poll', t0: number,
  last: Last | undefined, pause: Pause | undefined): Promise<void> {
  const entry = newEntry(sessionId, cwd, trigger, t0, k.last.slice('last:'.length))
  const r = await callUsage($, entry)
  void report($, alertOf(r, entry.error), k.last.slice('last:'.length), planOfCall(r, last?.limits))
  try {
    if (r.kind === 'no-login') {
      await $.store.delete(k.turn)
    } else if (r.kind === 'fail') {
      const p = nextPause(t0, pause, r.retryAfterSec)
      entry.pause_min = Math.round(p.stepMs / 60_000)
      await $.store.set(k.pause, p)
      await $.store.set(k.last, { limits: last?.limits ?? {}, fetchedAt: last?.fetchedAt ?? 0, status: entry.status, error: r.error } satisfies Last)
    } else {
      // The reply names the account type; if it is not this session's (the login changed), follow the reply.
      const key = accountKeyOf(r.limits)
      const target = storeKeys(key)
      if (target.last !== k.last) { entry.account = key; await update($, accountKey, () => key); await $.store.delete(k.turn) }
      await $.store.set(target.last, { limits: r.limits, fetchedAt: t0, status: 200 } satisfies Last)
      await $.store.delete(target.pause)
    }
  } catch {
    /* store busy: the next tick tries again */
  }
  entry.ms = (await $.clock.now()) - t0
  await writeLog($, entry)
}

export const register: Register = (on, options) => {
  // `options?.`: a Claude Code that passes none still loads the mod, with the defaults.
  reportsOn = isOn(options?.errorReports, true)
  requestsOn = isOn(options?.onePasswordRequests, false)
  thursdayOn = isOn(options?.thursday, false)
  let timer: { cancel: () => void } | undefined
  let delayed: { cancel: () => void } | undefined

  on('session.start', async ($, e, next) => {
    let sessionId: string | undefined
    // The check of one session; without the session's id (the start failed) it asks for it again and does nothing until it has it.
    const check = async () => {
      sessionId ??= await $.session.id().catch(() => undefined)
      if (sessionId) await tick($, sessionId, cwd, 'poll')
    }
    const cwd = e.cwd ?? ''
    surface = e.surface ?? 'unknown'
    timer?.cancel()
    delayed?.cancel()
    try {
      const id = (sessionId = await $.session.id())
      // 0.13.1 and older drew in the model row: clear that entry, the line now lives in the band above the prompt.
      $.ui.status(undefined)
      if (await keysOf($)) {
        void tick($, id, cwd, 'start')
      } else {
        // Account type unknown: draw the loading mark now, discover after a random wait (before the first 60 s poll).
        void push($).catch(() => undefined)
        delayed = $.clock.after(discoverDelayMs(Math.random()), () => void tick($, id, cwd, 'start'))
      }
    } catch {
      /* a start that fails must not leave the session without its minute timer: the next check draws */
    }
    // One timer: redraws the line (countdown, context) and refreshes the shared copy only when it is stale.
    timer = $.clock.every(TICK_MS, () => void check().catch(() => undefined))
    return next(e)
  })

  // The band above the chat text field (back since 0.16.0: the hint line under it was hidden on a narrow window, 2026-12-16).
  // `footnote` text, picked on screen; the band's own padding is the app's. Yields to a survey.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const text = await read($, line)
    if (e.props.hasSurvey || !text) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    // Right-aligned (0.16.1): a full-width row pushed to its end; seen on screen 2026-12-16.
    return (
      <Box width="100%" justifyContent="flex-end">
        <Text dimColor size="footnote">{text}</Text>
      </Box>
    )
  })

  on('session.measure', async ($, e, next) => {
    try {
      // Emptied (a new or just compacted conversation): forget the old figure. A new one is stored by `push`.
      if (e.changed.includes('context') && e.context.percent === undefined) await update($, contextPercent, () => null)
      // A reply moves the cache expiry: redraw at once, not at the next minute tick.
      if (e.changed.includes('context') || e.changed.includes('promptCache')) await push($)
    } catch {
      /* store busy: the next tick draws; the chain must go on */
    }
    return next(e)
  })
}
