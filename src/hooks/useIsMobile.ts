// useIsMobile — true on a phone-width viewport (the same 699 px breakpoint global.css uses for the mobile layout).
import { useEffect, useState } from 'react'

export const MOBILE_QUERY = '(max-width: 699px)'

function matches(): boolean {
  try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(MOBILE_QUERY).matches } catch { return false }
}

export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState<boolean>(matches)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(MOBILE_QUERY)
    const on = () => setMobile(mq.matches)
    on()
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [])
  return mobile
}
