interface PerformanceTraceResolution {
  readonly fileReadCount: number
  readonly files: readonly { readonly uri: string }[]
}

interface PerformanceTrace {
  readonly configDiscovery?: {
    readonly configPath: string | null
    readonly directories: readonly string[]
    readonly directoryReadCount: number
  }
  readonly configEvaluation?: { readonly durationMs: number }
  readonly configPath: string | null
  readonly configResolution?: PerformanceTraceResolution
  readonly error?: {
    readonly details: {
      readonly code?: number | string
      readonly message?: string
    }
    readonly stage: string
  }
  readonly eslintEvaluation?: { readonly durationMs: number }
  readonly eslintResolution?: PerformanceTraceResolution
  readonly file: { readonly uri: string }
  readonly fresh: boolean
  readonly lint?: {
    readonly diagnosticCount: number
    readonly durationMs: number
  }
  readonly schemaVersion: number
}
