'use client'

import { useEffect } from 'react'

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
    const savePosition = () => {
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== entry) return
      window.history.replaceState({
        ...window.history.state,
        travelMomentAnchor: { entry, x: window.scrollX, y: window.scrollY },
      }, '')
    }
    let frame = 0
    if (saved?.entry === entry) {
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          window.scrollTo(saved.x, saved.y)
          window.addEventListener('scroll', savePosition, { passive: true })
        })
      })
    } else {
      target.scrollIntoView()
      savePosition()
      window.addEventListener('scroll', savePosition, { passive: true })
    }
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', savePosition)
    }
  }, [])

  return null
}
