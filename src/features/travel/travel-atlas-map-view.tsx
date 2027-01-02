'use client'

import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Map as MapLibreMap, Marker as MapLibreMarker, GeoJSONSourceSpecification, StyleSpecification } from 'maplibre-gl'
import land from './atlas/natural-earth-land.json'
import { clusterGalleryScreenPoints } from './gallery-marker-clusters'

import { Button } from '@/components/ui/button'
import {
  projectTravelAtlasEntries,
  resolveTravelAtlasSelection,
  resolveTravelAtlasState,
  type TravelAtlasEntry,
  type TravelAtlasMarkerGroup,
  type TravelAtlasRendererAvailability,
} from '@/lib/travel-atlas'

const LOCAL_GEOGRAPHY_STYLE: StyleSpecification = {
  version: 8,
  sources: { land: { type: 'geojson', data: land as unknown as NonNullable<GeoJSONSourceSpecification['data']> } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#dbe9e9' } },
    { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': '#f1f0e5', 'fill-outline-color': '#bdcbc5' } },
  ],
}

type MarkerButton = { element: HTMLButtonElement; groupId: string; itemIds: readonly string[] }
type GalleryStyle = 'editorial-journal' | 'cinematic-timeline' | 'family-scrapbook'

// Draw only from the active card. A second <img> could refetch private, no-store media.
function syncGalleryPin(buttons: readonly MarkerButton[], selected: string | null, card: HTMLDivElement | null) {
  for (const { element } of buttons) element.querySelector('canvas')?.remove()
  if (!selected || !card) return
  const button = buttons.find(({ itemIds }) => itemIds.length === 1 && itemIds[0] === selected)
  const image = card.querySelector('img')
  if (!button || !image?.complete || !image.naturalWidth || !image.naturalHeight) return

  const thumbnail = document.createElement('canvas')
  thumbnail.width = thumbnail.height = 64
  thumbnail.setAttribute('aria-hidden', 'true')
  thumbnail.className = 'pointer-events-none absolute size-8 rounded-full'
  const side = Math.min(image.naturalWidth, image.naturalHeight)
  try {
    const context = thumbnail.getContext('2d')
    if (!context) return
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 64, 64)
    button.element.appendChild(thumbnail)
  } catch {
    // Decoding or canvas failure leaves the numbered button usable.
  }
}

function resetMapView(map: MapLibreMap, groups: readonly TravelAtlasMarkerGroup[], maxZoom = 8) {
  const coordinates = groups.map((group) => [group.coordinate.longitude, group.coordinate.latitude] as [number, number])
  if (coordinates.length === 1) {
    map.jumpTo({ center: coordinates[0], zoom: maxZoom === 8 ? 4 : Math.min(8, maxZoom) })
  } else if (coordinates.length > 1) {
    const longitudes = coordinates.map(([longitude]) => longitude)
    const latitudes = coordinates.map(([, latitude]) => latitude)
    map.fitBounds([[Math.min(...longitudes), Math.min(...latitudes)], [Math.max(...longitudes), Math.max(...latitudes)]], { padding: maxZoom === 8 ? 40 : 54, maxZoom, duration: 0 })
  }
}

/** Entries must already be filtered for the current reader by their owning data layer. */
export function TravelAtlasMapView<T>({ entries, renderDetail, renderSummary, renderLink, tone = 'default', layout = 'atlas', galleryStyle = 'editorial-journal', corridorDataUnavailable = false }: { entries: readonly TravelAtlasEntry<T>[]; renderDetail?: (entry: TravelAtlasEntry<T>) => React.ReactNode; renderSummary?: (entry: TravelAtlasEntry<T>) => React.ReactNode; renderLink?: (entry: TravelAtlasEntry<T>) => React.ReactNode; tone?: 'default' | 'editorial'; layout?: 'atlas' | 'gallery' | 'plan' | 'corridor'; galleryStyle?: GalleryStyle; corridorDataUnavailable?: boolean }) {
  const gallery = layout === 'gallery'
  const plan = layout === 'plan'
  const corridor = layout === 'corridor'
  const [chosenGroupId, setChosenGroupId] = useState<string | null>(null)
  const [planWide, setPlanWide] = useState(false)
  const [planInitialized, setPlanInitialized] = useState(false)
  const [planShowMap, setPlanShowMap] = useState(false)
  const planMapEnabled = !plan || planWide || planShowMap
  useEffect(() => {
    if (!plan) return
    const media = window.matchMedia('(min-width: 1024px)')
    const sync = () => setPlanWide(media.matches)
    sync()
    setPlanInitialized(true)
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [plan])
  const maxZoom = gallery ? 10 : plan ? 11 : 8
  const cinematic = gallery && galleryStyle === 'cinematic-timeline'
  const scrapbook = gallery && galleryStyle === 'family-scrapbook'
  const galleryBorder = cinematic ? 'border-white/20' : 'border-[#cfc2ae]'
  const galleryText = cinematic ? 'text-white' : 'text-[#29251f]'
  const galleryMuted = cinematic ? 'text-white/70' : 'text-[#625a50]'
  const projection = useMemo(() => projectTravelAtlasEntries(entries), [entries])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(null)
  const [expandedGalleryIds, setExpandedGalleryIds] = useState<readonly string[]>([])
  const expandedGalleryRef = useRef(expandedGalleryIds)
  expandedGalleryRef.current = expandedGalleryIds
  const [availability, setAvailability] = useState<TravelAtlasRendererAvailability>('loading')
  const mapContainer = useRef<HTMLDivElement>(null)
  const photoCard = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const selectionOrigin = useRef<HTMLElement | null>(null)
  const markerButtons = useRef<MarkerButton[]>([])
  const selected = resolveTravelAtlasSelection(selectedId, projection.listItems.map((item) => item.id))
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const groupPanelId = useId()
  const expandedGroup = projection.groups.find((group) => group.id === expandedGroupId)
  const groupPanelRef = useRef<HTMLDivElement>(null)
  // Corridor group choices sit outside the map; bring keyboard focus to them.
  useEffect(() => {
    if (corridor && expandedGroupId) groupPanelRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [corridor, expandedGroupId])
  const state = resolveTravelAtlasState(projection, availability)
  const markerIds = new Set(projection.markers.map((marker) => marker.id))

  useEffect(() => {
    setSelectedId((current) => resolveTravelAtlasSelection(current, projection.listItems.map((item) => item.id)))
    setExpandedGroupId((current) => projection.groups.some((group) => group.id === current) ? current : null)
    setExpandedGalleryIds([])
  }, [projection])

  useEffect(() => {
    for (const marker of markerButtons.current) {
      const pressed = selected !== null && marker.itemIds.includes(selected)
      marker.element.setAttribute('aria-pressed', String(pressed))
      marker.element.classList.toggle('ring-4', pressed)
      if (marker.itemIds.length > 1) {
        marker.element.setAttribute('aria-expanded', String(gallery ? marker.itemIds.every(id => expandedGalleryIds.includes(id)) : marker.groupId === expandedGroupId))
      }
    }
  }, [selected, expandedGroupId, expandedGalleryIds, gallery])

  useLayoutEffect(() => {
    if (gallery) syncGalleryPin(markerButtons.current, selected, photoCard.current)
  }, [gallery, selected, projection])

  useEffect(() => {
    if (gallery && selected && mapContainer.current?.contains(selectionOrigin.current) &&
      window.matchMedia('(max-width: 1023px)').matches) {
      photoCard.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
  }, [gallery, selected])

  useEffect(() => {
    if (state.status !== 'ready' || selected === null) return
    const chosenGroup = corridor ? projection.groups.find(group => group.id === chosenGroupId && group.markers.some(marker => marker.id === selected)) : undefined
    const marker = chosenGroup?.markers.find(item => item.id === selected) ?? projection.markers.find((item) => item.id === selected)
    const map = mapRef.current
    if (!marker || !map) return
    const center: [number, number] = [marker.coordinate.longitude, marker.coordinate.latitude]
    if (!gallery) {
      map.jumpTo({ center })
      return
    }
    const point = map.project(center)
    const container = map.getContainer()
    // Do not reset the view when moving between nearby photos. Only bring an off-screen point into view.
    if (point.x < 24 || point.y < 24 || point.x > container.clientWidth - 24 || point.y > container.clientHeight - 24) {
      map.panTo(center, { duration: 0 })
    }
  }, [gallery, corridor, chosenGroupId, projection, selected, state.status])

  useEffect(() => {
    if (!planMapEnabled || projection.markers.length === 0 || !mapContainer.current) return

    let active = true
    let failed = false
    let map: MapLibreMap | null = null
    const markers: MapLibreMarker[] = []
    const container = mapContainer.current
    const list = listRef.current
    setAvailability('loading')

    function fail(reason: 'webgl-unsupported' | 'provider-error') {
      if (!active || failed) return
      failed = true
      const restoreFocus = container.contains(document.activeElement)
      for (const marker of markers) marker.remove()
      markerButtons.current = []
      if (mapRef.current === map) mapRef.current = null
      map?.remove()
      map = null
      setAvailability(reason)
      if (restoreFocus) {
        const focusList = () => {
          if (!active) return
          const target = listRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
            listRef.current?.querySelector<HTMLButtonElement>('button')
          target?.focus()
        }
        if (gallery) window.requestAnimationFrame(focusList)
        else focusList()
      }
    }

    async function initialize() {
      try {
        const probe = document.createElement('canvas').getContext('webgl2')
        if (!probe) {
          fail('webgl-unsupported')
          return
        }
        probe.getExtension('WEBGL_lose_context')?.loseContext()

        const { Map, Marker, NavigationControl, setWorkerUrl } = await import('maplibre-gl')
        if (!active) return
        setWorkerUrl(new URL('maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url).toString())
        map = new Map({
          container, style: cinematic ? {
            ...LOCAL_GEOGRAPHY_STYLE,
            layers: [
              { id: 'background', type: 'background', paint: { 'background-color': '#152d31' } },
              { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': '#344741', 'fill-outline-color': '#688078' } },
            ],
          } : LOCAL_GEOGRAPHY_STYLE, center: [0, 0], zoom: 1,
          attributionControl: false, scrollZoom: false, cooperativeGestures: true,
          ...(gallery && { maxZoom, locale: { 'NavigationControl.ZoomIn': '放大地圖', 'NavigationControl.ZoomOut': '縮小地圖' } }),
        })
        if (gallery) map.addControl(new NavigationControl({ showCompass: false }))
        mapRef.current = map
        map.on('error', () => fail('provider-error'))
        map.on('webglcontextlost', () => fail('webgl-unsupported'))
        const renderMarkers = () => {
          if (!active || failed || !map) return
          try {
            const focused = markerButtons.current.find(button => button.element === document.activeElement)
            const previousOrigin = markerButtons.current.find(button => button.element === selectionOrigin.current)
            for (const marker of markers.splice(0)) marker.remove()
            const groups = gallery
              ? clusterGalleryScreenPoints(projection.groups.map(group => {
                const point = map!.project([group.coordinate.longitude, group.coordinate.latitude])
                return { value: group, x: point.x, y: point.y }
              }))
              : projection.groups.map(group => [group])
            const buttons: MarkerButton[] = []
            for (const cluster of groups) {
              const group = cluster[0]
              const itemIds = cluster.flatMap(part => part.markers.map(marker => marker.id))
              const nearby = cluster.length > 1
              const groupId = nearby ? JSON.stringify(cluster.map(part => part.id)) : group.id
              const element = document.createElement('button')
              element.type = 'button'
              element.className = gallery
                ? `group flex h-11 w-11 items-center justify-center rounded-full bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${cinematic ? 'ring-[#ddae73]/80 text-white' : 'ring-[#a34031]/80 text-[#34443d]'}`
                : `flex h-11 w-11 items-center justify-center rounded-full border-2 border-background text-sm font-semibold shadow focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${tone === 'editorial' ? 'bg-[#52675d] text-white ring-[#a34031]/80' : 'bg-primary text-primary-foreground'}`
              if (gallery) {
                // Deliberately do not request images for markers. The selected photo uses the existing authorized card.
                const glyph = document.createElement('span')
                glyph.className = `flex size-8 items-center justify-center rounded-full border-2 text-xs font-bold shadow group-aria-pressed:size-9 ${cinematic ? 'border-[#ddae73] bg-[#182320] text-[#f9e1bd]' : 'border-[#fffdf9] bg-[#52675d] text-white'}`
                glyph.textContent = itemIds.length > 1 ? String(itemIds.length) : String(projection.markers.findIndex(marker => marker.id === itemIds[0]) + 1)
                element.appendChild(glyph)
              } else if (plan) {
                const ordinals = itemIds.map(id => String(projection.listItems.findIndex(item => item.id === id) + 1).padStart(2, '0'))
                element.className = 'flex min-h-11 max-w-[8.5rem] flex-col items-center justify-center whitespace-normal rounded-lg border-2 border-white bg-[#365b4c] px-2 py-1 text-xs font-semibold leading-4 text-white shadow ring-[#9d6b2c]/70 aria-pressed:bg-[#254136] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2'
                const ordinal = document.createElement('span')
                ordinal.className = 'font-mono text-[11px] font-bold tracking-wide text-[#f6dfaa]'
                ordinal.textContent = ordinals.join('・')
                const label = document.createElement('span')
                label.textContent = itemIds.length > 1 ? '同址' : group.markers[0].title
                label.className = 'max-w-full break-words text-center'
                element.append(ordinal, label)
              } else {
                element.textContent = itemIds.length > 1 ? String(itemIds.length) : tone === 'editorial' ? '✦' : '●'
              }
              element.setAttribute('aria-label', nearby ? `附近 ${itemIds.length} 張照片，放大或展開` : itemIds.length > 1 ? `同地點 ${itemIds.length} ${corridor ? '趟旅行' : '個項目'}` : `選取 ${group.markers[0].title}`)
              const pressed = selectedRef.current !== null && itemIds.includes(selectedRef.current)
              element.setAttribute('aria-pressed', String(pressed))
              element.classList.toggle('ring-4', pressed)
              if (itemIds.length > 1) {
                element.setAttribute('aria-expanded', String(gallery && itemIds.every(id => expandedGalleryRef.current.includes(id))))
                element.setAttribute('aria-controls', groupPanelId)
              }
              element.addEventListener('click', () => {
                selectionOrigin.current = element
                if (gallery) {
                  if (nearby && map && map.getZoom() < maxZoom - 0.01) {
                    // Zoom one step; cluster center is a screen-space illustration, not a new photo location.
                    const pts = cluster.map(part => map!.project([part.coordinate.longitude, part.coordinate.latitude]))
                    const center = map.unproject([pts.reduce((sum, p) => sum + p.x, 0) / pts.length, pts.reduce((sum, p) => sum + p.y, 0) / pts.length])
                    map.jumpTo({ center, zoom: Math.min(maxZoom, map.getZoom() + 1) })
                    return
                  }
                  setSelectedId(current => current && itemIds.includes(current) ? current : itemIds[0])
                  setExpandedGalleryIds(itemIds.length > 1 ? itemIds : [])
                } else if (itemIds.length === 1) { setSelectedId(itemIds[0]); if (corridor) setChosenGroupId(group.id); if (plan || corridor) setExpandedGroupId(null) }
                else { if (corridor) { setChosenGroupId(group.id); setSelectedId(current => current && itemIds.includes(current) ? current : null) } setExpandedGroupId((current) => current === group.id ? null : group.id) }
              })
              let coordinate: [number, number] = [group.coordinate.longitude, group.coordinate.latitude]
              if (nearby) {
                const pts = cluster.map(part => map!.project([part.coordinate.longitude, part.coordinate.latitude]))
                const center = map.unproject([pts.reduce((sum, p) => sum + p.x, 0) / pts.length, pts.reduce((sum, p) => sum + p.y, 0) / pts.length])
                coordinate = [center.lng, center.lat]
              }
              markers.push(new Marker({ element }).setLngLat(coordinate).addTo(map))
              buttons.push({ element, groupId, itemIds })
            }
            markerButtons.current = buttons
            if (gallery) syncGalleryPin(buttons, selectedRef.current, photoCard.current)
            if (previousOrigin) selectionOrigin.current = buttons.find(button => button.itemIds.some(id => previousOrigin.itemIds.includes(id)))?.element ?? listRef.current
            if (focused) {
              const replacement = buttons.find(button => button.itemIds.some(id => focused.itemIds.includes(id)))
              ;(replacement?.element ?? listRef.current)?.focus()
            }
          } catch {
            fail('provider-error')
          }
        }
        map.on('load', () => {
          if (!active || failed || !map) return
          try {
            resetMapView(map, projection.groups, maxZoom)
            renderMarkers()
            if (!failed && map) {
              setAvailability('ready')
              if (gallery) {
                map.on('moveend', renderMarkers)
                map.on('resize', renderMarkers)
              }
            }
          } catch {
            fail('provider-error')
          }
        })
      } catch {
        fail('provider-error')
      }
    }

    const observer = (gallery || plan) && !container.clientWidth ? new ResizeObserver(() => {
      if (!container.clientWidth) return
      observer?.disconnect()
      void initialize()
    }) : null
    if (observer) observer.observe(container)
    else void initialize()

    return () => {
      active = false
      observer?.disconnect()
      const focusedMarker = markerButtons.current.find((marker) => marker.element === document.activeElement)
      for (const marker of markers) marker.remove()
      markerButtons.current = []
      if (mapRef.current === map) mapRef.current = null
      map?.remove()
      if (focusedMarker && list?.isConnected) {
        const buttons = [...list.querySelectorAll<HTMLButtonElement>('button')]
        const target = buttons.find((button) => focusedMarker.itemIds.includes(button.dataset.atlasId ?? '')) ?? buttons[0] ?? list
        target.focus()
      }
    }
  }, [projection, groupPanelId, tone, gallery, maxZoom, cinematic, planMapEnabled, plan, corridor])

  const status = state.status === 'loading' ? '地圖載入中' :
    state.status === 'ready' ? '地圖已載入' :
    state.status === 'empty' ? (corridor && corridorDataUnavailable ? '地圖資料暫時無法完整顯示，仍可瀏覽旅行清單' : '目前沒有可顯示的地圖地點') :
    state.reason === 'webgl-unsupported' ? '此裝置不支援地圖，請使用地點清單' :
    state.reason === 'disabled' ? '地圖尚未啟用，請使用地點清單' : '地圖載入失敗，請使用地點清單'

  const chosenEntry = projection.listItems.find((entry) => entry.id === selected)
  function clearSelection() {
    setSelectedId(null)
    if (corridor) setChosenGroupId(null)
    setExpandedGroupId(null)
    setExpandedGalleryIds([])
    const origin = selectionOrigin.current?.isConnected ? selectionOrigin.current : listRef.current
    origin?.focus()
  }

  const mapPanel = (
      <div className={`min-w-0 space-y-3 ${scrapbook ? "border border-[#caae88] bg-[#fffaf0] p-3 shadow-[4px_5px_0_rgba(98,75,43,0.14)]" : ""}`}>
      {plan && <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="font-serif text-xl font-semibold text-slate-900">今日地點示意</h2><p className="text-xs text-slate-600">本機陸地輪廓 · 非街道導航圖</p></div>}
      {gallery && <a href={"#" + groupPanelId + '-list'} className="sr-only focus:not-sr-only focus:inline-flex focus:min-h-11">跳至照片清單</a>}
      {gallery && <div className="flex items-baseline justify-between gap-2 border-b border-[#cfc2ae] pb-2 [.gallery-cinematic_&]:border-white/20">
        <h2 className="font-serif text-xl text-[#29251f] [.gallery-cinematic_&]:text-white">照片地圖</h2>
        <p className="text-xs text-[#625a50] [.gallery-cinematic_&]:text-white/70">本頁 · {projection.markers.length} 張有位置的照片</p>
      </div>}
      <div className="relative" hidden={(gallery || plan || corridor) && state.status !== 'ready' && state.status !== 'loading'}>
      <div ref={mapContainer} role="region" aria-label="互動地圖" className={gallery
        ? `relative h-[min(54svh,25rem)] min-h-60 overflow-hidden border lg:h-[min(54svh,32rem)] ${galleryBorder} ${cinematic ? 'bg-[#152d31]' : 'bg-[#dbe9e9]'}`
        : 'relative h-64 overflow-hidden rounded-xl border bg-muted sm:h-80 lg:h-[32rem]'} />
      {!gallery && !corridor && chosenEntry && <div role="group" aria-label="地點詳情" className="absolute bottom-3 left-3 right-3 z-10 flex items-center justify-between gap-3 rounded-lg border bg-white p-3 shadow-lg sm:right-auto sm:max-w-sm"><p className="font-medium">{chosenEntry.title}</p><Button type="button" variant="outline" aria-label="關閉地點詳情" className="min-h-11" onClick={() => { setSelectedId(null); selectionOrigin.current?.focus() }}>關閉</Button></div>}
      </div>
      {corridor && chosenEntry && state.status === 'ready' && <div role="group" aria-label="地點詳情" className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border bg-white p-3"><p className="min-w-0 break-words font-medium">{chosenEntry.title}</p>{renderLink?.(chosenEntry)}<Button type="button" variant="outline" aria-label="關閉地點詳情" className="min-h-11" onClick={clearSelection}>關閉</Button></div>}
      <p role="status" aria-live="polite" className={gallery && state.status === 'ready' ? 'sr-only' : 'text-sm text-muted-foreground [.gallery-cinematic_&]:text-white/70'}>
        {gallery && state.status === 'empty' ? '這一頁沒有附位置的照片，仍可依照片清單閱讀。' : status}
      </p>
      {((!gallery && !corridor) || state.status === 'ready') && <p className="text-xs text-[#625a50] [.gallery-cinematic_&]:text-white/70">
        Natural Earth 1:110m 陸地輪廓{gallery ? ' · 點選標記看照片' : plan || corridor ? ' · 公共領域；僅顯示已確認地點，不代表實際行經路線。' : ' · 公共領域；地點為合成示意。'}
      </p>}
      {gallery && state.status === 'ready' && (
        <button type="button" className={`min-h-11 border px-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 ${galleryBorder} ${galleryText}`} onClick={() => { if (mapRef.current) resetMapView(mapRef.current, projection.groups, maxZoom) }}>回到本頁範圍</button>
      )}
      {!gallery && state.status === 'ready' && (
        <div role="group" aria-label="地圖控制" className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="h-auto min-h-11" aria-label="放大地圖" onClick={() => mapRef.current?.zoomIn({ duration: 0 })}>放大地圖</Button>
          <Button type="button" variant="outline" className="h-auto min-h-11" aria-label="縮小地圖" onClick={() => mapRef.current?.zoomOut({ duration: 0 })}>縮小地圖</Button>
          <Button type="button" variant="outline" className="h-auto min-h-11" aria-label="重設地圖" onClick={() => { if (corridor) { setSelectedId(null); setChosenGroupId(null); setExpandedGroupId(null) } if (mapRef.current) resetMapView(mapRef.current, projection.groups, maxZoom) }}>重設地圖</Button>
        </div>
      )}
      </div>
  )
  const detailPanel = (
      <div
        className={gallery ? `min-w-0 space-y-3 border p-4 ${galleryBorder} ${cinematic ? 'bg-[#151c1a]' : scrapbook ? 'bg-[#fffaf0] shadow-[4px_5px_0_rgba(98,75,43,0.14)]' : 'bg-[#fffdf9]'}` : `space-y-4 rounded-xl border p-4 sm:p-6 ${tone === 'editorial' ? 'border-[#ded8ca] bg-[#fffdf9]' : 'bg-card'}`}
      >
      {gallery && <div className={`border-b pb-3 ${galleryBorder}`}><h2 className={`text-xl ${cinematic ? 'font-semibold tracking-tight' : 'font-serif'}`}>{cinematic ? '時間線・影像片刻' : scrapbook ? '旅途手記' : '沿著旅程閱讀'}</h2><p className={`mt-1 text-xs ${galleryMuted}`}>本頁 {projection.listItems.length} 張照片 · {projection.markers.length} 張有位置</p></div>}
      {!gallery && <h2 className={`text-xl font-semibold ${tone === 'editorial' ? 'font-serif text-[#34443d]' : ''}`}>{corridor ? '旅行清單' : plan ? '今日行程' : tone === 'editorial' ? '故事與片刻' : '地點與故事'}</h2>}
      <div ref={groupPanelRef} id={groupPanelId} role="group" aria-label="同地點的項目" className={gallery ? 'flex max-h-28 flex-wrap gap-2 overflow-y-auto pt-1' : 'space-y-2'} hidden={gallery ? !expandedGalleryIds.length : !expandedGroup}>
        {gallery && expandedGalleryIds.length > 0 && <>
          <p className={`w-full text-xs ${galleryMuted}`}>群組內 {expandedGalleryIds.length} 張照片</p>
          {expandedGalleryIds.map((id, index) => <Button key={id} type="button" variant="outline" className={`size-11 aria-pressed:font-semibold ${cinematic ? 'border-white/30 bg-transparent text-white aria-pressed:border-[#ddae73] aria-pressed:bg-[#ddae73] aria-pressed:text-[#0d1211]' : scrapbook ? 'border-[#cfc2ae] aria-pressed:border-[#9e3e2e] aria-pressed:bg-[#9e3e2e] aria-pressed:text-white' : 'border-[#cfc2ae] aria-pressed:border-[#52675d] aria-pressed:bg-[#52675d] aria-pressed:text-white'}`} aria-label={`第 ${index + 1} 張：${projection.listItems.find(item => item.id === id)?.title ?? ''}`} aria-pressed={selected === id} onClick={() => setSelectedId(id)}>{index + 1}</Button>)}
        </>}
        {!gallery && expandedGroup && (
          <>
            {!gallery && <p>{corridor ? '同地點的旅行' : '同地點的項目'}</p>}
            {expandedGroup.markers.map((marker, index) => (
              <Button
                key={marker.id}
                type="button"
                variant="outline"
                aria-label={gallery ? `第 ${index + 1} 張：${marker.title}` : undefined}
                className={gallery ? 'size-11 border-[#cfc2ae] aria-pressed:bg-[#52675d] aria-pressed:text-white' : 'h-auto min-h-11 whitespace-normal text-left'}
                aria-pressed={selected === marker.id}
                onClick={() => { setSelectedId(marker.id); if (corridor) setChosenGroupId(expandedGroup.id); if (plan) setExpandedGroupId(null) }}
              >{gallery ? index + 1 : marker.title}</Button>
            ))}
          </>
        )}
      </div>
      {gallery && chosenEntry && (
        <div ref={photoCard} onLoadCapture={() => syncGalleryPin(markerButtons.current, selected, photoCard.current)} role="group" aria-label="標記照片" aria-live="polite" className={`relative border-y py-3 ${galleryBorder}`}>
          <div className="flex items-center justify-between gap-2 pb-2">
            <p className={`text-xs font-semibold ${galleryMuted}`}>照片 {projection.listItems.findIndex(item => item.id === selected) + 1} / {projection.listItems.length}</p>
            <Button type="button" variant="ghost" className="size-11 [.gallery-cinematic_&]:text-white [.gallery-cinematic_&]:hover:bg-white/10" aria-label="關閉標記照片" onClick={clearSelection}>×</Button>
          </div>
          {renderDetail?.(chosenEntry)}
          <div className="mt-3 flex items-center justify-between gap-2">
            {([-1, 1] as const).map(direction => {
              const next = projection.listItems[projection.listItems.findIndex(item => item.id === selected) + direction]
              return <button key={direction} type="button" disabled={!next} className={`min-h-11 border px-3 text-sm disabled:opacity-40 ${galleryBorder}`} onClick={() => { if (next) { setSelectedId(next.id); setExpandedGalleryIds([]) } }}>{direction === -1 ? '上一張' : '下一張'}</button>
            })}
          </div>
        </div>
      )}
      <ul ref={listRef} id={gallery ? groupPanelId + '-list' : undefined} aria-label={corridor ? '旅行清單' : '地點清單'} tabIndex={-1} className={gallery ? 'max-h-64 space-y-2 overflow-y-auto' : plan ? 'space-y-1 border-l-2 border-[#cdd6cc] pl-3' : 'space-y-2'}>
        {projection.listItems.map((entry) => (
          <li key={entry.id}>
            <Button type="button" variant="outline" className={`h-auto min-h-14 w-full justify-start whitespace-normal text-left motion-reduce:transition-none hover:bg-slate-100 hover:text-slate-900 ${cinematic ? (selected === entry.id ? 'border-[#ddae73] bg-[#23302a] text-white' : 'border-white/20 bg-transparent text-white') : tone === 'editorial' ? (selected === entry.id ? 'border-[#a68a54] bg-[#f2f1e9] text-[#34443d] hover:bg-[#f2f1e9]' : 'border-[#e4ded2] bg-[#fffdf9] text-[#34443d] hover:bg-[#f5f2eb]') : (selected === entry.id ? plan ? 'border-amber-700 bg-amber-50 text-slate-900' : 'border-blue-700 bg-blue-50 text-slate-900' : '')}`} data-atlas-id={entry.id} aria-pressed={selected === entry.id} onClick={(event) => { selectionOrigin.current = event.currentTarget; setSelectedId(entry.id); if (gallery) setExpandedGalleryIds([]); if (plan || corridor) setExpandedGroupId(null); if (corridor) setChosenGroupId(null) }}>
              <span className="block w-full"><span className="block">{plan && <span className="mr-2 font-mono text-amber-700">{String(projection.listItems.findIndex(item => item.id === entry.id)+1).padStart(2,'0')}</span>}{entry.title}{!markerIds.has(entry.id) && !(corridor && corridorDataUnavailable) ? '（位置未提供或無法顯示）' : ''}{selected === entry.id ? '（已選取）' : ''}</span>{renderSummary?.(entry)}{plan && (() => {
                const group = projection.groups.find(group => group.markers.some(marker => marker.id === entry.id))
                const siblings = group?.markers.filter(marker => marker.id !== entry.id).map(marker => String(projection.listItems.findIndex(item => item.id === marker.id) + 1).padStart(2, '0')) ?? []
                return siblings.length > 0 ? <span className="mt-1 block text-xs font-medium text-[#365b4c]">與 {siblings.join('、')} 同址</span> : null
              })()}</span>
            </Button>
            {corridor && renderLink && <div className="px-2">{renderLink(entry)}</div>}
            {!gallery && selected === entry.id && renderDetail && <div className={plan ? 'space-y-2 rounded-b-md border-x border-b border-amber-200 bg-amber-50/60 px-3 py-3 text-sm leading-7' : 'space-y-3 px-3 py-4 text-sm leading-7'}>{renderDetail(entry)}</div>}
          </li>
        ))}
      </ul>
      {!gallery && (selected !== null || (corridor && expandedGroupId)) && <Button type="button" variant="outline" className="h-auto min-h-11" onClick={corridor ? clearSelection : () => setSelectedId(null)}>清除選取</Button>}
      </div>
  )
  if (plan) return (
    <section aria-label="每日行程地圖與清單" className="grid min-w-0 gap-4 motion-reduce:[&_button]:transition-none lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <div role="group" aria-label="行程顯示方式" className="flex gap-2 lg:hidden">
        <Button type="button" variant="outline" disabled={!planInitialized} aria-pressed={!planShowMap} onClick={() => setPlanShowMap(false)} className="min-h-11 flex-1 bg-white text-slate-800 aria-pressed:border-[#365b4c] aria-pressed:bg-[#365b4c] aria-pressed:text-white aria-pressed:underline aria-pressed:decoration-2 aria-pressed:underline-offset-4 hover:text-slate-900 aria-pressed:hover:bg-[#254136] aria-pressed:hover:text-white">清單</Button>
        <Button type="button" variant="outline" disabled={!planInitialized} aria-pressed={planShowMap} onClick={() => setPlanShowMap(true)} className="min-h-11 flex-1 bg-white text-slate-800 aria-pressed:border-[#365b4c] aria-pressed:bg-[#365b4c] aria-pressed:text-white aria-pressed:underline aria-pressed:decoration-2 aria-pressed:underline-offset-4 hover:text-slate-900 aria-pressed:hover:bg-[#254136] aria-pressed:hover:text-white">地圖</Button>
      </div>
      <div className="min-w-0 order-3 lg:order-none lg:col-start-1 lg:row-start-1">{detailPanel}</div>
      {planMapEnabled && <div className="min-w-0 order-2 lg:order-none lg:col-start-2 lg:row-start-1">{mapPanel}</div>}
    </section>
  )
  return (
    <section aria-label="旅行地圖與地點清單" onKeyDown={gallery || corridor ? event => { if (event.key === "Escape" && (selected !== null || (corridor && expandedGroupId))) { event.preventDefault(); event.stopPropagation(); clearSelection() } } : undefined} className={gallery ? `grid gap-4 ${cinematic ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)]' : 'lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]'} ${galleryText}` : 'grid gap-5 motion-reduce:[&_button]:transition-none lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]'}>
      {cinematic ? <>{detailPanel}{mapPanel}</> : <>{mapPanel}{detailPanel}</>}
    </section>
  )
}
