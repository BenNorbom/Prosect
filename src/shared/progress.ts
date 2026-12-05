// Progress data model shared by main (storage) and renderer (logic).
// Keys are STABLE structure ids (derived from FMA concept ids), never mesh ids,
// so model/content updates never orphan a user's progress.

export const CURRENT_SCHEMA_VERSION = 1

export type Skill = 'identify' | 'locate' | 'facts'

/** Serialized ts-fsrs card (dates stored as ISO strings). */
export interface StoredCard {
  due: string
  stability: number
  difficulty: number
  elapsed_days: number
  scheduled_days: number
  learning_steps: number
  reps: number
  lapses: number
  state: number
  last_review?: string
}

export interface ItemProgress {
  card: StoredCard
  seen: number
  correct: number
  lastResult: boolean
  lastSeen: string
}

export interface LessonProgress {
  completedAt: string
  bestScore: number // 0..1
  attempts: number
}

export interface Settings {
  /** Optional goal date (YYYY-MM-DD, '' = none) shown as a countdown on Home. Named for its first use; kept so saved progress stays valid. */
  medSchoolStart: string
  nameItMode: 'typed' | 'choice'
  newPerDay: number
  /** answers in a row the end-of-lesson quiz needs before a lesson is complete */
  masteryStreak: number
}

export interface ProgressData {
  schemaVersion: number
  createdAt: string
  updatedAt: string
  settings: Settings
  /** when settings were last changed on any device (used by sync to pick the newer settings) */
  settingsUpdatedAt?: string
  /** key = `${structureId}:${skill}` */
  items: Record<string, ItemProgress>
  lessons: Record<string, LessonProgress>
  notes: Record<string, string>
  /** YYYY-MM-DD -> number of answers that day (for streaks) */
  activity: Record<string, number>
}

export const DEFAULT_SETTINGS: Settings = {
  medSchoolStart: '',
  nameItMode: 'typed',
  newPerDay: 15,
  masteryStreak: 10
}

export function emptyProgress(now = new Date()): ProgressData {
  const iso = now.toISOString()
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    createdAt: iso,
    updatedAt: iso,
    settings: { ...DEFAULT_SETTINGS },
    items: {},
    lessons: {},
    notes: {},
    activity: {}
  }
}

export interface LoadResult {
  data: ProgressData
  /** true when the file was written by a NEWER app version: we must not overwrite it. */
  readOnly: boolean
  warning?: string
  path: string
}
