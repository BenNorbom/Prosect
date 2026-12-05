import { useEffect, useRef } from 'react'

/**
 * Enter moves on, wherever the keyboard focus is (a button clicked earlier, the 3D view, nothing at all).
 * Pass null while there is nothing to move on to, so Enter keeps its usual job (submitting a typed answer).
 *
 * The Enter that submits an answer cannot also move on: the browser submits the form after the keydown has
 * finished, when there was still nothing to move on to. A held key counts once.
 */
export function useEnterKey(action: (() => void) | null) {
  const latest = useRef(action)
  latest.current = action
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if (!latest.current) return
      e.preventDefault() // or a focused button would be clicked as well
      if (!e.repeat) latest.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
