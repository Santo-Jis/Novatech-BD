import axios from 'axios'
import toast from 'react-hot-toast'
import { Capacitor } from '@capacitor/core'

// ============================================================
// IN-MEMORY TOKEN STORE
// ─────────────────────────────────────────────────────────────
// accessToken আর localStorage-এ রাখা হয় না।
// localStorage = disk — যেকোনো third-party script বা XSS-এ পড়া যায়।
// Memory = JS heap — শুধু এই tab-এর JS পড়তে পারে।
//
// ট্রেডঅফ: page refresh-এ token হারায়।
// সমাধান: refresh হলে /auth/refresh call → refreshToken (HttpOnly cookie)
//         দিয়ে নতুন accessToken নেওয়া হয় — silent re-auth।
// ============================================================
let _accessToken = null

export const tokenStore = {
  get: ()        => _accessToken,
  set: (token)   => { _accessToken = token },
  clear: ()      => { _accessToken = null },
}

// ✅ COOKIE FIX: production-এ (Vercel browser) relative '/api' — vercel.json rewrite backend-এ proxy করে,
//    তাই refreshToken cookie same-origin থাকে, Chrome third-party cookie block এড়ানো যায়।
// ✅ NATIVE APP FIX: Capacitor APK-তে এই rewrite নেই (server.url সেট নেই capacitor.config.json-এ),
//    তাই native platform-এ সবসময় Render-এর পূর্ণ URL ব্যবহার করা হচ্ছে (customer app-এর মতোই ফিক্স)।
const api = axios.create({
  baseURL: Capacitor.isNativePlatform()
    ? (import.meta.env.VITE_API_URL || 'https://zovorix.onrender.com/api')
    : import.meta.env.DEV
      ? (import.meta.env.VITE_API_URL || 'http://localhost:5000/api')
      : '/api',
  timeout: 12000,
  withCredentials: true,   // HttpOnly cookie cross-origin পাঠাতে হলে লাগবে
  headers: {
    'Content-Type': 'application/json'
  }
})

export function isNetworkError(error) {
  return (
    !error.response &&
    (error.code === 'ECONNABORTED' ||
     error.code === 'ERR_NETWORK' ||
     error.message === 'Network Error')
  )
}

// interceptor যদি আগেই toast দিয়ে থাকে তাহলে component আবার দেবে না।
// component-এ catch block-এ এভাবে ব্যবহার করো:
//   catch (err) { if (!err._toastShown) toast.error(err.response?.data?.message || '...') }
export function toastShown(error) {
  return !!error?._toastShown
}

// অফলাইনে অ্যাপ খুললে access token থাকে না — নেট পেলে প্রথম request-এর আগে নেওয়া হয়
let sessionRefresh = null
function restoreSession() {
  sessionRefresh ||= api.post('/auth/refresh', {})
    .then(res => { tokenStore.set(res.data.data.accessToken); tokenStore.pending = false })
    .catch(err => {
      const s = err.response?.status
      if (s === 401 || s === 403) { tokenStore.pending = false; window.location.href = '/login' }
      throw err
    })
    .finally(() => { sessionRefresh = null })
  return sessionRefresh
}

api.interceptors.request.use(
  async (config) => {
    if (tokenStore.pending && !tokenStore.get() && !config.url?.includes('/auth/') && !config.url?.includes('/portal/')) {
      await restoreSession()
    }
    const token = tokenStore.get()   // ✅ memory থেকে — localStorage নয়
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => Promise.reject(error)
)

let isRefreshing = false
let failedQueue  = []

const processQueue = (error, token = null) => {
  failedQueue.forEach(prom => {
    if (error) prom.reject(error)
    else       prom.resolve(token)
  })
  failedQueue = []
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config

    // ✅ FIX: Customer Portal routes-এ redirect করবো না
    const isPortalRoute = originalRequest?.url?.includes('/portal/')
    if (isPortalRoute) {
      return Promise.reject(error)
    }

    // ✅ FIX: আগে !code দিয়ে check করা হত — code না থাকলেই redirect।
    // কিন্তু WRONG_TOKEN_TYPE, invalid credentials, OTP fail — এগুলোতেও
    // code থাকে না বা আলাদা code থাকে, তখন legitimate error হারিয়ে যেত।
    // সঠিক logic: শুধু TOKEN_EXPIRED হলে refresh করো,
    // বাকি সব 401 (INVALID_TOKEN, WRONG_TOKEN_TYPE, code নেই) = logout।
    const code = error.response?.data?.code

    // প্ল্যান-লক হওয়া পেজ খালি না দেখিয়ে কারণটা জানাও (একই id, তাই একবারই দেখাবে)
    if (code === 'PLAN_FEATURE_LOCKED' && originalRequest?.method === 'get' && !originalRequest.silentPlanLock) {
      toast.error(error.response.data.message, { id: 'plan-lock' })
    }

    if (
      error.response?.status === 401 &&
      code !== 'TOKEN_EXPIRED' &&
      !originalRequest._retry
    ) {
      // TOKEN_EXPIRED ছাড়া সব 401 — token নেই বা invalid
      // শুধু তখনই /login এ পাঠাবো যখন user আসলে logged-in ছিল
      const hadToken = !!tokenStore.get()

      if (code === 'WRONG_TOKEN_TYPE') {
        toast.error('অ্যাক্সেস অননুমোদিত। আবার লগইন করুন।')
      }

      // portal_jwt_* keys save করো, clear-এর পরে restore করবো
      // ✅ FIX: portal_jwt sessionStorage-এ থাকে (Login.jsx এ setItem করা হয়)
      //         localStorage-এ নয় — তাই sessionStorage থেকে নিতে হবে
      const portalKeys = Object.keys(sessionStorage).filter(k => k.startsWith('portal_jwt_'))
      const portalData = {}
      portalKeys.forEach(k => { portalData[k] = sessionStorage.getItem(k) })

      localStorage.clear()
      tokenStore.clear()    // memory-ও clear
      Object.entries(portalData).forEach(([k, v]) => sessionStorage.setItem(k, v))

      // LandingPage visitor বা Customer কে /login এ পাঠাবো না
      // শুধু আগে logged-in ছিলেন তাদের পাঠাবো
      if (hadToken) {
        window.location.href = '/login'
      }
      return Promise.reject(error)
    }

    if (
      error.response?.status === 401 &&
      code === 'TOKEN_EXPIRED' &&
      !originalRequest._retry
    ) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject })
        })
          .then(token => {
            originalRequest.headers.Authorization = `Bearer ${token}`
            return api(originalRequest)
          })
          .catch(err => Promise.reject(err))
      }

      originalRequest._retry = true
      isRefreshing           = true

      try {
        // ✅ FIX: refreshToken body-তে নেই — browser HttpOnly cookie
        // withCredentials: true থাকায় automatically পাঠাবে
        const response = await axios.post(
          `${import.meta.env.VITE_API_URL || 'http://localhost:5000/api'}/auth/refresh`,
          {},
          { withCredentials: true }
        )

        const { accessToken } = response.data.data
        tokenStore.set(accessToken)   // ✅ memory-তে — localStorage নয়

        api.defaults.headers.common.Authorization = `Bearer ${accessToken}`
        processQueue(null, accessToken)

        originalRequest.headers.Authorization = `Bearer ${accessToken}`
        return api(originalRequest)

      } catch (refreshError) {
        processQueue(refreshError, null)

        // নেট/সার্ভার সমস্যায় লগআউট নয়
        if (!refreshError.response || refreshError.response.status >= 500) {
          return Promise.reject(refreshError)
        }

        // portal_jwt_* keys save করো
        // ✅ FIX: sessionStorage থেকে নিতে হবে — localStorage নয়
        const portalKeys2 = Object.keys(sessionStorage).filter(k => k.startsWith('portal_jwt_'))
        const portalData2 = {}
        portalKeys2.forEach(k => { portalData2[k] = sessionStorage.getItem(k) })

        localStorage.clear()
        tokenStore.clear()    // memory-ও clear
        Object.entries(portalData2).forEach(([k, v]) => sessionStorage.setItem(k, v))

        window.location.href = '/login'
        return Promise.reject(refreshError)

      } finally {
        isRefreshing = false
      }
    }

    if (isNetworkError(error)) {
      // পেছনে চলা লোকেশন আপডেট ব্যর্থ হলে SR-কে বার্তা দেখানো হবে না
      if (error.config?.method !== 'get' && !error.config?.url?.includes('/location/') && !error.config?.url?.includes('/auth/refresh')) {
        toast.error('নেটওয়ার্ক সমস্যা। ডেটা পাঠানো যায়নি।')
        error._toastShown = true
      }
      return Promise.reject(error)
    }

    const message = error.response?.data?.message || 'সার্ভারে সমস্যা হয়েছে।'

    if (error.response?.status === 403) {
      // component-handled 403 codes — interceptor চুপ থাকবে, double toast হবে না
      const SILENT_403 = ['CHECKIN_REQUIRED']
      if (!SILENT_403.includes(code)) {
        toast.error(error.response?.data?.message || 'এই কাজের অনুমতি নেই।')
        error._toastShown = true   // component যেন আবার না দেখায়
      }
    } else if (error.response?.status === 404) {
      // শান্তভাবে handle করো
    } else if (error.response?.status === 400) {
      // component নিজে দেখাবে
    } else if (error.response?.status >= 500) {
      toast.error('সার্ভারে সমস্যা হয়েছে। পরে চেষ্টা করুন।')
      error._toastShown = true   // component যেন আবার না দেখায়
    }

    return Promise.reject(error)
  }
)

export default api
