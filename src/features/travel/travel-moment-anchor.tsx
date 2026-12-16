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
    document.getElementById(id)?.scrollIntoView()
  }, [])

  return null
}
