/** session/sessionResetsAt: the 5-hour limit in % and its reset, absent on plans without one.
 * weekly/fable/resetsAt: weekly plans (Pro, Max, Ultra). spend: monthly spend cap in % (Enterprise "extra usage"), spendResetsAt: its reset when the reply names one. */
export type Limits = { session?: number; sessionResetsAt?: string; weekly?: number; fable?: number; resetsAt?: string; spend?: number; spendResetsAt?: string; error?: string }

/** 1Password service-account requests of the last 24 hours, whole account: used and limit. */
export type Requests = { used: number; limit: number }

declare module 'claude-code' {
  interface PluginState {
    'usage': { contextPercent: number | null; localError: string | null; accountKey: string | null; line: string | null }
  }
}
