'use client'

import { usePathname } from 'next/navigation'
import { useRef, useState } from 'react'

export function MemoryGeoCandidateReview() {
  const id = /\/admin\/collections\/travel-memory-days\/(\d+)\/?$/.exec(usePathname() ?? '')?.[1]
  const fields = useRef<HTMLFieldSetElement>(null)
  const pending = useRef(false)
  const [revision, setRevision] = useState('')
  const [candidateId, setCandidateId] = useState('')
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  if (process.env.NODE_ENV === 'production' || !id) return null

  async function send(action: string) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      const field = (name: string) => fields.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="' + name + '"]')?.value ?? ''
      const coordinate = (name: string) => field(name).trim() ? Number(field(name)) : null
      const data = action === 'prepare' ? { action, revision, source: field('geo-source'),
        momentKey: field('geo-moment'), reference: field('geo-reference'),
        geo: { name: { 'zh-TW': field('geo-zh'), en: field('geo-en') }, latitude: coordinate('geo-lat'),
          longitude: coordinate('geo-lon'), crs: 'WGS84', originalCRS: 'WGS84', provenance: 'human-provided-wgs84' } }
        : action === 'current' ? { action } : { action, candidateId }
      const res = await fetch('/api/travel-memory-days/' + encodeURIComponent(String(id)) + '/geo-candidate', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      const body = await res.json()
      if (res.ok && typeof body.revision === 'string') setRevision(body.revision)
      if (res.ok && typeof body.candidateId === 'string') setCandidateId(body.candidateId)
      setResult(JSON.stringify(body, null, 2))
    } catch {
      setResult(action === 'adopt' ? '結果未知。請獨立對帳，勿重送。' : '無法取得候選結果。')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <fieldset ref={fields} disabled={busy}>
    <legend>本機 Moment Geo 候選審核</legend>
    <button type="button" onClick={() => void send('current')}>讀取目前版本</button>
    <p>{revision ? '已讀取原始版本' : '先讀取目前版本，再準備候選。'}</p>
    <div><label>Source Markdown <textarea name="geo-source" /></label></div>
    <div><label>Moment key <input name="geo-moment" /></label></div>
    <div><label>繁體名稱 <input name="geo-zh" /></label> <label>英文名稱 <input name="geo-en" /></label></div>
    <div><label>WGS84 緯度 <input name="geo-lat" inputMode="decimal" /></label> <label>WGS84 經度 <input name="geo-lon" inputMode="decimal" /></label></div>
    <div><label>座標來源 <input name="geo-reference" /></label></div>
    <button type="button" disabled={!revision} onClick={() => void send('prepare')}>準備候選</button>
    <div><label>候選指紋 <input value={candidateId} onChange={event => setCandidateId(event.target.value)} /></label></div>
    <div>{([['inspect', '檢視'], ['accept', '接受'], ['reject', '拒絕'], ['adopt', '採納一次']] as const)
      .map(([action, label]) => <button key={action} type="button" disabled={!/^[a-f0-9]{64}$/.test(candidateId)}
        onClick={() => void send(action)}>{label}</button>)}</div>
    <pre aria-live="polite">{result}</pre>
  </fieldset>
}
