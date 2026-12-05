// Turns a lesson into an interleaved teach → check sequence (pure, unit-tested).
//   introduce 2 → quick check (sometimes reaching back to an earlier structure: spacing)
//   look-alike pairs → side-by-side contrast once both are known, then a discrimination check
//   finish with a dissection (peel outermost → deepest, naming each) and a summary.
import { tokens } from './answerMatch'

/** 'from': artery arises from / vein drains into / nerve arises from (non-muscle structures) */
export type CheckType = 'find' | 'name' | 'nerve' | 'origin' | 'insertion' | 'from'
export type Step =
  | { kind: 'overview' }
  | { kind: 'introduce'; id: string; n: number }
  | { kind: 'contrast'; a: string; b: string }
  | { kind: 'check'; type: CheckType; id: string; /** part of the end-of-lesson (or review) quiz */ final?: boolean }
  | { kind: 'dissect' }
  | { kind: 'summary' }

/** Pairs that are classic mix-ups but differ in more than one word. */
const EXTRA_PAIRS: [string, string][] = [
  ['semitendinosus', 'semimembranosus'],
  ['supraspinatus', 'infraspinatus'],
  ['brachialis', 'brachioradialis'],
  ['trapezium', 'trapezoid'],
  ['atlas', 'axis'],
  ['radius', 'ulna'],
  ['tibia', 'fibula'],
  ['scaphoid', 'lunate'],
  ['zygomaticus major', 'zygomaticus minor'],
  ['levator labii superioris', 'levator labii superioris alaeque nasi'],
  ['gemellus superior', 'gemellus inferior']
]

export function confusable(a: string, b: string): boolean {
  const la = a.toLowerCase()
  const lb = b.toLowerCase()
  if (EXTRA_PAIRS.some(([x, y]) => (la === x && lb === y) || (la === y && lb === x))) return true
  const ta = tokens(a)
  const tb = tokens(b)
  if (ta.length < 2 || ta.length !== tb.length) return false
  const onlyA = ta.filter((t) => !tb.includes(t))
  const onlyB = tb.filter((t) => !ta.includes(t))
  return onlyA.length === 1 && onlyB.length === 1
}

/** Fisher-Yates with an injectable random (tests). */
export function shuffled<T>(a: T[], rnd: () => number = Math.random): T[] {
  const b = a.slice()
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[b[i], b[j]] = [b[j], b[i]]
  }
  return b
}

/** A random order that is guaranteed to differ from `taught` (when there are at least 2 items). */
export function quizOrder(taught: string[], rnd: () => number = Math.random): string[] {
  if (taught.length < 2) return taught.slice()
  let out = shuffled(taught, rnd)
  for (let k = 0; k < 5 && out.every((x, i) => x === taught[i]); k++) out = shuffled(taught, rnd)
  if (out.every((x, i) => x === taught[i])) out = [...out.slice(1), out[0]]
  return out
}

export interface PlanOptions {
  nameOf(id: string): string
  hasFacts(id: string): boolean
  /** structure has a short 'from' fact (vessels, nerves) */
  hasFrom?(id: string): boolean
  /** false when the structure is too hidden by its neighbours to be a fair "click it" question */
  canFind?(id: string): boolean
  random?: () => number
  maxContrasts?: number
}

/** Picks a check type per structure, cycling through the kinds and never repeating a structure's last type.
 *  `seed`: each structure's last type so far (to carry on from a planned quiz). */
export function makeTypePicker(o: PlanOptions, seed?: Map<string, CheckType>) {
  let typeCursor = 0
  const lastType = new Map<string, CheckType>(seed ?? [])
  return (id: string): CheckType => {
    const facts = o.hasFacts(id)
    const cycle: CheckType[] = facts
      ? ['find', 'nerve', 'name', 'insertion', 'find', 'origin']
      : o.hasFrom?.(id)
        ? ['find', 'from', 'name', 'find']
        : ['find', 'name']
    const findable = o.canFind ? o.canFind(id) : true
    for (let k = 0; k < cycle.length; k++) {
      const t0 = cycle[(typeCursor + k) % cycle.length]
      const t: CheckType = t0 === 'find' && !findable ? 'name' : t0
      if (t !== lastType.get(id)) {
        typeCursor = (typeCursor + k + 1) % cycle.length
        lastType.set(id, t)
        return t
      }
    }
    return findable ? 'find' : 'name'
  }
}

export function planLesson(order: string[], o: PlanOptions): Step[] {
  const rnd = o.random ?? Math.random
  const steps: Step[] = [{ kind: 'overview' }]
  const introduced: string[] = []
  const contrasted = new Set<string>()
  let contrasts = 0
  const pickType = makeTypePicker(o)
  const checked = new Map<string, number>()
  let lastChecked: string | null = null

  // Quick checks sample ANY structure taught so far (least-checked first, random among ties),
  // not simply the ones just introduced - so the quiz never mirrors the teaching order.
  const pickTarget = (): string => {
    let pool = introduced.filter((x) => x !== lastChecked)
    if (!pool.length) pool = introduced.slice()
    const min = Math.min(...pool.map((x) => checked.get(x) ?? 0))
    const lowest = pool.filter((x) => (checked.get(x) ?? 0) === min)
    return lowest[Math.floor(rnd() * lowest.length)]
  }
  const noteChecked = (id: string) => {
    checked.set(id, (checked.get(id) ?? 0) + 1)
    lastChecked = id
  }

  order.forEach((id, i) => {
    introduced.push(id)
    steps.push({ kind: 'introduce', id, n: i + 1 })
    // contrast with an already-introduced look-alike
    const twin = introduced.slice(0, -1).find((x) => confusable(o.nameOf(x), o.nameOf(id)))
    if (twin && !contrasted.has(twin) && contrasts < (o.maxContrasts ?? 3)) {
      contrasted.add(twin).add(id)
      contrasts++
      steps.push({ kind: 'contrast', a: twin, b: id })
      const t = rnd() < 0.5 ? twin : id
      noteChecked(t)
      steps.push({ kind: 'check', type: o.canFind && !o.canFind(t) ? 'name' : 'find', id: t })
    }
    const last = i === order.length - 1
    if ((i + 1) % 2 === 0 || last) {
      const target = pickTarget()
      noteChecked(target)
      steps.push({ kind: 'check', type: pickType(target), id: target })
    }
  })
  // end-of-lesson quiz: every structure once, in a shuffled order (the lesson then asks more until it is mastered)
  for (const id of quizOrder(order, rnd)) steps.push({ kind: 'check', type: pickType(id), id, final: true })
  steps.push({ kind: 'dissect' }, { kind: 'summary' })
  return steps
}

/** Review of a completed lesson: no build-up - every structure quizzed in shuffled order, then the dissection. */
export function planReview(order: string[], o: PlanOptions): Step[] {
  const rnd = o.random ?? Math.random
  const pickType = makeTypePicker(o)
  return [
    { kind: 'overview' },
    ...quizOrder(order, rnd).map((id): Step => ({ kind: 'check', type: pickType(id), id, final: true })),
    { kind: 'dissect' },
    { kind: 'summary' }
  ]
}

// ---------- mastery: the end quiz keeps going until the lesson is known ----------
/** Answers in a row needed to complete a lesson (a setting; this is the default). */
export const DEFAULT_MASTERY_STREAK = 10
export const MASTERY_STREAK_CHOICES = [5, 10, 15, 20]

/** The streak a lesson of `n` structures asks for: the setting, but at most twice the structures (at least 3),
 *  so a 2-bone lesson is not 10 repeats of the same two bones. */
export function masteryGoal(n: number, streak: number = DEFAULT_MASTERY_STREAK): number {
  return Math.max(1, Math.min(streak, Math.max(3, 2 * n)))
}

export interface QuizAnswer {
  id: string
  ok: boolean
}

/** Correct answers in a row at the end of the quiz so far. */
export function currentStreak(history: QuizAnswer[]): number {
  let k = 0
  for (let i = history.length - 1; i >= 0 && history[i].ok; i--) k++
  return k
}

/** Mastered: `goal` right in a row, and every structure's latest quiz answer right (none still missed). */
export function mastered(history: QuizAnswer[], ids: string[], goal: number): boolean {
  if (currentStreak(history) < goal) return false
  const last = new Map<string, boolean>()
  for (const a of history) last.set(a.id, a.ok)
  return ids.every((id) => last.get(id) === true)
}

/** The next structure to ask about once the first pass is over: a missed one first (but never the question just
 *  asked, so a miss comes back after at least one other question), otherwise the least-asked, random among ties. */
export function nextQuizTarget(ids: string[], history: QuizAnswer[], rnd: () => number = Math.random): string {
  const prev = history.length ? history[history.length - 1].id : null
  const last = new Map<string, boolean>()
  const asked = new Map<string, number>()
  for (const a of history) {
    last.set(a.id, a.ok)
    asked.set(a.id, (asked.get(a.id) ?? 0) + 1)
  }
  const notPrev = ids.length > 1 ? ids.filter((id) => id !== prev) : ids.slice()
  const missed = notPrev.filter((id) => last.get(id) === false)
  const pool = missed.length ? missed : notPrev
  const min = Math.min(...pool.map((id) => asked.get(id) ?? 0))
  const lowest = pool.filter((id) => (asked.get(id) ?? 0) === min)
  return lowest[Math.floor(rnd() * lowest.length)]
}
