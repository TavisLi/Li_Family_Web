'use client'

import { useEffect } from 'react'

const positions = new Map<string, { x: number; y: number }>()

export function TravelMomentAnchor() {
  useEffect(() => {
    let id: string
    try {
      id = decodeURIComponent(window.location.hash.slice(1))
    } catch {
      return
    }
    if (!id.startsWith('moment-')) return
    const target = document.getElementById(id)
    if (!target) return

    const entry = `${window.location.pathname}${window.location.search}${window.location.hash}`
    const saved = window.history.state?.travelMomentAnchor
    let key: string
    let frame = 0
    if (saved?.entry === entry && typeof saved.key === 'string') {
      key = saved.key
      const position = positions.get(key)
      if (position) {
        frame = window.requestAnimationFrame(() => {
          frame = window.requestAnimationFrame(() => {
            window.scrollTo(position.x, position.y)
            window.addEventListener('scroll', savePosition, { passive: true })
          })
        })
      } else {
        window.addEventListener('scroll', savePosition, { passive: true })
      }
    } else {
      target.scrollIntoView()
      key = crypto.randomUUID()
      try {
        window.history.replaceState({
          ...window.history.state,
          travelMomentAnchor: { entry, key },
        }, '')
      } catch {
        // Leave restoration to the browser if the History API rejects the marker.
        return
      }
      savePosition()
      window.addEventListener('scroll', savePosition, { passive: true })
    }
    function savePosition() {
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` === entry) {
        positions.set(key, { x: window.scrollX, y: window.scrollY })
      }
    }
    window.addEventListener('click', savePosition, true)
    window.addEventListener('pagehide', savePosition)
    return () => {
      savePosition()
      window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', savePosition)
      window.removeEventListener('click', savePosition, true)
      window.removeEventListener('pagehide', savePosition)
    }
  }, [])

  return null
}
