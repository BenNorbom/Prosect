import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Viewer, type Pin, type ScreenRect, type StyleFn, type ViewerHandle } from '../viewer/Viewer'
import { MESHES, STRUCTURES, matcher, meshesOf, sidesOf, systemsOf, type Side } from '../data/catalog'
import { useApp } from '../state/store'
import type { View } from '@shared/curriculum'
import { FACTS } from '@shared/facts'
import { nerveLabel } from '../ui/FactsCard'
import { useEnterKey } from '../ui/useEnterKey'

export type Question =
  | { type: 'find'; id: string }
  | { type: 'name'; id: string; side: Side }
  | { type: 'nerve'; id: string; side: Side }
  | { type: 'pins'; items: { id: string; side: Side }[] }

export interface DrillResult {
  correct: number
  total: number
}

const CAN_HOVER = typeof matchMedia === 'function' && matchMedia('(hover: hover)').matches

const shuffle = <T,>(a: T[]) => {
  const b = a.slice()
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[b[i], b[j]] = [b[j], b[i]]
  }
  return b
}
const pickSide = (id: string): Side => {
  const s = sidesOf(id)
  return s[Math.floor(Math.random() * s.length)]
}

/** Build a mixed question set over a pool of structure ids. */
export function buildQuestions(ids: string[], opts: { perStructure?: boolean; count?: number; pins?: boolean } = {}): Question[] {
  const pool = ids.filter((id) => STRUCTURES[id])
  const qs: Question[] = []
  if (opts.perStructure) {
    for (const id of pool) {
      qs.push({ type: 'find', id })
      qs.push({ type: 'name', id, side: pickSide(id) })
      if (FACTS[id]) qs.push({ type: 'nerve', id, side: pickSide(id) })
    }
  } else {
    const n = opts.count ?? 15
    for (let i = 0; i < n && pool.length; i++) {
      const id = pool[i % pool.length]
      const r = Math.random()
      qs.push(
        FACTS[id] && r < 0.25
          ? { type: 'nerve', id, side: pickSide(id) }
          : r < 0.62
            ? { type: 'find', id }
            : { type: 'name', id, side: pickSide(id) }
      )
    }
  }
  const out = shuffle(qs)
  if (opts.pins !== false && pool.length >= 3) {
    // every structure is a candidate, in random order; the round pins up to 6 of them that can be marked
    // unambiguously from one camera (Viewer.pinLayout), choosing the side itself
    out.push({ type: 'pins', items: shuffle(pool).map((id) => ({ id, side: pickSide(id) })) })
  }
  return out
}

interface Props {
  title: string
  pool: string[]
  /** structures shown for context (default: pool) */
  context?: string[]
  view: View
  questions: Question[]
  onDone(r: DrillResult): void
  onExit(): void
}

type Feedback = { ok: boolean; text: string; correctFiles?: string[]; wrongFiles?: string[] } | null

export function Drill({ title, pool, context, view, questions, onDone, onExit }: Props) {
  const viewer = useRef<ViewerHandle>(null)
  const answer = useApp((s) => s.answer)
  const nameMode = useApp((s) => s.progress.settings.nameItMode)
  const [qi, setQi] = useState(0)
  const [score, setScore] = useState<DrillResult>({ correct: 0, total: 0 })
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [typed, setTyped] = useState('')
  const [pins, setPins] = useState<(Pin & { badge: [number, number] })[]>([])
  const [hoverPin, setHoverPin] = useState<string | null>(null)
  const [laidOut, setLaidOut] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const [pinItems, setPinItems] = useState<{ id: string; side: Side }[]>([])
  const [placed, setPlaced] = useState<Record<string, string>>({}) // pinKey -> structureId
  const [picked, setPicked] = useState<string | null>(null)
  const [checked, setChecked] = useState(false)
  const started = useRef(Date.now())
  const q = questions[qi]
  const shown = useMemo(() => new Set(context ?? pool), [context, pool])
  const isBoneDrill = pool.every((id) => STRUCTURES[id]?.system === 'bone')
  const isSoftDrill = pool.every((id) => STRUCTURES[id] && STRUCTURES[id].system !== 'bone' && STRUCTURES[id].system !== 'muscle')
  const systems = useMemo(() => systemsOf([...shown]), [shown])

  const targetFiles = useMemo(() => {
    if (!q) return []
    if (q.type === 'find') return []
    if (q.type === 'name' || q.type === 'nerve') return meshesOf(q.id, q.side)
    return []
  }, [q])

  const styleFn: StyleFn = useCallback(
    (file, info) => {
      if (feedback?.correctFiles?.includes(file)) return 'good'
      if (feedback?.wrongFiles?.includes(file)) return 'bad'
      if (targetFiles.includes(file)) return 'highlight'
      if (q?.type === 'pins' && checked) {
        const item = pinItems.find((it) => meshesOf(it.id, it.side).includes(file))
        if (item) return placed[`${item.id}:${item.side}`] === item.id ? 'good' : 'bad'
      }
      // hovering a pin shows exactly which structure it marks (not its name)
      if (q?.type === 'pins' && hoverPin) {
        const item = pinItems.find((it) => `${it.id}:${it.side}` === hoverPin)
        if (item && meshesOf(item.id, item.side).includes(file)) return 'select'
      }
      if (shown.has(info.structureId)) return 'normal'
      if (info.system === 'bone') return isBoneDrill ? 'dim' : isSoftDrill ? 'ghost' : 'normal'
      return 'hidden'
    },
    [feedback, targetFiles, q, checked, placed, shown, isBoneDrill, isSoftDrill, hoverPin, pinItems]
  )
  const styleKey = `${qi}:${feedback ? 1 : 0}:${checked ? 1 : 0}:${Object.keys(placed).length}:${hoverPin ?? ''}`

  // camera + pins per question
  useEffect(() => {
    if (!q) return
    started.current = Date.now()
    setTyped('')
    setFeedback(null)
    setChecked(false)
    setPlaced({})
    setPicked(null)
    setPins([])
    setPinItems([])
    setHoverPin(null)
    setLaidOut(false)
    const all = [...shown].flatMap((id) => meshesOf(id))
    let alive = true
    const run = async () => {
      // allow the style pass to apply before raycasting
      await new Promise((r) => setTimeout(r, 60))
      // the 3D canvas mounts asynchronously (separate reconciler): wait for its handle, or the round shows no pins
      for (let i = 0; i < 400 && !viewer.current && alive; i++) await new Promise((r) => setTimeout(r, 25))
      const v = viewer.current
      if (!v || !alive) return
      await v.whenReady()
      if (!alive) return
      if (q.type === 'name' || q.type === 'nerve') {
        const best = v.bestView(targetFiles, view)
        await v.focus(targetFiles, best, true, 2.2)
      } else if (q.type === 'pins') {
        // only structures that can be marked unambiguously get a pin (see Viewer.pinLayout)
        const { spots: found } = v.pinLayout(all, q.items.map((it) => it.id), view, 6, overlays())
        const spots = found.length >= 2 ? found : [] // a single pin is not a labelling question
        setPinItems(spots.map((s) => ({ id: s.id, side: s.side })))
        setPins(spots.map((s) => ({ id: `${s.id}:${s.side}`, position: s.pos, badge: s.badge, content: null })))
        setLaidOut(true)
      } else {
        await v.focus(all, view)
      }
    }
    run()
    return () => {
      alive = false
    }
  }, [qi]) // eslint-disable-line react-hooks/exhaustive-deps

  // e2e hooks (read-only)
  useEffect(() => {
    const w = window as any
    w.__highlightedName = () => (q?.type === 'name' ? STRUCTURES[q.id].fmaName : '')
    w.__nerveAnswer = () => (q?.type === 'nerve' ? nerveLabel(q.id) : '')
    w.__pinOrder = () => (q?.type === 'pins' ? pinItems.map((it) => STRUCTURES[it.id].name) : [])
  }, [q, pinItems])

  /** canvas areas covered by the toolbar, the question panel (at its tallest) and the orientation note */
  const overlays = (): ScreenRect[] => {
    const box = stage.current?.getBoundingClientRect()
    if (!box) return []
    const out: ScreenRect[] = []
    const add = (r: DOMRect | undefined, pad = 6) =>
      r && r.width && out.push({ x: r.left - box.left - pad, y: r.top - box.top - pad, w: r.width + 2 * pad, h: r.height + 2 * pad })
    add(stage.current!.querySelector('.toolbar')?.getBoundingClientRect())
    add(document.getElementById('orient')?.getBoundingClientRect())
    const quiz = stage.current!.querySelector('.quiz')?.getBoundingClientRect()
    // the panel grows once the names are in it: keep its tallest size (prompt, two rows of names, button) clear
    if (quiz) add(new DOMRect(quiz.left, quiz.bottom - 190, quiz.width, 190))
    return out
  }

  const elapsed = () => Date.now() - started.current
  const finishQuestion = (ok: boolean, n = 1, nCorrect = ok ? 1 : 0) => setScore((s) => ({ correct: s.correct + nCorrect, total: s.total + n }))

  const next = () => {
    if (qi + 1 >= questions.length) onDone(score)
    else {
      // clear the answer in the same render as the question change: the next typed question's box must be
      // enabled when it appears, or it cannot take the keyboard focus
      setFeedback(null)
      setTyped('')
      setChecked(false)
      setQi(qi + 1)
    }
  }

  // ---- Find it ----
  const onPick = (file: string | null) => {
    if (!q || q.type !== 'find' || feedback || !file) return
    const clicked = MESHES[file].structureId
    const ok = clicked === q.id
    answer(q.id, 'locate', ok, elapsed())
    finishQuestion(ok)
    setFeedback(
      ok
        ? { ok, text: `Correct — ${STRUCTURES[q.id].name}.`, correctFiles: meshesOf(q.id) }
        : { ok, text: `That was ${STRUCTURES[clicked].name}. The ${STRUCTURES[q.id].name} is shown in green.`, correctFiles: meshesOf(q.id), wrongFiles: meshesOf(clicked) }
    )
  }

  // ---- Name it ----
  const submitName = (text: string) => {
    if (!q || q.type !== 'name' || feedback) return
    const r = matcher.check(text, q.id)
    answer(q.id, 'identify', r.correct, elapsed(), r.spellingCorrected)
    finishQuestion(r.correct)
    const name = STRUCTURES[q.id].name
    setFeedback(
      r.correct
        ? { ok: true, text: r.spellingCorrected ? `Correct (check spelling): ${name}` : `Correct — ${name}.`, correctFiles: targetFiles }
        : {
            ok: false,
            text: `Not quite. This is the ${name}.${r.matchedOtherId ? ` (“${text}” is the ${STRUCTURES[r.matchedOtherId].name}.)` : ''}`,
            correctFiles: targetFiles
          }
    )
  }
  // ---- Nerve (fact) question ----
  const nerveChoices = useMemo(() => {
    if (!q || q.type !== 'nerve') return []
    const correct = nerveLabel(q.id)
    const fromPool = shuffle(pool.filter((id) => FACTS[id]).map(nerveLabel))
    const fromAll = shuffle(Object.keys(FACTS).map(nerveLabel))
    const opts: string[] = []
    for (const l of [...fromPool, ...fromAll]) if (l !== correct && !opts.includes(l) && opts.length < 3) opts.push(l)
    return shuffle([correct, ...opts])
  }, [q, pool])
  const submitNerve = (label: string) => {
    if (!q || q.type !== 'nerve' || feedback) return
    const ok = label === nerveLabel(q.id)
    answer(q.id, 'facts', ok, elapsed())
    finishQuestion(ok)
    setFeedback({ ok, text: (ok ? 'Correct — ' : 'Not quite. ') + STRUCTURES[q.id].name + ': ' + FACTS[q.id].n, correctFiles: targetFiles })
  }

  const choices = useMemo(() => {
    if (!q || q.type !== 'name') return []
    const others = shuffle(pool.filter((id) => id !== q.id)).slice(0, 3)
    return shuffle([q.id, ...others])
  }, [q, pool])

  // ---- Pins ----
  const checkPins = () => {
    if (!q || q.type !== 'pins') return
    let c = 0
    for (const it of pinItems) {
      const ok = placed[`${it.id}:${it.side}`] === it.id
      if (ok) c++
      answer(it.id, 'identify', ok, elapsed() / pinItems.length)
    }
    finishQuestion(c === pinItems.length, pinItems.length, c)
    setChecked(true)
  }

  const pinNodes: Pin[] =
    q?.type === 'pins'
      ? pins.map((p, i) => {
          const item = pinItems[i]
          const placedId = placed[p.id]
          const status = checked ? (placedId === item.id ? 'good' : 'bad') : placedId ? 'drop' : ''
          const [dx, dy] = p.badge
          const leader = dx !== 0 || dy !== 0
          const drop = (id: string) =>
            setPlaced((pl) => {
              const n = { ...pl }
              for (const k of Object.keys(n)) if (n[k] === id) delete n[k]
              n[p.id] = id
              return n
            })
          return {
            ...p,
            content: (
              <div className="pin-anchor">
                {leader && (
                  <>
                    <svg className="pin-leader" aria-hidden="true">
                      <line x1={0} y1={0} x2={dx} y2={dy} className="under" />
                      <line x1={0} y1={0} x2={dx} y2={dy} />
                    </svg>
                    <div className={`pin-mark ${status}`} />
                  </>
                )}
                <div
                  className={`pin ${status}`}
                  style={{ left: dx, top: dy }}
                  data-pin={i + 1}
                  onMouseEnter={() => setHoverPin(p.id)}
                  onMouseLeave={() => setHoverPin((h) => (h === p.id ? null : h))}
                  onClick={() => {
                    if (checked) return
                    if (picked) {
                      drop(picked)
                      setPicked(null)
                    } else if (placedId) {
                      setPlaced((pl) => {
                        const n = { ...pl }
                        delete n[p.id]
                        return n
                      })
                    }
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    const id = e.dataTransfer.getData('text/plain')
                    if (id && !checked) drop(id)
                  }}
                >
                  <div className="dot">{i + 1}</div>
                  {placedId && <div className="lbl">{STRUCTURES[placedId].name}</div>}
                  {checked && placedId !== item.id && <div className="lbl" style={{ top: 24, color: 'var(--good)' }}>{STRUCTURES[item.id].name}</div>}
                </div>
              </div>
            )
          }
        })
      : []

  // Enter does what the highlighted button would: check the pin labels, or move on
  const pinsRound = q?.type === 'pins'
  const readyToCheck = pinsRound && !checked && pinItems.length > 0 && Object.keys(placed).length >= pinItems.length
  const readyForNext = !!feedback || checked || (pinsRound && laidOut && !pinItems.length)
  useEnterKey(readyForNext ? next : readyToCheck ? checkPins : null)

  if (!q) return null
  return (
    <div className="workspace full">
      <div className="stage" ref={stage}>
        <Viewer ref={viewer} systems={systems} styleFn={styleFn} styleKey={styleKey} onPick={q.type === 'find' ? onPick : undefined} pins={pinNodes} />
        <div className="toolbar">
          <button onClick={onExit}>← Exit</button>
          <span className="tag">{title}</span>
          <span className="tag">
            Question {qi + 1} / {questions.length}
          </span>
          <span className="tag good">
            {score.correct} / {score.total} correct
          </span>
          <button onClick={() => viewer.current?.focus([...shown].flatMap((id) => meshesOf(id)), view)}>Re-center</button>
        </div>
        <div className="quiz">
          {q.type === 'find' && (
            <>
              <div className="prompt">
                Click the <b>{STRUCTURES[q.id].name}</b>
                <span className="muted small"> (either side) — rotate with left-drag, pan with right-drag, zoom with the wheel</span>
              </div>
            </>
          )}
          {q.type === 'nerve' && (
            <>
              <div className="prompt">Which nerve supplies the highlighted muscle?</div>
              <div className="choices">
                {nerveChoices.map((l) => (
                  <button key={l} disabled={!!feedback} onClick={() => submitNerve(l)} style={{ textAlign: 'left' }}>
                    {l}
                  </button>
                ))}
              </div>
            </>
          )}
          {q.type === 'name' && (
            <>
              <div className="prompt">Name the highlighted structure</div>
              {nameMode === 'typed' ? (
                <form
                  key={qi}
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    submitName(typed)
                  }}
                >
                  <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type the name…" style={{ flex: 1 }} disabled={!!feedback} />
                  <button className="primary" disabled={!!feedback || !typed.trim()}>
                    Check
                  </button>
                  <button type="button" disabled={!!feedback} onClick={() => submitName('')}>
                    Don't know
                  </button>
                </form>
              ) : (
                <div className="choices">
                  {choices.map((id) => (
                    <button key={id} disabled={!!feedback} onClick={() => submitName(STRUCTURES[id].fmaName)}>
                      {STRUCTURES[id].name}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          {q.type === 'pins' && (
            <>
              <div className="prompt">
                {!CAN_HOVER ? 'Label the numbered pins — tap a name, then tap its pin.' : 'Label the numbered pins — click a name, then click its pin (or drag it).'}
              </div>
              {laidOut && pinItems.length < 2 && (
                <p className="muted small">None of these structures can be pinned clearly from one view, so this round is skipped.</p>
              )}
              {pinItems.length >= 1 && CAN_HOVER && <p className="muted small" style={{ marginTop: -4, marginBottom: 8 }}>Point at a pin to see the structure it marks.</p>}
              <div className="wordbank">
                {shuffleStable(pinItems.map((it) => it.id), qi).map((id) => (
                  <span
                    key={id}
                    className={`word ${Object.values(placed).includes(id) ? 'used' : ''} ${picked === id ? 'picked' : ''}`}
                    draggable={!checked}
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', id)}
                    onClick={() => !checked && setPicked(picked === id ? null : id)}
                  >
                    {STRUCTURES[id].name}
                  </span>
                ))}
              </div>
              <div className="row" style={{ marginTop: 10 }}>
                {!checked ? (
                  pinItems.length ? (
                    <button className="primary" disabled={Object.keys(placed).length < pinItems.length} onClick={checkPins}>
                      Check labels
                    </button>
                  ) : laidOut ? (
                    <button className="primary" onClick={next}>
                      {qi + 1 >= questions.length ? 'Finish' : 'Next →'}
                    </button>
                  ) : null
                ) : (
                  <span className="feedback">
                    {pinItems.filter((it) => placed[`${it.id}:${it.side}`] === it.id).length} / {pinItems.length} correct
                  </span>
                )}
              </div>
            </>
          )}
          {feedback && <div className={`feedback ${feedback.ok ? 'good' : 'bad'}`} style={{ marginTop: 10 }}>{feedback.text}</div>}
          {(feedback || checked) && (
            <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
              <button className="primary" autoFocus onClick={next}>
                {qi + 1 >= questions.length ? 'Finish' : 'Next →'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function shuffleStable<T>(a: T[], seed: number): T[] {
  const b = a.slice()
  let s = seed * 9301 + 49297
  for (let i = b.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280
    const j = Math.floor((s / 233280) * (i + 1))
    ;[b[i], b[j]] = [b[j], b[i]]
  }
  return b
}
