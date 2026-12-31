'use client'

import { LockKeyhole, LogOut, ShieldCheck } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import type { FamilySession } from '@/lib/data/auth'

type FamilyModeIndicatorProps = {
  session: FamilySession
}

export function FamilyModeIndicator({ session }: FamilyModeIndicatorProps) {
  const pathname = usePathname()
  const [pending, setPending] = useState(false)
  const [logoutError, setLogoutError] = useState(false)

  async function logout() {
    setPending(true)
    setLogoutError(false)
    try {
      const response = await fetch('/api/users/logout', {
        method: 'POST',
        credentials: 'include',
      })
      if (!response.ok) throw new Error('Logout not confirmed')
    } catch {
      setLogoutError(true)
      setPending(false)
      return
    }

    // SPA navigation leaves the authorized document's inline Flight payload
    // accessible after logout. Replace the whole document instead.
    window.location.replace('/')
  }

  if (!session.isFamilyMode) {
    const next = pathname && pathname !== '/' ? `?next=${encodeURIComponent(pathname)}` : ''

    return (
      <Button asChild className="rounded-md" size="sm" variant="outline">
        <Link href={`/family/login${next}`} prefetch={false}>
          <LockKeyhole className="size-4" aria-hidden="true" />
          家人模式
        </Link>
      </Button>
    )
  }

  return (
    <div className="flex items-center gap-2">
      <span className="hidden items-center gap-1 text-sm font-medium text-emerald-700 md:inline-flex">
        <ShieldCheck className="size-4" aria-hidden="true" />
        {session.displayName}
      </span>
      <Button
        className="rounded-md"
        disabled={pending}
        onClick={logout}
        size="sm"
        type="button"
        variant="outline"
      >
        <LogOut className="size-4" aria-hidden="true" />
        登出
      </Button>
      {logoutError && <p role="alert" className="max-w-40 text-xs font-medium text-red-700">無法確認登出成功，請再試一次。</p>}
    </div>
  )
}
