import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ThemeSetArgs } from 'claude-code'

import type { Weather } from '../types'
import { makeColors } from './make-colors.js'
import { scene } from './scene'
import { FLIGHT_MS } from './sleigh'

const SCENE = 'winter-fairyland'

const weather = atom(
  { plugin: 'winter-fairyland', key: 'weather' } as const,
  { snow: 1, drift: 0, waiting: false, leaving: false, sleigh: 0 },
  { shape: 'weather-3' },
)

// Icy blue by day, moonlit snow by night.
const { theme, problems } = makeColors({
  label: 'Winter fairyland',
  roles: { accent: '#2f6fb0', danger: '#c0392b', success: '#2e7d4f', warning: '#c58a1a', pro: '#7a5aa8' },
  light: {
    gray: {
      anchors: {
        'surface-0': '#e4edf5',
        'surface-1': '#ebf2f8',
        'surface-2': '#f3f7fb',
        'text-primary': '#122030',
        'text-secondary': '#33465b',
        'text-muted': '#4a5d72',
      },
    },
  },
  dark: {
    gray: {
      anchors: {
        'surface-0': '#0c1522',
        'surface-1': '#121f30',
        'surface-2': '#172739',
        'surface-3': '#1b2c40',
        'text-primary': '#e8f0f8',
        'text-secondary': '#c3d1df',
        'text-muted': '#9badbf',
      },
    },
  },
})

const LOOK: ThemeSetArgs = {
  colors: theme,
  backdrop: { scene: SCENE, glass: { blur: 6, opacity: 0.55 } },
}

// Workload, kept in the module: it starts over on a reload, which is fine.
let mainRunning = false
let agentsRunning = 0
let toolsRunning = 0
let activity = 0 // recent bursts of steps and tool calls, decaying
let contextShare = 0 // 0..1 of the context window
let waiting = false
// After the person answers, the reindeer sinks behind the snowbank for a
// moment before it leaves the scene.
let leaving = false
let leaveTimer: { cancel: () => void } | null = null
// The weather held while it sinks, so no redraw restarts the animation.
let frozen: Weather | null = null
// Santa's sleigh: when the current flight began (0 when none), and the
// timer for the next one, which comes at a random time.
let sleighStart = 0
let sleighTimers: { cancel: () => void }[] = []
const SINK_MS = 1800
// While /snow pins or demos the weather, this wins over the live figures.
let pinned: Weather | null = null
let demoTimers: { cancel: () => void }[] = []
// Only the desktop and mobile apps draw the scene. Until one of them is
// attached the mod stays asleep: no status line, no /snow, no timers, so a
// terminal session looks as it does without the mod.
let awake = false
let ticker: { cancel: () => void } | null = null
let hasCommand = false

const drawsScene = (surface: string) => surface === 'desktop' || surface === 'mobile'

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

function target(): Weather {
  if (pinned !== null) return { ...pinned, sleigh: sleighStart }
  if (leaving && !waiting && frozen !== null) return { ...frozen, sleigh: sleighStart }
  const work = clamp(
    (mainRunning ? 0.3 : 0) + Math.min(0.3, agentsRunning * 0.15) + Math.min(0.3, toolsRunning * 0.12) + activity,
    0,
    1,
  )
  const snow = Math.round(6 * clamp(0.65 * work + 0.35 * contextShare, 0, 1))
  return { snow, drift: Math.round(5 * contextShare), waiting, leaving: leaving && !waiting, sleigh: sleighStart }
}


// Never throws: the hooks that call it sit in front of tool calls, prompts
// and notifications, and the weather must never hold any of those up.
async function refresh($: EngineInterface): Promise<void> {
  if (!awake) return
  try {
    let next = target()
    const now = await read($, weather)
    if (now.waiting && !next.waiting && pinned === null) {
      // it was up and is no longer wanted: let it sink first
      leaving = true
      frozen = { snow: now.snow, drift: now.drift, waiting: false, leaving: true, sleigh: 0 }
      leaveTimer?.cancel()
      leaveTimer = $.clock.after(SINK_MS, () => {
        leaving = false
        frozen = null
        leaveTimer = null
        void refresh($)
      })
      next = target()
    } else if (next.waiting && leaveTimer !== null) {
      leaveTimer.cancel()
      leaveTimer = null
      leaving = false
      frozen = null
    }
    if (
      now.snow === next.snow &&
      now.drift === next.drift &&
      now.waiting === next.waiting &&
      now.leaving === next.leaving &&
      now.sleigh === next.sleigh
    ) {
      return
    }
    await update($, weather, () => next)
    $.ui.status(statusLine(next))
  } catch {
    // leave the scene as it is
  }
}

function statusLine(w: Weather): string {
  const flakes = '❄'.repeat(Math.max(1, w.snow))
  const mode = pinned !== null ? ' (demo)' : ` · context ${Math.round(contextShare * 100)}%`
  return `${flakes} snowfall ${w.snow}/6 · snowdrift ${w.drift}/5${mode}`
}

function stopDemo(): void {
  for (const t of demoTimers) t.cancel()
  demoTimers = []
}

function stopSleigh(): void {
  for (const t of sleighTimers) t.cancel()
  sleighTimers = []
}

// Sends the sleigh across now, then waits a random 4 to 12 minutes for the next.
async function flySleigh($: EngineInterface): Promise<void> {
  stopSleigh()
  sleighStart = await $.clock.now()
  await refresh($)
  sleighTimers.push(
    $.clock.after(FLIGHT_MS + 500, () => {
      sleighStart = 0
      void refresh($)
      scheduleSleigh($, 240_000 + Math.random() * 480_000)
    }),
  )
}

function scheduleSleigh($: EngineInterface, ms: number): void {
  stopSleigh()
  sleighTimers.push($.clock.after(Math.round(ms), () => void flySleigh($)))
}

// Snowfall climbs 0 to 6 while the drift rises 0 to 5, then the snow eases
// off over the deep drift, then live weather comes back.
const DEMO: Weather[] = [
  ...[0, 1, 2, 3, 4, 5, 6].map(s => ({ snow: s, drift: Math.round((s * 5) / 6), waiting: false, leaving: false, sleigh: 0 })),
  ...[5, 4, 3, 2, 1, 0].map(s => ({ snow: s, drift: 5, waiting: false, leaving: false, sleigh: 0 })),
]
const STEP_MS = 3500

// An app is attached: bring up the status line, /snow and the timers.
async function wake($: EngineInterface): Promise<void> {
  if (awake) return
  awake = true
  const unpainted = problems.find(line => line.startsWith("Desktop won't paint"))
  if (unpainted !== undefined) {
    $.ui.log(unpainted)
  }
  try {
    const usage = await $.session.usage()
    contextShare = clamp((usage.context.percent ?? 0) / 100, 0, 1)
  } catch {
    // no figures yet
  }
  if (!hasCommand) {
    hasCommand = true
    await $.command.register({
      name: 'snow',
      description: 'Winter fairyland: "demo" runs through every snowfall and drift level; "<snow 0-6> <drift 0-5>" pins one; "live" goes back to real workload; "sleigh" sends Santa across now',
    })
  }
  sleighStart = 0
  scheduleSleigh($, 60_000 + Math.random() * 120_000)
  ticker = $.clock.every(2500, () => {
    activity *= 0.8
    if (activity < 0.01) activity = 0
    void refresh($)
  })
  await refresh($)
}

// The last app left: stop the timers and take the status line back down.
function rest($: EngineInterface): void {
  if (!awake) return
  awake = false
  ticker?.cancel()
  ticker = null
  stopSleigh()
  stopDemo()
  leaveTimer?.cancel()
  leaveTimer = null
  leaving = false
  frozen = null
  pinned = null
  sleighStart = 0
  $.ui.status(undefined)
}

// Wakes or rests by who is attached now. Never throws.
async function settle($: EngineInterface): Promise<void> {
  try {
    if ((await $.session.surfaces()).some(drawsScene)) {
      await wake($)
    } else {
      rest($)
    }
  } catch {
    // stay as it is
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // The look stands for the session, so an app that attaches later draws it;
    // the terminal and editors draw none of it.
    await $.theme.set(LOOK)
    // A (re)load happens between turns, when Claude waits for the person, but
    // the module's flags start over; so start out waiting, reindeer showing.
    waiting = !mainRunning
    await settle($)

    return next(e)
  })

  on('session.attach', async ($, e, next) => {
    if (drawsScene(e.surface)) {
      try {
        await wake($)
      } catch {
        // the scene still draws without the extras
      }
    }
    return next(e)
  })

  on('session.detach', async ($, e, next) => {
    const result = await next(e)
    if (e.reason === 'detach') {
      // once the roster has dropped the client that left
      $.clock.after(250, () => void settle($))
    }
    return result
  })

  on('session.measure', async ($, e, next) => {
    if (e.context.percent !== undefined) {
      contextShare = clamp(e.context.percent / 100, 0, 1)
      await refresh($)
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      mainRunning = true
      waiting = false
    } else {
      agentsRunning++
    }
    activity = Math.min(0.4, activity + 0.1)
    await refresh($)
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    activity = Math.min(0.4, activity + 0.06)
    return yield* next(e)
  })

  on('tool.call', async ($, e, next) => {
    const asks = e.tool === 'AskUserQuestion' || e.tool === 'ExitPlanMode'
    toolsRunning++
    activity = Math.min(0.4, activity + 0.1)
    if (asks) waiting = true
    await refresh($)
    try {
      return await next(e)
    } finally {
      toolsRunning = Math.max(0, toolsRunning - 1)
      if (asks) waiting = false
      await refresh($)
    }
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      mainRunning = false
      toolsRunning = 0
      waiting = true
    } else {
      agentsRunning = Math.max(0, agentsRunning - 1)
    }
    await refresh($)
    return next(e)
  })

  // The engine notifies when it needs the person (a permission prompt, idle input).
  on('ui.notify', async ($, e, next) => {
    waiting = true
    await refresh($)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    waiting = false
    await refresh($)
    return next(e)
  })

  on('command.run', { command: 'snow' }, async ($, e) => {
    if (!awake) {
      return { text: 'The winter scene draws only in the desktop and mobile apps, and none is attached now.' }
    }
    const args = e.args.trim().toLowerCase()
    if (args === 'sleigh') {
      await flySleigh($)
      return { text: "Santa's sleigh is on its way across the sky. Next one at a random time, 4 to 12 minutes after it lands." }
    }
    stopDemo()
    if (args === 'live' || args === 'off') {
      pinned = null
      await refresh($)
      return { text: 'Snow follows the live workload and context again.' }
    }
    const nums = args.match(/^(\d)\s+(\d)$/)
    if (nums !== null) {
      pinned = { snow: clamp(Number(nums[1]), 0, 6), drift: clamp(Number(nums[2]), 0, 5), waiting: false, leaving: false, sleigh: 0 }
      await refresh($)
      return { text: `Pinned snowfall ${pinned.snow}/6, snowdrift ${pinned.drift}/5. "/snow live" to undo.` }
    }
    DEMO.forEach((w, i) => {
      demoTimers.push(
        $.clock.after(i * STEP_MS, () => {
          pinned = w
          void refresh($)
        }),
      )
    })
    demoTimers.push(
      $.clock.after(DEMO.length * STEP_MS, () => {
        pinned = null
        demoTimers = []
        void refresh($)
      }),
    )
    return {
      text: `Snow demo: snowfall rises 0→6 while the drift piles up 0→5, then the snow eases off. ${Math.round((DEMO.length * STEP_MS) / 1000)}s, then back to live. Watch the status line for the level.`,
    }
  })

  on('ui.render', { component: 'Backdrop' }, async ($, e, next) => {
    if ((e.surface !== 'desktop' && e.surface !== 'mobile') || e.props.scene !== SCENE) {
      return next(e)
    }
    // An app that draws before it says it attached still wakes the mod.
    if (!awake) void wake($).catch(() => {})
    const { Svg } = $.ui.resolve(e)
    const w = await read($, weather)
    const now = await $.clock.now()
    const alt = w.waiting
      ? 'A snowy mountain village of log cabins under the northern lights; a reindeer peeks over a snowbank'
      : 'A snowy mountain village of log cabins under the northern lights, with falling snow'

    return <Svg source={scene(w, now)} alt={alt} isInteractive />
  })
}
