import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CURRICULUM, lessonRecord, lessonsByCategory, type Lesson } from '@shared/curriculum'
import { Viewer, type StyleFn, type ViewerHandle } from '../viewer/Viewer'
import { STRUCTURES, fmaIds, meshesOf, sidesOf, sourceNote, systemsOf } from '../data/catalog'
import { useApp } from '../state/store'
import { Drill, buildQuestions, type DrillResult } from './Drill'
import { mastery } from '../learning/scheduler'
import { FactsCard } from '../ui/FactsCard'
import { GuidedLesson } from './GuidedLesson'
import { useEnterKey } from '../ui/useEnterKey'

const GROUPS = lessonsByCategory()
// Which categories are expanded. Closed when the app starts; remembered while it runs, so coming back
// from a lesson shows the list the way you left it.
const openCategories = new Set<string>()

export function Lessons({ startLessonId, onStarted }: { startLessonId?: string | null; onStarted?: () => void }) {
  const [active, setActive] = useState<Lesson | null>(null)
  const [phase, setPhase] = useState<'guided' | 'review' | 'dissect' | 'tour' | 'drill' | 'pins' | 'result'>('guided')
  const [result, setResult] = useState<DrillResult | null>(null)
  const progress = useApp((s) => s.progress)

  useEffect(() => {
    if (startLessonId) {
      const l = CURRICULUM.flatMap((u) => u.lessons).find((x) => x.id === startLessonId)
      if (l) {
        setActive(l)
        setPhase('guided')
      }
      onStarted?.()
    }
  }, [startLessonId, onStarted])

  // e2e hook: open a lesson's pin-labelling round directly
  useEffect(() => {
    ;(window as any).__openPins = (id: string) => {
      const l = CURRICULUM.flatMap((u) => u.lessons).find((x) => x.id === id)
      if (!l) return false
      setActive(l)
      setPhase('pins')
      return true
    }
    ;(window as any).__openLesson = (id: string) => {
      const l = CURRICULUM.flatMap((u) => u.lessons).find((x) => x.id === id)
      if (!l) return false
      setActive(l)
      setPhase('guided')
      return true
    }
    ;(window as any).__lessonIds = () => CURRICULUM.flatMap((u) => u.lessons).map((l) => l.id)
    ;(window as any).__lessonSize = (id: string) => CURRICULUM.flatMap((u) => u.lessons).find((l) => l.id === id)?.structures.length ?? 0
  }, [])

  const pool = useMemo(() => (active ? active.structures.filter((id) => STRUCTURES[id]) : []), [active])
  const questions = useMemo(
    () =>
      active && phase === 'drill'
        ? buildQuestions(pool, { perStructure: true })
        : active && phase === 'pins'
          ? buildQuestions(pool, { count: 0 }).filter((q) => q.type === 'pins')
          : [],
    [active, phase, pool]
  )

  if (active && (phase === 'guided' || phase === 'dissect' || phase === 'review'))
    return <GuidedLesson key={active.id + phase} dissectOnly={phase === 'dissect'} reviewMode={phase === 'review'} lesson={active} onExit={() => setActive(null)} onPins={() => setPhase('pins')} onPractice={() => setPhase('drill')} />
  if (active && phase === 'tour') return <Tour lesson={active} onExit={() => setActive(null)} onPractice={() => setPhase('drill')} />
  if (active && (phase === 'drill' || phase === 'pins'))
    return (
      <Drill
        key={`${phase}:${active.id}`}
        title={phase === 'pins' ? active.title + ' — pins' : active.title}
        pool={pool}
        view={active.view}
        questions={questions}
        onExit={() => setActive(null)}
        onDone={(r) => {
          // practice never completes a lesson: only the lesson's own quiz, once mastered, does
          setResult(r)
          setPhase('result')
        }}
      />
    )
  if (active && phase === 'result' && result) {
    const score = result.total ? result.correct / result.total : 0
    return (
      <div className="page">
        <h1>{active.title}</h1>
        <div className="card col" style={{ maxWidth: 520 }}>
          <h2>{Math.round(score * 100)}% correct</h2>
          <p className="muted">
            {lessonRecord(progress.lessons, active)
              ? 'Your answers count toward your daily review.'
              : "Practice counts toward your daily review but doesn't complete the lesson: the lesson itself does, once you get its quiz right enough times in a row."}
          </p>
          <div className="row">
            <button onClick={() => setPhase('review')}>Review (shuffled)</button>
            <button onClick={() => setPhase('guided')}>Lesson again</button>
            <button onClick={() => setPhase('tour')}>Quick tour</button>
            <button onClick={() => setPhase('drill')}>Practice again</button>
            <button className="primary" onClick={() => setActive(null)}>
              Back to lessons
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <h1>Lessons</h1>
      <p className="muted">
        <b>Start</b> builds the region up on the skeleton one structure at a time — origins glow green, insertions purple — with quick checks along the way and a dissection at the end. <b>Dissect</b> jumps straight to peeling the region apart; <b>Practice only</b> is a fast mixed drill. A lesson is complete once its end quiz is mastered: it keeps asking, bringing back anything you miss, until you get 10 right in a row (fewer in small lessons; change the number in Settings). Once a lesson is complete, <b>Review</b> skips the build-up and quizzes every structure in a random order; <b>Relearn</b> replays the full lesson.
      </p>
      {GROUPS.map((c) => {
        const lessons = c.regions.flatMap((r) => r.lessons)
        const doneCount = lessons.filter((l) => lessonRecord(progress.lessons, l)).length
        return (
          <details
            key={c.id}
            className="lesson-category"
            data-testid={`category-${c.id}`}
            open={openCategories.has(c.id)}
            onToggle={(e) => {
              if ((e.currentTarget as HTMLDetailsElement).open) openCategories.add(c.id)
              else openCategories.delete(c.id)
            }}
          >
            <summary>
              <span className="lesson-category-title">{c.title}</span>
              <span className="muted small">
                {doneCount} / {lessons.length} complete
              </span>
            </summary>
            {c.regions.map((r) => (
              <div key={r.id} className="lesson-region">
                <h3 className="muted">{r.title}</h3>
                <div className="grid2">
                  {r.lessons.map((l) => {
                    const done = lessonRecord(progress.lessons, l)
                    const m = l.structures.reduce((a, id) => a + mastery(progress, id), 0) / l.structures.length
                    return (
                      <div key={l.id} className="card col">
                        <div className="row" style={{ justifyContent: 'space-between' }}>
                          <h3 style={{ margin: 0 }}>{l.title}</h3>
                          {done ? <span className="tag good">✓ {Math.round(done.bestScore * 100)}%</span> : <span className="tag">new</span>}
                        </div>
                        <div className="muted small">{l.structures.length} structures</div>
                        <div className="bar">
                          <div style={{ width: `${Math.round(m * 100)}%` }} />
                        </div>
                        <div className="row">
                          <button
                            className="primary"
                            onClick={() => {
                              setActive(l)
                              setPhase(done ? 'review' : 'guided')
                            }}
                          >
                            {done ? 'Review' : 'Start'}
                          </button>
                          {done && (
                            <button
                              title="Walk through the whole lesson again from the beginning"
                              onClick={() => {
                                setActive(l)
                                setPhase('guided')
                              }}
                            >
                              Relearn
                            </button>
                          )}
                          <button
                            onClick={() => {
                              setActive(l)
                              setPhase('drill')
                            }}
                          >
                            Practice only
                          </button>
                          <button
                            title="Name the outermost structure to peel it away, layer by layer"
                            onClick={() => {
                              setActive(l)
                              setPhase('dissect')
                            }}
                          >
                            Dissect
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </details>
        )
      })}
    </div>
  )
}

function Tour({ lesson, onExit, onPractice }: { lesson: Lesson; onExit(): void; onPractice(): void }) {
  const viewer = useRef<ViewerHandle>(null)
  const ids = lesson.structures.filter((id) => STRUCTURES[id])
  const [i, setI] = useState(-1) // -1 = overview
  const cur = i >= 0 ? ids[i] : null
  const shown = useMemo(() => new Set(ids), [ids])
  // bone lessons: bones only, the lesson's own glowing. (Every lesson teaches one kind of structure since v1.4.0;
  // a ligament or cartilage in a bone lesson would still be styled with the bones rather than as context.)
  const isBones = ids.some((id) => STRUCTURES[id].system === 'bone') && ids.every((id) => STRUCTURES[id].system === 'bone' || STRUCTURES[id].system === 'connective')
  const isSoft = ids.every((id) => STRUCTURES[id].system !== 'bone' && STRUCTURES[id].system !== 'muscle')
  const systems = useMemo(() => systemsOf(ids), [ids])

  const styleFn: StyleFn = useCallback(
    (file, info) => {
      if (cur && info.structureId === cur) return 'highlight'
      if (shown.has(info.structureId)) return 'normal'
      if (info.system === 'bone') return isBones ? 'dim' : isSoft ? 'ghost' : 'normal'
      return 'hidden'
    },
    [cur, shown, isBones, isSoft]
  )

  useEffect(() => {
    const t = setTimeout(async () => {
      const v = viewer.current
      if (!v) return
      await v.whenReady()
      if (!cur) await v.focus(ids.flatMap((id) => meshesOf(id)), lesson.view)
      else {
        const files = meshesOf(cur, sidesOf(cur)[0] === 'mid' ? 'mid' : 'right')
        const best = v.bestView(files, lesson.view)
        await v.focus(files, best, true, 2.4)
      }
    }, 60)
    return () => clearTimeout(t)
  }, [i]) // eslint-disable-line react-hooks/exhaustive-deps

  useEnterKey(i < ids.length - 1 ? () => setI(i + 1) : onPractice)

  const s = cur ? STRUCTURES[cur] : null
  return (
    <div className="workspace">
      <div className="side">
        <button className="ghost" onClick={onExit} style={{ alignSelf: 'flex-start' }}>
          ← Lessons
        </button>
        <h2>{lesson.title}</h2>
        {lesson.note && <div className="card small">{lesson.note}</div>}
        <div className="list">
          <button className={i === -1 ? 'sel' : ''} onClick={() => setI(-1)}>
            Overview
          </button>
          {ids.map((id, k) => (
            <button key={id} className={i === k ? 'sel' : ''} onClick={() => setI(k)}>
              {k + 1}. {STRUCTURES[id].name}
            </button>
          ))}
        </div>
        <div className="row">
          <button disabled={i <= -1} onClick={() => setI(i - 1)}>
            ← Prev
          </button>
          {i < ids.length - 1 ? (
            <button className="primary" onClick={() => setI(i + 1)}>
              Next →
            </button>
          ) : (
            <button className="primary" onClick={onPractice}>
              Start practice →
            </button>
          )}
        </div>
      </div>
      <div className="stage">
        <Viewer ref={viewer} systems={systems} styleFn={styleFn} styleKey={i} />
        {s && (
          <div className="quiz">
            <div className="prompt">
              <b>{s.name}</b>
            </div>
            {s.parts.length > 0 && <div className="muted small">Parts in this model: {s.parts.join(', ')}</div>}
            {sourceNote(s) && <div className="muted small">{sourceNote(s)}</div>}
            <FactsCard id={s.id} compact />
            {fmaIds(s).length > 0 && <div className="muted small" style={{ marginTop: 6 }}>FMA: {fmaIds(s).join(', ')}</div>}
          </div>
        )}
      </div>
    </div>
  )
}
