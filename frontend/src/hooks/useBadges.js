// ============================================================
// hooks/useBadges.js — header-এর unread count (chat + notification)
//
// সব বেল component একই module-level store শেয়ার করে — যত কম্পোনেন্টই
// useBadges() ডাকুক, polling loop মাত্র একটা, request মাত্র একটা (/api/badges)।
// আগে: ChatBell (২ request/মিনিট, পুরো thread list) + NotificationBell
// (১ request/মিনিট, ২০টা পুরো row) = ৩ ভারী request/মিনিট/ইউজার।
// এখন: ১টা হালকা request/মিনিট/ইউজার, ট্যাব hidden থাকলে ০।
// ============================================================

import { useEffect, useState, useCallback } from 'react'
import api from '../api/axios'
import { createPoller } from '../utils/poller'

const POLL_INTERVAL_MS = 60_000

let state = { chatUnread: 0, notificationUnread: 0 }
const listeners = new Set()
let poller = null

const emit = () => listeners.forEach((l) => l(state))

const setState = (patch) => {
  const next = { ...state, ...patch }
  if (next.chatUnread === state.chatUnread && next.notificationUnread === state.notificationUnread) return
  state = next
  emit()
}

const fetchBadges = async () => {
  const res = await api.get('/badges') // ব্যর্থ হলে throw → poller backoff করবে
  const d = res.data?.data || {}
  setState({
    chatUnread: d.chat_unread || 0,
    notificationUnread: d.notification_unread || 0,
  })
}

const subscribe = (listener) => {
  listeners.add(listener)
  if (listeners.size === 1) {
    poller = createPoller(fetchBadges, POLL_INTERVAL_MS)
    poller.start()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && poller) {
      poller.stop()
      poller = null
    }
  }
}

export default function useBadges() {
  const [snap, setSnap] = useState(state)

  useEffect(() => {
    setSnap(state)
    return subscribe(setSnap)
  }, [])

  // optimistic আপডেট — "সব পড়া হলো" চাপলে সাথে সাথে ০, পরের poll-এ সার্ভারের সংখ্যা মিলে যাবে
  const setNotificationUnread = useCallback((n) => {
    setState({ notificationUnread: typeof n === 'function' ? n(state.notificationUnread) : n })
  }, [])

  const refresh = useCallback(() => (poller ? poller.trigger() : fetchBadges().catch(() => {})), [])

  return { ...snap, setNotificationUnread, refresh }
}
