/**
 * Types of the simulation contract koralle.sim/v1 (validated in backend/koralle/apps/simulations/engine/contract.py).
 *
 * The engine lives in backend/koralle/apps/simulations/engine. The frontend
 * only builds requests and renders results, so the engine can move from the
 * dev server to Django/Celery without changes here. All times are seconds.
 */

export const CONTRACT = 'koralle.sim/v1'

export type Split = 'AND' | 'XOR' | 'OR'
export type Join = 'AND' | 'XOR'

export interface Downtime {
  start: number
  duration: number
}

export interface SimTask {
  id: string
  label?: string
  time: number
  variance?: number
  capacity?: number
  failChance?: number
  split?: Split
  join?: Join
  moduleId?: string
  downtimes?: Downtime[]
}

export interface SimFlow {
  id?: string
  source: string
  target: string
  weight?: number
}

export interface SimProcess {
  tasks: SimTask[]
  flows: SimFlow[]
  entry?: string[]
  exit?: string[]
  entrySplit?: Split
}

export interface SimSettings {
  parts: number
  interarrival: number
  arrival?: 'fixed' | 'exponential'
  replications: number
  seed: number
  timeSampling?: 'perPart' | 'perRun'
  maxSimTime?: number | null
  eventLog?: boolean
}

export interface SimOverride {
  task: string
  time?: number
  variance?: number
  capacity?: number
  failChance?: number
  split?: Split
  downtimes?: Downtime[]
}

export interface SimParamChange {
  node: string
  key: string
  value: number
}

export interface SimScenario {
  id: string
  label: string
  overrides?: SimOverride[]
  /** Parameter changes for the node logic. */
  params?: SimParamChange[]
}

/** Parameters and formulas per node; outputs with `use` set time, capacity or fail chance of the task with the same id. */
export interface SimLogic {
  nodes: {
    id: string
    alias: string
    inputs: string[]
    params: Record<string, number>
    outputs: { key: string; formula: string; use?: 'time' | 'capacity' | 'failChance' }[]
  }[]
}

export interface SimRequest {
  contract: typeof CONTRACT
  label?: string
  model?: { organization: string; schemaVersion: string; [key: string]: unknown }
  process: SimProcess
  settings: SimSettings
  scenarios: SimScenario[]
  logic?: SimLogic
  /** Saved twin the request was built from (backend links the run to its revision). */
  twin?: string
  /** Built from unpublished draft changes: linked to the model, not to a revision. */
  draft?: boolean
  /** Settings of a resilience check (only for /resilience/). */
  resilience?: Partial<ResilienceConfig>
}

export interface Stat {
  mean: number
  std: number
  min: number
  max: number
  p05: number
  p95: number
}

export type KpiName =
  | 'throughputPerHour'
  | 'leadTime'
  | 'leadTimeP95'
  | 'makespan'
  | 'completed'
  | 'stuck'
  | 'incomplete'
  | 'failures'
  | 'blockedTime'
  | 'bufferTime'
  | 'entryWait'
  | 'wip'

export interface TaskResult {
  id: string
  moduleId: string | null
  label: string
  capacity: number
  utilization: number
  blockedShare: number
  processed: number
  failures: number
  busyTime: number
  blockedTime: number
  /** Waiting inside a buffer (step without processing time). */
  bufferedTime: number
  blockingCaused: number
  downtime: number
  deadEnds: number
  joinWaiting: number
  deadlocked: number
  /** Mean number of parts in the step (processing or blocked). */
  avgOccupied: number
  maxOccupied: number
  bpmnGraphSimScore: number
}

export interface Bottleneck {
  task: string
  moduleId: string | null
  utilization: number
  blockingShare: number
  reason: string
}

export interface ScenarioResult {
  id: string
  label: string
  replications: number
  kpis: Record<KpiName, Stat>
  tasks: TaskResult[]
  flows: { id: string; blockedTime: number }[]
  bottlenecks: Bottleneck[]
  /** Information, e.g. a balanced line without a single bottleneck. */
  notes: string[]
  warnings: string[]
  eventLog?: { t: number; part: number; task: string; event: string }[]
  /** Output values of the node logic in this scenario, per node id. */
  logic?: Record<string, Record<string, number>>
  /** Backlog against the base scenario, for scenarios that add downtimes. */
  disruption?: OutputGap
}

/** How far a disturbed run falls behind the undisturbed one (same seeds) and when it catches up. */
export interface OutputGap {
  start: number
  end: number
  horizon: number
  peakBacklog: Stat
  /** Parts still missing at the horizon (last arrival or end of observation). */
  backlogAtEnd: Stat
  /** Seconds after the disruption until the backlog is closed; null if no replication caught up. */
  recoveryTime: Stat | null
  recoveredShare: number
  /** Mean backlog over time: [seconds, parts]. */
  curve: [number, number][]
}

export interface SimResult {
  contract: string
  engine: EngineDescription
  label: string
  model: Record<string, unknown>
  timeUnit: 's'
  settings: SimSettings
  scenarios: ScenarioResult[]
  warnings: string[]
  durationMs: number
}

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed'

/** Private or shared, and what the caller may do (backend, organizations/sharing.py). */
export interface SharingInfo {
  visibility?: 'private' | 'organization'
  owner?: string | null
  mine?: boolean
  canEdit?: boolean
  canShare?: boolean
  canDelete?: boolean
}

export interface SimRun extends SharingInfo {
  id: string
  organization: string
  status: RunStatus
  label: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  twin?: string | null
  twinRevision?: number | null
  /** Request the run was made from (detail only). */
  request?: SimRequest
  result?: SimResult
  error?: ApiErrorBody
}

/** A run in the list, without result. */
export interface RunSummary extends SharingInfo {
  id: string
  status: RunStatus
  label: string
  twin: string | null
  twinRevision?: number | null
  createdAt: string
  finishedAt?: string | null
  createdBy?: string | null
  scenarios: { id: string; label: string; throughputPerHour: number | null; leadTime: number | null }[]
}

/** Saved scenarios and settings of a model. */
export interface Study extends SharingInfo {
  id: string
  twin: string
  name: string
  scenarios: number
  createdAt: string
  updatedAt: string
  updatedBy: string | null
  config?: { simulation?: object; resilience?: object }
}

export interface EngineDescription {
  name: string
  version: string
  model: string
  contract: string
  timeUnit: string
}

export interface EngineInfo {
  status: 'ok'
  engine: EngineDescription
  limits: { parts: number; replications: number; tasks: number; scenarios: number; work: number }
  features: { bpmnImport: boolean; bpmnExport: boolean; reference: boolean; nodeLogic?: boolean; live?: boolean; liveStream?: boolean; persistence?: boolean; sharing?: boolean }
  server?: string
}

export interface ApiErrorBody {
  code: string
  message: string
  details: { path: string; message: string }[]
}

// ── Live simulation (session that advances step by step) ──

export interface LiveTaskState {
  id: string
  moduleId: string | null
  label: string
  capacity: number
  occupied: number
  /** Parts in service (also while paused by a downtime). */
  working: number
  /** Finished parts waiting for a full successor. */
  blocked: number
  /** Parts waiting to enter this step. */
  queue: number
  down: boolean
  /** End of the current downtime, null if open-ended or none. */
  downUntil: number | null
  time: number
  failChance: number
  processed: number
  failures: number
  utilization: number
}

export type LiveChangeKind = 'downtime' | 'resume' | 'capacity' | 'time' | 'failChance' | 'interarrival'

export interface LiveChange {
  kind: LiveChangeKind
  task?: string
  value?: number
  /** downtime: seconds, omitted = until resumed */
  duration?: number
}

export interface LiveChangeRecord extends LiveChange {
  t: number
  label?: string
}

export interface LiveState {
  id: string
  now: number
  arrived: number
  completed: number
  inSystem: number
  entryQueue: number
  rejected: number
  lost: number
  interarrival: number
  throughputPerHour: number
  leadTime: number | null
  events: number
  /** The step hit the event limit; the clock was held back. */
  limited: boolean
  tasks: LiveTaskState[]
  flows: { id: string; blocked: number }[]
  changes: LiveChangeRecord[]
  /** Part movements during the last advance (sampled when there are many), for the token animation. */
  moves: { t: number; flow: string }[]
  movesTotal: number
  /** Server clock (streamed sessions). */
  running?: boolean
  speed?: number
  /** People connected to this session. */
  viewers?: number
}

// ── Resilience check (weak points, stress tests, score) ──

export type ComponentId = 'redundancy' | 'buffers' | 'reserve' | 'recovery'
export type Severity = 'critical' | 'high' | 'medium'
export type Band = 'good' | 'medium' | 'poor'

export interface ResilienceConfig {
  disruptionMinutes: number
  disruptionStartMinutes: number
  observeHours: number
  stressTests: number
  replications: number
  targets: string[]
  reserveWarning: number
  reserveCritical: number
  targetReserve: number
  failWarning: number
  recoveryTargetFactor: number
  recoveryTolerance: number
  bufferDistance: number
  downstreamFill: number
  weights: Record<ComponentId, number>
  bands: { good: number; medium: number }
  severity: { critical: number; high: number; medium: number }
}

export interface WeakPoint {
  task: string
  moduleId: string | null
  label: string
  severity: Severity
  /** 0…1 */
  risk: number
  rank: number
  reasons: { code: string; text: string }[]
}

export interface StepStructure {
  task: string
  moduleId: string | null
  label: string
  buffer: boolean
  capacity: number
  visits: number
  /** Share of the capacity needed at the current arrival rate. */
  load: number
  reserve: number
  singlePoint: boolean
  buffersBefore: string[]
  buffersAfter: string[]
  bridgeMinutes: number
  failChance: number
}

export interface StressTest extends OutputGap {
  task: string
  moduleId: string | null
  label: string
  disruptionMinutes: number
  arrivalsDuringDisruption: number
  arrivalRatePerHour: number
}

export interface ScoreComponent {
  id: ComponentId
  label: string
  /** 0…100 */
  value: number
  weight: number
  detail: string
}

export interface ResilienceResult {
  contract: string
  label: string
  config: ResilienceConfig
  score: { value: number; band: Band; components: ScoreComponent[] }
  weakPoints: WeakPoint[]
  steps: StepStructure[]
  bottleneck: { task: string; moduleId: string | null; label: string; load: number } | null
  stressTests: StressTest[]
  notes: string[]
  durationMs: number
}

export interface ResilienceCheck extends SharingInfo {
  id: string
  organization: string
  twin: string | null
  twinRevision: number | null
  score: number
  band: Band
  createdAt: string
  createdBy: string | null
  result?: ResilienceResult
}
