import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Lesson } from '@shared/curriculum'
import { FACTS } from '@shared/facts'
import { STRUCTURE_FACTS, factLabels, fromQuestion } from '@shared/structureFacts'
import { SYSTEM_BY_ID, type System } from '@shared/systems'
import { bonesInText } from '@shared/attachmentBones'
import { currentStreak, makeTypePicker, masteryGoal, mastered, nextQuizTarget, planLesson, planReview, type CheckType, type QuizAnswer, type Step } from '@shared/lessonPlan'
import { Viewer, type StyleFn, type StyleMode, type ViewerHandle } from '../viewer/Viewer'
import { MESHES, STRUCTURES, UNIT_OF_STRUCTURE, bboxOf, matcher, meshesOf, sidesOf, sourceNote, type Side } from '../data/catalog'
import { useApp } from '../state/store'
import { relationSentence } from '../learning/relations'
import { nerveLabel } from '../ui/FactsCard'
import { WordOrigins } from '../ui/WordOrigins'
import { useEnterKey } from '../ui/useEnterKey'

type Exposure = Record<string, { exposed: number; occluder?: string; occludedBy: number }>
type Feedback = { ok: boolean; text: string; good?: string[]; bad?: string[] } | null

const shuffle = <T,>(a: T[]) => {
  const b = a.slice()
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[b[i], b[j]] = [b[j], b[i]]
  }
  return b
}
const nm = (id: string) => STRUCTURES[id]?.name ?? id
const lower = (id: string) => nm(id).toLowerCase()

export function GuidedLesson({
  lesson,
  onExit,
  onPins,
  onPractice,
  dissectOnly = false,
  reviewMode = false
}: {
  lesson: Lesson
  onExit(): void
  onPins(): void
  onPractice(): void
  /** quick review: skip the build-up and go straight to the dissection */
  dissectOnly?: boolean
  /** completed lesson: no build-up; every structure quizzed in shuffled order, then the dissection */
  reviewMode?: boolean
}) {
  const viewer = useRef<ViewerHandle>(null)
  const answer = useApp((s) => s.answer)
  const completeLesson = useApp((s) => s.completeLesson)
  const nameMode = useApp((s) => s.progress.settings.nameItMode)
  const streakSetting = useApp((s) => s.progress.settings.masteryStreak)
  const ids = useMemo(() => lesson.structures.filter((id) => STRUCTURES[id]), [lesson])
  // bone lessons: bones only, the lesson's own glowing. (Every lesson teaches one kind of structure since v1.4.0;
  // a ligament or cartilage in a bone lesson would still be styled with the bones rather than as context.)
  const isBones = ids.some((id) => STRUCTURES[id].system === 'bone') && ids.every((id) => STRUCTURES[id].system === 'bone' || STRUCTURES[id].system === 'connective')
  // organs, vessels, nerves, brain, cartilage: shown on a see-through skeleton, muscles hidden
  const isSoft = ids.every((id) => STRUCTURES[id].system !== 'bone' && STRUCTURES[id].system !== 'muscle')
  const systems = useMemo(() => [...new Set<System>(['bone', ...ids.map((id) => STRUCTURES[id].system)])], [ids])
  const kindWord = isSoft ? (new Set(ids.map((id) => STRUCTURES[id].system)).size === 1 ? SYSTEM_BY_ID[STRUCTURES[ids[0]].system].label.toLowerCase() : 'structures') : ''
  const side: Side = lesson.view === 'left' ? 'left' : 'right'
  const filesOf = useCallback((id: string) => (sidesOf(id).includes(side) ? meshesOf(id, side) : meshesOf(id, sidesOf(id)[0])), [side])
  const allFiles = useMemo(() => ids.flatMap((id) => meshesOf(id)), [ids])
  // the end quiz keeps asking until this many are right in a row (and nothing missed is left unanswered)
  const goal = masteryGoal(ids.length, streakSetting)

  const [steps, setSteps] = useState<Step[] | null>(null)
  const [exposure, setExposure] = useState<Exposure>({})
  const [si, setSi] = useState(0)
  // each step starts at the top of the card (Continue sits at the bottom of a long step, and the next step
  // would otherwise open scrolled past its heading)
  const card = useRef<HTMLElement>(null)
  useEffect(() => {
    if (card.current) card.current.scrollTop = 0
  }, [si])
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [typed, setTyped] = useState('')
  const [score, setScore] = useState({ correct: 0, total: 0 })
  /** answers in the end-of-lesson quiz, in order (decides when the lesson is mastered) */
  const [quiz, setQuiz] = useState<QuizAnswer[]>([])
  /** picks question types for the extra quiz questions (set when the lesson is planned) */
  const pickType = useRef<((id: string) => CheckType) | null>(null)
  const [removed, setRemoved] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState<string | null>(null)
  // structures covering this step's target from the camera: drawn see-through so the target can be seen
  const [see, setSee] = useState<{ si: number; ids: Set<string> }>({ si: -1, ids: new Set() })
  /** true while the next dissection target is being chosen (no structure to name yet, and nothing to skip) */
  const [finding, setFinding] = useState(false)
  const [finished, setFinished] = useState(false)
  const t0 = useRef(Date.now())
  const step: Step | null = steps ? steps[si] : null
  // the 3D canvas mounts asynchronously (separate reconciler): wait for its handle
  const getViewer = async () => {
    for (let i = 0; i < 400 && !viewer.current; i++) await new Promise((r) => setTimeout(r, 25))
    const v = viewer.current
    if (v) await v.whenReady()
    return v
  }

  const introduced = useMemo(() => {
    const s = new Set<string>()
    if (!steps) return s
    for (let k = 0; k <= si; k++) {
      const st = steps[k]
      if (st.kind === 'introduce') s.add(st.id)
    }
    if (reviewMode) ids.forEach((id) => s.add(id))
    if (step && (step.kind === 'dissect' || step.kind === 'summary' || step.kind === 'overview')) ids.forEach((id) => s.add(id))
    return s
  }, [steps, si, step, ids])

  const region = (id: string) => UNIT_OF_STRUCTURE[id]
  const originBones = (id: string) => (FACTS[id] ? bonesInText(FACTS[id].o, region(id)) : [])
  const insertionBones = (id: string) => (FACTS[id] ? bonesInText(FACTS[id].i, region(id)) : [])

  // ---------- 1. prepare: measure depth (exposure) from the lesson view, then plan ----------
  useEffect(() => {
    let alive = true
    ;(async () => {
      const v = await getViewer()
      if (!v) return
      await v.focus(allFiles, lesson.view, false)
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const ex = v.exposure(Object.fromEntries(ids.map((id) => [id, filesOf(id)])))
      // muscles: build deepest → most superficial; bones and soft structures (vessels run proximal → distal): curriculum order
      const order = isBones || isSoft ? ids : ids.slice().sort((a, b) => ex[a].exposed - ex[b].exposed || ids.indexOf(b) - ids.indexOf(a))
      if (!alive) return
      setExposure(ex)
      const planOpts = { nameOf: nm, canFind: (id: string) => (ex[id]?.exposed ?? 1) >= 0.12, hasFacts: (id: string) => !!FACTS[id], hasFrom: (id: string) => !!STRUCTURE_FACTS[id]?.from }
      const planned: Step[] = dissectOnly ? [{ kind: 'dissect' }, { kind: 'summary' }] : reviewMode ? planReview(order, planOpts) : planLesson(order, planOpts)
      // carry on each structure's question type from the planned quiz, so an extra question doesn't repeat it
      const seed = new Map<string, CheckType>()
      for (const st of planned) if (st.kind === 'check') seed.set(st.id, st.type)
      pickType.current = makeTypePicker(planOpts, seed)
      setSteps(planned)
    })()
    return () => {
      alive = false
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- 2. styling per step ----------
  const baseStyle: StyleFn = useCallback(
    (file, info) => {
      const sid = info.structureId
      const inLesson = ids.includes(sid)
      if (feedback?.good?.includes(file)) return 'good'
      if (feedback?.bad?.includes(file)) return 'bad'
      if (!step) return inLesson ? 'normal' : info.system === 'bone' ? (isSoft ? 'ghost' : 'normal') : 'hidden'
      // bone lessons show bones only — muscles would bury small bones like the carpals
      if (isBones && info.system === 'muscle') return 'hidden'
      // soft-structure lessons: a see-through skeleton for orientation, everything else hidden
      if (isSoft && !inLesson) return info.system === 'bone' ? 'ghost' : 'hidden'

      const shown = (s: string): boolean => {
        if (step.kind === 'dissect') return inLesson && !removed.has(s)
        return introduced.has(s)
      }
      let m: StyleMode
      // context bones in a muscle lesson (a bone taught in the lesson is styled like every other lesson structure)
      if (info.system === 'bone' && !isBones && !inLesson) {
        m = 'normal'
        if (step.kind === 'introduce') {
          if (originBones(step.id).includes(sid)) m = 'origin'
          else if (insertionBones(step.id).includes(sid)) m = 'insertion'
        }
        return m
      }
      if (step.kind === 'dissect') {
        if (!inLesson) return isBones ? 'dim' : 'hidden'
        if (removed.has(sid)) return 'exit'
        return sid === target ? 'pulse' : 'normal'
      }
      if (!inLesson) return isBones ? 'dim' : 'hidden'
      if (!shown(sid)) return isBones ? 'ghost' : 'hidden'
      if (step.kind === 'introduce' && sid === step.id) return 'enter'
      if (step.kind === 'contrast') return sid === step.a ? 'pulse' : sid === step.b ? 'select' : isBones ? 'dim' : 'ghost'
      if (step.kind === 'check' && step.type !== 'find' && sid === step.id) return filesOf(sid).includes(file) ? 'pulse' : 'normal'
      return 'normal'
    },
    [step, ids, isBones, introduced, removed, target, feedback, filesOf] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const styleFn: StyleFn = useCallback(
    (file, info) => {
      const m = baseStyle(file, info)
      if (see.si !== si || !see.ids.has(info.structureId) || m === 'hidden' || m === 'exit' || m === 'good' || m === 'bad') return m
      // attachment bones keep their colour, see-through
      return m === 'origin' ? 'origin-see' : m === 'insertion' ? 'insertion-see' : 'ghost'
    },
    // baseStyle too: it carries the answer (green/red), which a stale copy would never show
    [see, si, baseStyle]
  )
  const styleKey = `${si}|${removed.size}|${target}|${feedback ? 1 : 0}|${steps ? 1 : 0}|${see.si}:${see.ids.size}`

  // ---------- 3. camera per step ----------
  useEffect(() => {
    if (!step) return
    t0.current = Date.now()
    setTyped('')
    setFeedback(null)
    let alive = true
    const run = async () => {
      await new Promise((r) => setTimeout(r, 40))
      const v = await getViewer()
      if (!v) return
      const seeThrough = (f: string[]) => {
        if (alive) setSee({ si, ids: new Set(v.seeThrough(f)) })
      }
      if (step.kind === 'introduce' || (step.kind === 'check' && step.type !== 'find')) {
        const f = filesOf(step.id)
        const bones = step.kind === 'introduce' ? [...originBones(step.id), ...insertionBones(step.id)].flatMap((b) => meshesOf(b, side)) : []
        const frame = bones.length ? [...f, ...bones] : f
        await v.focus(frame, v.bestView(f, lesson.view), true, bones.length ? 1.25 : 2.4)
        seeThrough(f)
      } else if (step.kind === 'contrast') {
        const f = [...filesOf(step.a), ...filesOf(step.b)]
        await v.focus(f, v.bestView(f, lesson.view), true, 1.8)
        seeThrough(f)
      } else if (step.kind === 'check' && step.type === 'find') {
        // frame everything taught so far on the lesson's side (twice the size of both sides, so thin nerves and
        // small muscles can be clicked), from the angle where the target is least hidden by its neighbours
        const shownFiles = [...introduced].flatMap((id) => filesOf(id))
        const f = filesOf(step.id)
        const best = v.bestView(f, lesson.view)
        // a small target among long structures (the vestibulocochlear nerve beside the vagus) would be a speck:
        // frame its neighbourhood instead, about 6.7x its size, where it still has to be told from its neighbours
        if (bboxOf(f).radius / bboxOf(shownFiles).radius < 0.15) await v.focus(f, best, true, 6.7)
        else await v.focus(shownFiles, best, true)
      } else if (step.kind === 'overview' || step.kind === 'dissect') {
        await v.focus(allFiles, lesson.view, true)
        if (step.kind === 'dissect') pickDissectTarget(new Set())
      }
    }
    run()
    return () => {
      alive = false
    }
  }, [si, steps]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- dissection: always ask about the most exposed remaining structure ----------
  const pickDissectTarget = (gone: Set<string>) => {
    const v = viewer.current
    const left = ids.filter((id) => !gone.has(id))
    if (!v || !left.length) {
      setTarget(null)
      setFinding(false)
      return
    }
    setFinding(true)
    requestAnimationFrame(() => {
      const ex = v.exposure(Object.fromEntries(left.map((id) => [id, meshesOf(id)])), 32)
      const best = left.slice().sort((a, b) => ex[b].exposed - ex[a].exposed)[0]
      setTarget(best)
      setFinding(false)
      t0.current = Date.now()
    })
  }

  const record = (id: string, skill: 'identify' | 'locate' | 'facts', ok: boolean, spelling = false) => {
    answer(id, skill, ok, Date.now() - t0.current, spelling)
    setScore((s) => ({ correct: s.correct + (ok ? 1 : 0), total: s.total + 1 }))
    if (step?.kind === 'check' && step.final) setQuiz((q) => [...q, { id, ok }])
  }

  // ---------- answering ----------
  const onPick = (file: string | null) => {
    if (!step || step.kind !== 'check' || step.type !== 'find' || feedback || !file) return
    const clicked = MESHES[file].structureId
    const ok = clicked === step.id
    record(step.id, 'locate', ok)
    setFeedback(
      ok
        ? { ok, text: `Yes — that's the ${lower(step.id)}.`, good: meshesOf(step.id) }
        : { ok, text: `That's the ${lower(clicked)}. The ${lower(step.id)} is shown in green.`, good: meshesOf(step.id), bad: meshesOf(clicked) }
    )
  }

  const submitName = (text: string, id: string, onDone?: () => void) => {
    if (feedback) return
    const r = matcher.check(text, id)
    record(id, 'identify', r.correct, r.spellingCorrected)
    setFeedback({
      ok: r.correct,
      text: r.correct
        ? r.spellingCorrected
          ? `Correct (check spelling): ${nm(id)}.`
          : `Correct — ${nm(id)}.`
        : `This is the ${lower(id)}.${r.matchedOtherId ? ` (“${text}” is the ${lower(r.matchedOtherId)}.)` : ''}`,
      // right or wrong, the answer is shown in green; a name that belongs to another structure shows that one in red
      good: meshesOf(id),
      bad: !r.correct && r.matchedOtherId && r.matchedOtherId !== id ? meshesOf(r.matchedOtherId) : undefined
    })
    onDone?.()
  }

  const mcOptions = useMemo(() => {
    if (!step || step.kind !== 'check' || !['nerve', 'origin', 'insertion', 'from'].includes(step.type)) return []
    if (step.type === 'from') {
      // distractors: 'from' answers of the same system (lesson first), e.g. other arteries' parents
      const sys = STRUCTURES[step.id].system
      const correct = STRUCTURE_FACTS[step.id].from!
      const same = (id: string) => STRUCTURES[id]?.system === sys && STRUCTURE_FACTS[id]?.from
      const pool = [...shuffle(ids.filter((id) => id !== step.id && same(id))), ...shuffle(Object.keys(STRUCTURE_FACTS).filter((id) => same(id)))]
      const opts: string[] = []
      for (const id of pool) {
        const l = STRUCTURE_FACTS[id].from!
        if (l !== correct && !opts.includes(l) && opts.length < 3) opts.push(l)
      }
      return shuffle([correct, ...opts])
    }
    const get = (id: string) => (step.type === 'nerve' ? nerveLabel(id) : step.type === 'origin' ? FACTS[id].o : FACTS[id].i)
    const correct = get(step.id)
    const pool = [...shuffle(ids.filter((id) => FACTS[id] && id !== step.id)), ...shuffle(Object.keys(FACTS))]
    const opts: string[] = []
    for (const id of pool) {
      const l = get(id)
      if (l !== correct && !opts.includes(l) && opts.length < 3) opts.push(l)
    }
    return shuffle([correct, ...opts])
  }, [step, ids])

  const nameChoices = useCallback(
    (id: string) => shuffle([id, ...shuffle(ids.filter((x) => x !== id)).slice(0, 3)]),
    [ids]
  )
  const choiceSet = useMemo(() => {
    if (step?.kind === 'check' && step.type === 'name') return nameChoices(step.id)
    if (step?.kind === 'dissect' && target) return nameChoices(target)
    return []
  }, [step, target, nameChoices])

  const submitMC = (label: string) => {
    if (!step || step.kind !== 'check' || feedback) return
    const id = step.id
    if (step.type === 'from') {
      const f = STRUCTURE_FACTS[id]
      const ok = label === f.from
      record(id, 'facts', ok)
      const what = factLabels(STRUCTURES[id].system).from ?? 'From'
      setFeedback({ ok, text: `${ok ? 'Correct.' : 'Not quite.'} ${nm(id)} — ${what}: ${f.from}.${f.to ? ` ${factLabels(STRUCTURES[id].system).to}: ${f.to}.` : ''}`, good: filesOf(id) })
      return
    }
    const correct = step.type === 'nerve' ? nerveLabel(id) : step.type === 'origin' ? FACTS[id].o : FACTS[id].i
    const ok = label === correct
    record(id, 'facts', ok)
    const what = step.type === 'nerve' ? 'Innervation' : step.type === 'origin' ? 'Origin' : 'Insertion'
    setFeedback({ ok, text: `${ok ? 'Correct.' : 'Not quite.'} ${nm(id)} — ${what}: ${step.type === 'nerve' ? FACTS[id].n : correct}`, good: filesOf(id) })
  }

  const next = () => {
    if (!steps) return
    if (step?.kind === 'dissect') {
      if (!target) {
        setSi(si + 1)
        return
      }
      const gone = new Set(removed).add(target)
      setRemoved(gone)
      setFeedback(null)
      setTyped('')
      // Clear the target at once: until the next one is picked, nothing may be answered against the removed structure.
      setTarget(null)
      if (gone.size >= ids.length) {
        setTimeout(() => setSi(si + 1), 700)
      } else {
        setFinding(true)
        setTimeout(() => pickDissectTarget(gone), 750) // let the peeled structure fade first
      }
      return
    }
    // end quiz: until the lesson is mastered, ask another question before moving on to the dissection
    if (step?.kind === 'check' && step.final && !(steps[si + 1]?.kind === 'check' && (steps[si + 1] as { final?: boolean }).final) && !mastered(quiz, ids, goal)) {
      const id = nextQuizTarget(ids, quiz)
      const extra: Step = { kind: 'check', type: pickType.current?.(id) ?? 'name', id, final: true }
      setSteps([...steps.slice(0, si + 1), extra, ...steps.slice(si + 1)])
    }
    if (si + 1 < steps.length) {
      // clear the answer in the same render as the step change: the next typed question's box must be enabled
      // when it appears, or it cannot take the keyboard focus
      setFeedback(null)
      setTyped('')
      setSi(si + 1)
    }
  }

  // complete lesson when the summary is reached
  useEffect(() => {
    if (step?.kind === 'summary' && !finished) {
      setFinished(true)
      const s = score.total ? score.correct / score.total : 0
      if (!dissectOnly && mastered(quiz, ids, goal)) completeLesson(lesson.id, s)
    }
  }, [step]) // eslint-disable-line react-hooks/exhaustive-deps

  // e2e hooks (read-only)
  useEffect(() => {
    const w = window as any
    w.__lessonStep = () => (step ? { ...step, target } : null)
    w.__lessonSteps = () => steps
    w.__lessonGo = (i: number) => setSi(i)
    w.__lessonSee = () => ({ see: see.si, ids: [...see.ids] })
    w.__lessonQuiz = () => ({ goal, streak: currentStreak(quiz), answers: quiz })
    w.__lessonTargetFiles = () => (step && (step.kind === 'introduce' || step.kind === 'check') ? filesOf(step.id) : [])
    w.__nerveAnswer = () => (step?.kind === 'check' && step.type === 'nerve' ? nerveLabel(step.id) : '')
    w.__mcAnswer = () =>
      step?.kind === 'check'
        ? step.type === 'nerve'
          ? nerveLabel(step.id)
          : step.type === 'from'
            ? STRUCTURE_FACTS[step.id]?.from
            : step.type === 'origin'
              ? FACTS[step.id]?.o
              : FACTS[step.id]?.i
        : ''
  }, [step, target, see, si, quiz, goal])

  // ---------- rendering ----------
  const totalSteps = steps?.length ?? 1
  const pct = Math.round((100 * si) / Math.max(1, totalSteps - 1))
  const answered = !!feedback
  const canContinue =
    !!step &&
    (step.kind === 'overview' || step.kind === 'introduce' || step.kind === 'contrast' || (step.kind === 'check' && answered) || (step.kind === 'dissect' && (answered || (!target && !finding))))
  useEnterKey(canContinue ? next : null)

  return (
    <div className="workspace lesson-layout">
      <div className="stage">
        <Viewer ref={viewer} systems={systems} styleFn={styleFn} styleKey={styleKey} onPick={step?.kind === 'check' && step.type === 'find' ? onPick : undefined} />
        <div className="toolbar">
          <button onClick={onExit}>← Lessons</button>
          <span className="tag">{lesson.title}</span>
          {score.total > 0 && (
            <span className="tag good">
              {score.correct} / {score.total} correct
            </span>
          )}
          <button onClick={() => viewer.current?.focus(allFiles, lesson.view)}>Re-center</button>
        </div>
        <div className="lesson-progress">
          <div style={{ width: `${pct}%` }} />
        </div>
        {!steps && <div className="loading">Preparing lesson…</div>}
      </div>

      <aside className="lesson-card" data-testid="lesson-card" ref={card}>
        {step?.kind === 'overview' && (
          <>
            <div className="eyebrow">{reviewMode ? 'Review' : 'Lesson'}</div>
            <h2>{lesson.title}</h2>
            {reviewMode ? (
              <>
                <p>
                  Review of all {ids.length} {isBones ? 'bones' : isSoft ? kindWord : 'structures'} in this lesson. Questions come in a random order, not the order you learned them, and keep coming until you get {goal} right in a row. Then you dissect the region.
                </p>
                <p className="muted small">Your answers update your daily review schedule.</p>
              </>
            ) : (
            <p>
              {isBones
                ? `We'll place ${ids.length} bones one at a time, relating each to the ones you already know.`
                : isSoft
                  ? `We'll place ${ids.length} ${kindWord} one at a time, on a see-through skeleton so you can always tell where you are.`
                  : `We'll build this region up on the skeleton, deepest muscle first. As each muscle appears, its origin bones glow green and its insertion bones glow purple.`}
            </p>
            )}
            {!reviewMode && <p className="muted small">Quick checks come along the way (on any structure so far, in random order). After the last structure there is a shuffled quiz on all of them that keeps going until you get {goal} right in a row (anything you miss comes back), then a dissection: you name each outermost structure to peel it away.</p>}
            {lesson.note && <div className="card small">{lesson.note}</div>}
          </>
        )}

        {step?.kind === 'introduce' && <IntroduceCard id={step.id} n={step.n} of={ids.length} known={[...introduced].filter((x) => x !== step.id)} isBones={isBones} exposure={exposure} view={lesson.view} />}

        {step?.kind === 'contrast' && <ContrastCard a={step.a} b={step.b} />}

        {step?.kind === 'check' && (
          <>
            <div className="eyebrow">
              {step.final ? (
                <>
                  Quiz <span className="streak" data-testid="quiz-streak">· {Math.min(currentStreak(quiz), goal)} / {goal} in a row</span>
                </>
              ) : (
                'Quick check'
              )}
            </div>
            {step.type === 'find' && (
              <h3>
                Click the <span className="accent">{lower(step.id)}</span>
              </h3>
            )}
            {step.type === 'name' && <h3>Name the glowing structure</h3>}
            {step.type === 'nerve' && <h3>Which nerve supplies the glowing muscle?</h3>}
            {step.type === 'origin' && <h3>Where does the glowing muscle originate?</h3>}
            {step.type === 'insertion' && <h3>Where does the glowing muscle insert?</h3>}
            {step.type === 'from' && <h3>{fromQuestion(STRUCTURES[step.id].system)}</h3>}
            {step.type === 'name' && (nameMode === 'typed' ? (
              <form
                key={si}
                className="row"
                onSubmit={(e) => {
                  e.preventDefault()
                  submitName(typed, step.id)
                }}
              >
                <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type the name…" style={{ flex: 1 }} disabled={answered} />
                <button className="primary" disabled={answered || !typed.trim()}>
                  Check
                </button>
              </form>
            ) : (
              <div className="col">
                {choiceSet.map((id) => (
                  <button key={id} disabled={answered} onClick={() => submitName(STRUCTURES[id].fmaName, step.id)}>
                    {nm(id)}
                  </button>
                ))}
              </div>
            ))}
            {['nerve', 'origin', 'insertion', 'from'].includes(step.type) && (
              <div className="col">
                {mcOptions.map((l) => (
                  <button key={l} className="mc" disabled={answered} onClick={() => submitMC(l)}>
                    {l}
                  </button>
                ))}
              </div>
            )}
            {step.type === 'find' && !answered && <p className="muted small">Rotate with left-drag, pan with right-drag, zoom with the wheel.</p>}
          </>
        )}

        {step?.kind === 'dissect' && (
          <>
            <div className="eyebrow">Dissection</div>
            <h3>
              {target ? 'Name the glowing structure to remove it' : removed.size >= ids.length ? 'All structures removed.' : 'Finding the outermost structure…'}
            </h3>
            <div className="muted small">
              {removed.size} / {ids.length} removed
            </div>
            {target &&
              (nameMode === 'typed' ? (
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    submitName(typed, target)
                  }}
                >
                  <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type the name…" style={{ flex: 1 }} disabled={answered} />
                  <button className="primary" disabled={answered || !typed.trim()}>
                    Check
                  </button>
                  <button type="button" disabled={answered} onClick={() => submitName('', target)}>
                    Don't know
                  </button>
                </form>
              ) : (
                <div className="col">
                  {choiceSet.map((id) => (
                    <button key={id} disabled={answered} onClick={() => submitName(STRUCTURES[id].fmaName, target)}>
                      {nm(id)}
                    </button>
                  ))}
                </div>
              ))}
          </>
        )}

        {step?.kind === 'summary' && (
          <>
            <div className="eyebrow">{dissectOnly ? 'Dissection done' : 'Lesson complete'}</div>
            <h2>{dissectOnly ? `${score.total ? Math.round((100 * score.correct) / score.total) : 0}% correct` : `${goal} in a row`}</h2>
            <p className="muted">
              {dissectOnly
                ? "Dissect on its own doesn't complete a lesson: Start does, once its quiz is mastered. Your answers still count toward review."
                : `Mastered: ${goal} right in a row, with every structure answered correctly (${score.total ? Math.round((100 * score.correct) / score.total) : 0}% of all answers in the lesson). These structures are now in your daily review, scheduled by how well you knew them.`}
            </p>
            {lesson.note && <div className="card small">{lesson.note}</div>}
            <div className="col" style={{ marginTop: 10 }}>
              {ids.length >= 3 && (
                <button className="primary" onClick={onPins}>
                  Pin-labeling round
                </button>
              )}
              <button onClick={onPractice}>Practice this lesson</button>
              <button className="ghost" onClick={onExit}>
                Back to lessons
              </button>
            </div>
          </>
        )}

        {feedback && <div className={`feedback ${feedback.ok ? 'good' : 'bad'}`}>{feedback.text}</div>}

        {step && step.kind !== 'summary' && (
          <div className="row" style={{ marginTop: 'auto', justifyContent: 'space-between' }}>
            <span className="muted small">
              Step {si + 1} / {totalSteps}
            </span>
            <button className="primary" disabled={!canContinue} onClick={next} data-testid="lesson-next">
              {step.kind === 'overview' ? 'Start' : 'Continue →'}
            </button>
          </div>
        )}
      </aside>
    </div>
  )
}

function IntroduceCard({ id, n, of, known, isBones, exposure, view }: { id: string; n: number; of: number; known: string[]; isBones: boolean; exposure: Exposure; view: string }) {
  const s = STRUCTURES[id]
  const f = FACTS[id]
  const region = UNIT_OF_STRUCTURE[id]
  const oBones = f ? bonesInText(f.o, region) : []
  const iBones = f ? bonesInText(f.i, region) : []
  const ex = exposure[id]
  const hiddenBy =
    ex && ex.occluder && ex.occludedBy >= 0.25 && ex.occluder !== id && STRUCTURES[ex.occluder]
      ? `From the ${view} view it is partly hidden by the ${lower(ex.occluder)}.`
      : null
  const rel = isBones ? (known.length ? relationSentence(id, known) : null) : null
  return (
    <>
      <div className="eyebrow">
        New structure {n} of {of}
      </div>
      <h2>{s.name}</h2>
      {s.synonyms.length > 0 && <div className="muted small">Also called {s.synonyms.slice(0, 2).join(', ')}</div>}
      {rel && <p>{rel}</p>}
      {isBones && !rel && n === 1 && <p>Start by finding this one — the others will be described relative to it.</p>}
      {hiddenBy && <p className="muted small">{hiddenBy}</p>}
      {f && (
        <div className="facts">
          <div>
            <span className={`dot ${oBones.length ? 'o' : ''}`} />
            <b>Origin</b> {f.o}
          </div>
          <div>
            <span className={`dot ${iBones.length ? 'i' : ''}`} />
            <b>Insertion</b> {f.i}
          </div>
          <div>
            <b>Action</b> {f.a}
          </div>
          <div>
            <b>Innervation</b> {f.n}
          </div>
          {(oBones.length > 0 || iBones.length > 0) && (
            <div className="muted small">Glowing bones: green = origin, purple = insertion (soft-tissue attachments shown on the nearest bone).</div>
          )}
        </div>
      )}
      {!f && <StructureFactsList id={id} />}
      <WordOrigins name={s.name} />
      {sourceNote(s) && <div className="muted small">{sourceNote(s)}</div>}
    </>
  )
}

/** Reviewed facts for organs, vessels, nerves, brain and cartilage (labels depend on the system). */
export function StructureFactsList({ id }: { id: string }) {
  const f = STRUCTURE_FACTS[id]
  if (!f) return null
  const labels = factLabels(STRUCTURES[id].system)
  return (
    <div className="facts">
      {(Object.keys(labels) as (keyof typeof f)[]).map((k) =>
        f[k] ? (
          <div key={k}>
            <b>{labels[k]}</b> {f[k]}
          </div>
        ) : null
      )}
    </div>
  )
}

function ContrastCard({ a, b }: { a: string; b: string }) {
  const A = FACTS[a]
  const B = FACTS[b]
  const SA = STRUCTURE_FACTS[a]
  const SB = STRUCTURE_FACTS[b]
  const softLabels = SA && SB && STRUCTURES[a].system === STRUCTURES[b].system ? factLabels(STRUCTURES[a].system) : null
  const rel = !A && !B && !SA && !SB ? relationSentence(a, [b]) : null
  return (
    <>
      <div className="eyebrow">Don't mix these up</div>
      <h3>
        <span className="accent">{nm(a)}</span> vs <span className="accent-b">{nm(b)}</span>
      </h3>
      {rel && <p>{rel}</p>}
      {A && B && (
        <table className="contrast">
          <tbody>
            {(['o', 'i', 'a', 'n'] as const).map((k) => (
              <tr key={k}>
                <th>{{ o: 'Origin', i: 'Insertion', a: 'Action', n: 'Nerve' }[k]}</th>
                <td className="ca">{A[k]}</td>
                <td className="cb">{B[k]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {softLabels && (
        <table className="contrast">
          <tbody>
            {(Object.keys(softLabels) as (keyof typeof SA)[])
              .filter((k) => SA[k] || SB[k])
              .map((k) => (
                <tr key={k}>
                  <th>{softLabels[k]}</th>
                  <td className="ca">{SA[k] ?? '—'}</td>
                  <td className="cb">{SB[k] ?? '—'}</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
      <p className="muted small">Yellow = {lower(a)}, blue = {lower(b)}. Rotate to compare them.</p>
    </>
  )
}
