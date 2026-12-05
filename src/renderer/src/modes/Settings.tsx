import { useEffect, useState } from 'react'
import { useApp } from '../state/store'
import { ATTRIBUTION, STRUCTURE_LIST } from '../data/catalog'
import { describeUpdate, installUpdate, useUpdateStatus } from '../ui/UpdateBanner'
import { TOKEN_URL, accountsAvailable, connectSync, disconnectSync, syncNow, useSyncStatus } from '../state/sync'
import { AccountCard, ago } from '../ui/AccountCard'
import { MASTERY_STREAK_CHOICES } from '@shared/lessonPlan'

export function Settings() {
  const progress = useApp((s) => s.progress)
  const update = useApp((s) => s.update)
  const load = useApp((s) => s.load)
  const [info, setInfo] = useState<{ version: string; userData: string } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    window.anatomy?.appInfo().then(setInfo)
  }, [])
  const upd = useUpdateStatus()
  const set = (k: keyof typeof progress.settings, v: any) => update((p) => ({ ...p, settings: { ...p.settings, [k]: v }, settingsUpdatedAt: new Date().toISOString() }))

  return (
    <div className="page" style={{ maxWidth: 760 }}>
      <h1>Settings</h1>
      <AccountCard />
      <div className="card col" style={accountsAvailable ? { marginTop: 14 } : undefined}>
        <h3>Study plan</h3>
        <label className="col">
          <span className="muted small">Goal date (optional: an exam, a course start…)</span>
          <div className="row">
            <input type="date" value={progress.settings.medSchoolStart} onChange={(e) => set('medSchoolStart', e.target.value)} style={{ maxWidth: 220 }} />
            {progress.settings.medSchoolStart && <button onClick={() => set('medSchoolStart', '')}>Clear</button>}
          </div>
        </label>
        <label className="col">
          <span className="muted small">"Name it" questions</span>
          <select value={progress.settings.nameItMode} onChange={(e) => set('nameItMode', e.target.value)} style={{ maxWidth: 320 }}>
            <option value="typed">Type the name (recommended — strongest recall)</option>
            <option value="choice">Multiple choice (easier)</option>
          </select>
        </label>
        <label className="col">
          <span className="muted small">To complete a lesson, its quiz keeps going until you get this many right in a row (small lessons ask for at most twice their size)</span>
          <select value={progress.settings.masteryStreak} onChange={(e) => set('masteryStreak', Number(e.target.value))} style={{ maxWidth: 320 }} data-testid="mastery-streak">
            {MASTERY_STREAK_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n} in a row{n === 10 ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="card col" style={{ marginTop: 14 }}>
        <h3>Your progress</h3>
        <p className="muted small">
          Progress is saved automatically to <code>{info?.userData ?? '%APPDATA%\\AnatomyViz'}\progress.json</code>, with daily backups in the
          <code> backups</code> folder. Installing a new version never touches this folder.
        </p>
        <div className="row">
          <button
            onClick={async () => {
              const r = await window.anatomy.exportProgress()
              setMsg(r.ok ? `Exported to ${r.path}` : null)
            }}
          >
            Export progress…
          </button>
          <button
            onClick={async () => {
              const r = await window.anatomy.importProgress()
              if (r.ok) {
                await load()
                setMsg('Progress imported (your previous progress was backed up first).')
              } else if (r.error) setMsg(r.error)
            }}
          >
            Import progress…
          </button>
        </div>
        {msg && <div className="small">{msg}</div>}
      </div>

      <SyncCard />

      <div className="card col" style={{ marginTop: 14 }}>
        <h3>Updates</h3>
        <div className="small" data-testid="update-status">{describeUpdate(upd)}</div>
        <div className="row">
          <button onClick={() => window.anatomy?.checkForUpdates()} disabled={upd.state === 'checking' || upd.state === 'downloading'}>
            Check for updates
          </button>
          {upd.state === 'ready' && (
            <button className="primary" onClick={installUpdate}>
              Restart to update
            </button>
          )}
          {upd.state === 'manual' && (
            <button className="primary" onClick={installUpdate}>
              Download {upd.version}
            </button>
          )}
        </div>
        <div className="small muted">New versions download in the background. Your progress folder is never touched by updates.</div>
      </div>

      <div className="card col" style={{ marginTop: 14 }}>
        <h3>About</h3>
        <div className="small">Prosect {info?.version ?? ''} · {STRUCTURE_LIST.length} structures</div>
        <div className="small muted">
          3D models: {ATTRIBUTION}. Some muscles absent from BodyParts3D 4.0 (e.g. latissimus dorsi, rectus abdominis, muscles of mastication and
          facial expression) and the lung lobes come from BodyParts3D 3.0 (© DBCLS, CC BY-SA 2.1 Japan) and were aligned to the 4.0 body with a measured warp.
        </div>
        <div className="small muted">
          Structure names follow the Foundational Model of Anatomy (FMA). Genital and sexual organs, skin and hair are intentionally not
          included.
        </div>
      </div>
    </div>
  )
}

function SyncCard() {
  const st = useSyncStatus()
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  if (st.via === 'account') return null // the account syncs this device
  const card = (
    <div className="card col" style={{ marginTop: 14 }} data-testid="sync-card">
      <h3>{accountsAvailable ? 'Sync with a GitHub token' : 'Sync between devices'}</h3>
      {st.via === 'gist' ? (
        <>
          <div className="small">
            {st.state === 'syncing' ? 'Syncing…' : `Last synced ${ago(st.lastSync)}.`}
            {st.message && <span className={st.state === 'error' ? undefined : 'muted'} style={st.state === 'error' ? { color: 'var(--bad)' } : undefined}> {st.message}</span>}
          </div>
          <div className="row">
            <button onClick={() => syncNow()} disabled={st.state === 'syncing'}>
              Sync now
            </button>
            <button
              onClick={() => {
                if (confirm('Stop syncing on this device? Your progress here is kept.')) disconnectSync()
              }}
            >
              Disconnect
            </button>
          </div>
          <div className="small muted">
            Syncs when the app opens, about 20 seconds after you study, when you switch away or come back, and every 5 minutes. Study from
            either device is combined; nothing is overwritten.
          </div>
        </>
      ) : (
        <>
          <p className="muted small">
            Keep your phone and computer in step through a private GitHub Gist. Do this once on each device, with the same GitHub account:
          </p>
          <ol className="small" style={{ margin: 0, paddingLeft: 20 }}>
            <li>
              <a href={TOKEN_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>
                Create a GitHub token
              </a>{' '}
              (it is pre-set to the <b>gist</b> permission only; choose "No expiration" or a long expiry), then copy it.
            </li>
            <li>Paste it below and tap Connect. Your progress on this device is merged with the other one.</li>
          </ol>
          <div className="row">
            <input
              type="password"
              autoComplete="off"
              placeholder="ghp_…"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              style={{ flex: 1, minWidth: 0, maxWidth: 360 }}
            />
            <button
              className="primary"
              disabled={busy || !token.trim()}
              onClick={async () => {
                setBusy(true)
                setErr(null)
                try {
                  await connectSync(token)
                  setToken('')
                } catch (e) {
                  setErr(e instanceof TypeError ? 'Could not reach GitHub. Check your connection.' : (e as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy ? 'Connecting…' : 'Connect'}
            </button>
          </div>
          {err && <div className="small" style={{ color: 'var(--bad)' }}>{err}</div>}
          <div className="small muted">The token is stored only on this device. It can read and write your gists, nothing else.</div>
        </>
      )}
    </div>
  )
  if (!accountsAvailable || st.via === 'gist') return card
  // With accounts on, the token method is for people who already use it (or prefer not to make an account).
  return (
    <details style={{ marginTop: 14 }}>
      <summary className="small muted" style={{ cursor: 'pointer' }}>Other ways to sync: a GitHub token</summary>
      {card}
    </details>
  )
}
