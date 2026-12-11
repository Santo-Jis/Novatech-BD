import { useEffect, useRef } from 'react'
import { createPoller } from '../utils/poller'

/**
 * usePolling(fn, intervalMs, opts)
 *   fn           — async ফাংশন; ব্যর্থতায় throw করো (তাহলে backoff হবে)
 *   intervalMs   — স্বাভাবিক ব্যবধান
 *   opts.enabled — false হলে থামে (default true)
 *   opts.immediate — mount-এ সাথে সাথে একবার চালাবে কিনা (default true)
 * hidden ট্যাবে থামে, visible হলে একবার refresh করে আবার চলে।
 */
export default function usePolling(fn, intervalMs, { enabled = true, immediate = true, jitter, maxBackoffMs } = {}) {
  const fnRef = useRef(fn)
  useEffect(() => { fnRef.current = fn }, [fn])

  useEffect(() => {
    if (!enabled) return undefined
    const poller = createPoller(() => fnRef.current(), intervalMs, { jitter, maxBackoffMs })
    poller.start({ immediate })
    return () => poller.stop()
  }, [intervalMs, enabled, immediate, jitter, maxBackoffMs])
}
