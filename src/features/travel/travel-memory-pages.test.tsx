import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseTravelMarkdown } from '@/scripts/seed-content'
import { toTravelMemoryGallery, toTravelMemoryOverview } from '@/lib/travel-memory'

import * as Showcase from './travel-cinematic-showcase'
import type { Media, TravelMemoryDay } from '@/payload/payload-types'
import type {
  TravelMemoryDayView,
  TravelMemoryGallery,
  TravelMemoryOverview,
  TravelMemoryPresentationStyle,
} from '@/lib/travel-memory'
import {
  TravelMemoryDayPage,
  TravelMemoryGalleryPage,
  TravelMemoryOverviewPage,
} from './travel-memory-pages'

const styles: TravelMemoryPresentationStyle[] = [
  'editorial-journal',
  'cinematic-timeline',
  'family-scrapbook',
]

for (const [slug, style] of [
  ['201307-hainan', styles[2]],
  ['202308-east-australia', styles[1]],
  ['202602-thailand-phuket', styles[0]],
] as const) {
  const html = renderToStaticMarkup(
    <TravelMemoryOverviewPage memory={{ ...overview(style), slug }} />,
  )
  assert.match(html, new RegExp(`data-travel-memory-style="${style}"`))
  assert.match(html, new RegExp(`href="/travel/${slug}/day/day-08"`))
  assert.match(html, /完整相簿/)
  assert.match(html, /8 chapters/)
  assert.doesNotMatch(html, /Eight chapters/)
  assert.match(html, /同行成員/)
  assert.match(html, /CI001/)
  assert.match(html, /海邊家庭旅館/)
  assert.match(html, /最難忘的一天/)
  assert.match(html, /全旅程影片/)
  assert.match(html, /補充資訊與提醒/)
  assert.match(html, /2026年2月10日/)
  assert.match(html, /第 2 航廈/)
  assert.match(html, /全家同遊/)
  assert.match(html, /機場接送已安排/)
  assert.match(html, /三亞灣/)
  assert.match(html, /海景家庭房/)
  assert.match(html, /早餐與接機/)
  if (style === 'family-scrapbook') {
    assert.match(html, /Boarding pass · 航班 1/)
    assert.match(html, /Hotel receipt · 住宿 1/)
  } else {
    assert.match(html, /<table[^>]*>[\s\S]*完整資料/)
  }
}

for (const [style, layout, landmark, structure] of [
  ['editorial-journal', 'editorial-overview', '旅行章節', /md:grid-cols-\[0\.7fr_1\.3fr\][\s\S]*<ol/],
  ['cinematic-timeline', 'cinematic-overview', '場次導覽', /場次導覽[\s\S]*overflow-x-auto/],
  ['family-scrapbook', 'scrapbook-overview', '打開哪一天', /rotate-\[-1\.5deg\][\s\S]*sm:grid-cols-2 lg:grid-cols-4/],
] as const) {
  const html = renderToStaticMarkup(<TravelMemoryOverviewPage memory={overview(style)} />)
  assert.match(html, new RegExp(`data-travel-memory-layout="${layout}"`))
  assert.match(html, new RegExp(landmark))
  assert.match(html, structure)
  assert.ok(html.indexOf('旅程資料與旅行故事') > html.indexOf(landmark), `${style}: archive follows day navigation`)
}

const cinematicHtml = renderToStaticMarkup(<TravelMemoryOverviewPage memory={overview('cinematic-timeline')} />)
assert.match(cinematicHtml, /data-cinematic-film-canvas="true"/)
assert.doesNotMatch(cinematicHtml, /mt-2 list-disc space-y-1 pl-5/, 'one reminder item has no redundant outer bullet')
const cinematicNavigation = cinematicHtml.match(/<nav aria-label="場次導覽"[\s\S]*?<\/nav>/)?.[0]
assert.ok(cinematicNavigation?.includes('data-memory-day-cards="true"'))
assert.ok(cinematicHtml.indexOf('data-memory-day-cards="true"') < cinematicHtml.indexOf('data-memory-overview-archive='))
for (const style of styles.slice(0, 2)) {
  const html = renderToStaticMarkup(<TravelMemoryOverviewPage memory={overview(style)} />)
  const ledger = html.match(/<section[^>]*aria-label="旅程資料簿"[\s\S]*?<\/section>/)![0]
  const tables = ledger.match(/<table[\s\S]*?<\/table>/g)!
  assert.equal(tables.length, 2)
  assert.match(tables[0], /CI001/)
  assert.doesNotMatch(tables[0], /海邊家庭旅館/)
  assert.match(tables[1], /海邊家庭旅館/)
  assert.doesNotMatch(tables[1], /CI001/)
}
for (const style of styles) {
  const html = renderToStaticMarkup(<TravelMemoryOverviewPage memory={{ ...overview(style), externalVideos: [{ url: 'https://youtu.be/abcdefghijk', title: '影片縮圖測試' }] }} />)
  assert.match(html, /https:\/\/i.ytimg.com\/vi\/abcdefghijk\/hqdefault.jpg/)
  assert.match(html, /影片縮圖測試/)
  assert.doesNotMatch(html, /autoplay=1/)
}

for (const style of styles) {
  const memory: TravelMemoryOverview = {
    title: 'Markdown overview',
    slug: 'markdown-overview',
    startDate: '2026-02-10',
    endDate: '2026-02-17',
    presentationStyle: style,
    days: [],
    storySections: [{
      level: 2,
      title: '格式化補充資訊',
      anchor: 'formatted-additional-information',
      role: null,
      body: [
        '這是 **重要內容**。',
        '',
        '- 第一項',
        '- 第二項',
        '',
        '| 日期 | 地點 |',
        '| --- | --- |',
        '| 7/27 | 三亞 |',
        '',
        '> 請保留這項提醒。',
        '',
        '`原始值` 與 <script>alert(1)</script>',
        '',
        '__SECTION_BOUNDARY__',
      ].join('\n'),
    }, {
      level: 1, title: '結構占位標題', anchor: 'boundary', body: '__SECTION_BOUNDARY__',
    }, {
      level: 2, title: '空正文標題', anchor: 'empty', body: '  ',
    }],
    reminders: [{ category: '提醒', items: [{ text: '# 行前準備\n\n**備份票券**' }] }],
  }
  const projected = toTravelMemoryOverview(memory, [])
  assert.equal(projected.storySections, memory.storySections, 'view model must preserve published Markdown')
  const html = renderToStaticMarkup(<TravelMemoryOverviewPage memory={projected} />)
  assert.match(html, /<strong[^>]*>重要內容<\/strong>/)
  assert.match(html, /<ul[^>]*>[\s\S]*<li[^>]*>[\s\S]*第一項[\s\S]*<\/li>[\s\S]*<li[^>]*>[\s\S]*第二項[\s\S]*<\/li>[\s\S]*<\/ul>/)
  assert.match(html, /<table[^>]*>[\s\S]*<th[^>]*>日期<\/th>[\s\S]*<td[^>]*>三亞<\/td>[\s\S]*<\/table>/)
  assert.match(html, /<blockquote[^>]*>請保留這項提醒。<\/blockquote>/)
  assert.match(html, /<code[^>]*>原始值<\/code>/)
  assert.match(html, /<strong[^>]*>備份票券<\/strong>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /\*\*|\| --- \| --- \||__SECTION_BOUNDARY__|結構占位標題|空正文標題|# 行前準備|<script>/)
  assert.equal((html.match(/<article /g) ?? []).length, 1)
}

for (const [file, style] of [
  ['201307海南島8日.md', 'family-scrapbook'],
  ['202308東澳全覽9日.md', 'cinematic-timeline'],
  ['202602泰國普吉島8日.md', 'editorial-journal'],
] as const) {
  const source = await parseTravelMarkdown(`content-source/travels/${file}`)
  assert.ok(source.startDate && source.endDate)
  const memory = toTravelMemoryOverview({
    title: source.title,
    slug: source.slug,
    startDate: source.startDate,
    endDate: source.endDate,
    presentationStyle: style,
    storySections: source.sourceSections,
    reminders: source.reminders,
  }, [])
  const html = renderToStaticMarkup(<TravelMemoryOverviewPage memory={memory} />)
  assert.ok(html.includes('<table '), `${source.slug}: real-source tables render`)
  assert.ok(html.includes('<strong '), `${source.slug}: real-source emphasis renders`)
  assert.ok(!/__SECTION_BOUNDARY__|\*\*|\|\s*---\s*\|/.test(html), `${source.slug}: no raw Markdown or boundary marker`)
}

const photo: Media = {
  id: 31,
  type: 'photo',
  altText: '海上觀音的無障礙替代文字',
  url: '/media/guanyin.jpeg',
  width: 1200,
  height: 800,
  updatedAt: '2026-08-02T00:00:00.000Z',
  createdAt: '2026-08-02T00:00:00.000Z',
}

const day: TravelMemoryDay = {
  id: 3,
  memory: 1,
  dayIdentity: '1:day-03',
  dayKey: 'day-03',
  day: 3,
  title: '三亞市區觀光',
  moments: [
    {
      momentKey: 'nanshan-sea-guanyin',
      time: '11:00',
      location: '南山文化旅遊區',
      title: '海上觀音',
      transport: '遊園車',
      placements: [
        {
          placementKey: 'guanyin-photo',
          type: 'photo',
          media: photo,
          caption: '南山文化旅遊區的海上觀音。',
        },
        {
          placementKey: 'guanyin-video',
          type: 'youtube',
          youtubeUrl: 'https://youtu.be/lYP3m2N8yvs',
          caption: '當日旅行影片',
        },
        {
          placementKey: 'unsupported-video',
          type: 'youtube',
          youtubeUrl: 'https://youtube.com/live/example123',
          caption: '直播紀錄',
        },
      ],
    },
  ],
  meals: { breakfast: '飯店早餐', lunch: '海南料理', dinner: '海鮮' },
  lodging: '三亞家庭旅館',
  updatedAt: '2026-08-02T00:00:00.000Z',
  createdAt: '2026-08-02T00:00:00.000Z',
}

const dayView: TravelMemoryDayView = {
  memory: overview('family-scrapbook'),
  day,
  previousDay: { dayKey: 'day-02', title: '亞龍灣' },
  nextDay: { dayKey: 'day-04', title: '鳥巢度假村' },
}
const explicitDailyHero: Media = {
  ...photo,
  id: 32,
  altText: '指定每日封面的替代文字',
  url: '/media/daily-hero.jpeg',
}
const dayWithExplicitHero: TravelMemoryDay = { ...day, dailyHeroImage: explicitDailyHero }
for (const [slug, style] of [
  ['201307-hainan', 'family-scrapbook'],
  ['202308-east-australia', 'cinematic-timeline'],
  ['202602-thailand-phuket', 'editorial-journal'],
] as const) {
  const configuredMemory = { ...overview(style), slug }
  const configuredDayHtml = renderToStaticMarkup(
    <TravelMemoryDayPage view={{ ...dayView, memory: configuredMemory }} />,
  )
  assert.match(configuredDayHtml, new RegExp(`data-travel-memory-style="${style}"`))
  assert.match(configuredDayHtml, /南山文化旅遊區的海上觀音。/)
}

for (const style of styles) {
  const html = renderToStaticMarkup(
    <TravelMemoryDayPage view={{ ...dayView, day: dayWithExplicitHero, memory: overview(style) }} />,
  )
  assert.match(html, /src="\/media\/daily-hero\.jpeg"/, `${style}: selected daily hero is the Daily cover`)
}

for (const style of styles) {
  const memory = overview(style)
  const html = renderToStaticMarkup(
    <TravelMemoryOverviewPage memory={{
      ...memory,
      days: memory.days.map((item, index) => index === 0 ? { ...item, heroMedia: explicitDailyHero } : item),
    }} />,
  )
  assert.match(html, /src="\/media\/daily-hero\.jpeg"/, `${style}: selected daily hero is the Overview day image`)
}

for (const [style, layout, landmark, structure] of [
  ['editorial-journal', 'editorial-day', '今日札記', /md:grid-cols-\[0\.34fr_1fr\][\s\S]*<aside[\s\S]*今日札記/],
  ['cinematic-timeline', 'cinematic-day', '當日時間軸', /aria-label="當日時間軸"[\s\S]*href="#moment-nanshan-sea-guanyin"/],
  ['family-scrapbook', 'scrapbook-day', '家庭相簿', /家庭相簿[\s\S]*照片背記/],
] as const) {
  const html = renderToStaticMarkup(
    <TravelMemoryDayPage view={{ ...dayView, memory: overview(style) }} />,
  )
  assert.match(html, new RegExp(`data-travel-memory-layout="${layout}"`))
  assert.match(html, new RegExp(landmark))
  assert.match(html, structure)
}
// Showcase is an opt-in cinematic enhancement of the existing authorized day page.
const cinematicShowcaseHtml = renderToStaticMarkup(<TravelMemoryDayPage view={{ ...dayView, memory: overview('cinematic-timeline') }} />)
assert.match(cinematicShowcaseHtml, /data-cinematic-showcase="true"/)
assert.match(cinematicShowcaseHtml, /data-showcase-presentation="cinema"/)
assert.match(cinematicShowcaseHtml, /data-showcase-screen="true"/)
const syntheticCover: Media = { ...photo, altText: 'synthetic only', familyAssetKey: 'd'.repeat(64), sourcePath: 'SYNTHETIC-SHOWCASE-PRIVATE-SOURCE', url: '/api/family-media/26/original', sizes: { large: { url: '/api/family-media/26/large' }, medium: { url: '/api/family-media/26/medium' } } }
const projectedCover = (Showcase as typeof Showcase & { projectShowcaseMedia: (media: Media) => unknown }).projectShowcaseMedia
assert.equal(typeof projectedCover, 'function', 'server allowlist projection is mandatory')
assert.deepEqual(projectedCover(syntheticCover), { altText: 'synthetic only', url: '/api/family-media/26/large' })
const immersiveCoverHtml = renderToStaticMarkup(<TravelMemoryDayPage view={{ ...dayView, memory: { ...overview('cinematic-timeline'), coverImage: syntheticCover } }} />)
assert.match(immersiveCoverHtml, /data-showcase-hero-title="true"/)
assert.match(immersiveCoverHtml, /src="\/api\/family-media\/26\/large"/)

assert.match(cinematicShowcaseHtml, /md:aspect-\[21\/9\]/)
assert.match(cinematicShowcaseHtml, /地區總覽/)
assert.match(cinematicShowcaseHtml, /data-showcase-transport="true"/)
assert.match(cinematicShowcaseHtml, /aria-live="polite"/)
assert.match(cinematicShowcaseHtml, /class="sr-only">第 1 \/ \d+ 幕 · 地區總覽/)
assert.match(cinematicShowcaseHtml, /電影章節/)
assert.match(cinematicShowcaseHtml, /本展示尚未連結有序地理投影/)
assert.match(cinematicShowcaseHtml, /id="cinematic-day-story"/)
assert.doesNotMatch(cinematicShowcaseHtml, /geoAccessRevision|confirmedBy|approvalSnapshot/)
assert.match(cinematicHtml, /開始電影式旅程/)
for (const style of ['editorial-journal', 'family-scrapbook'] as const) {
  assert.doesNotMatch(renderToStaticMarkup(<TravelMemoryDayPage view={{ ...dayView, memory: overview(style) }} />), /data-cinematic-showcase/)
}
const emptyShowcaseHtml = renderToStaticMarkup(<TravelMemoryDayPage view={{ ...dayView, memory: { ...overview('cinematic-timeline'), coverImage: null }, day: { ...day, moments: [] } }} />)
assert.match(emptyShowcaseHtml, /影像尚未提供/)
assert.doesNotMatch(emptyShowcaseHtml, /data-showcase-hero-title="true"/)
assert.match(emptyShowcaseHtml, /閱讀完整每日故事|電影章節/)

const dayHtml = renderToStaticMarkup(<TravelMemoryDayPage view={dayView} />)
assert.match(dayHtml, /南山文化旅遊區的海上觀音。/)
assert.match(dayHtml, /alt="海上觀音的無障礙替代文字"/)
assert.match(dayHtml, /youtube-nocookie\.com\/embed\/lYP3m2N8yvs/)
assert.match(dayHtml, /loading="lazy"/)
assert.doesNotMatch(dayHtml, /autoplay=1/)
assert.match(dayHtml, /href="https:\/\/youtube\.com\/live\/example123"/)
assert.match(dayHtml, /href="\/travel\/201307-hainan\/day\/day-04"/)

const emptyDayHtml = renderToStaticMarkup(
  <TravelMemoryDayPage view={{ ...dayView, day: { ...day, moments: [] } }} />,
)
assert.match(emptyDayHtml, /這一天尚未配置照片或影片/)

const photoOnlyDay: TravelMemoryDay = {
  ...day,
  moments: day.moments?.map((moment) => ({
    ...moment,
    placements: moment.placements?.filter((placement) => placement.type === 'photo'),
  })),
}
for (const style of styles) {
  const html = renderToStaticMarkup(
    <TravelMemoryDayPage view={{ ...dayView, day: photoOnlyDay, memory: overview(style) }} />,
  )
  assert.doesNotMatch(html, /這一天沒有已配置的旅行影片/)
  assert.doesNotMatch(html, /youtube-nocookie\.com/)
  assert.match(html, /交通 · 遊園車|Transport · 遊園車/)
  assert.match(html, /飯店早餐/)
  assert.match(html, /三亞家庭旅館/)
}

const missingUrlDay: TravelMemoryDay = {
  ...day,
  moments: day.moments?.map((moment) => ({
    ...moment,
    placements: [
      ...(moment.placements?.filter((placement) => placement.type === 'photo') ?? []),
      { placementKey: 'missing-video-url', type: 'youtube' as const },
    ],
  })),
}
for (const style of styles) {
  const html = renderToStaticMarkup(
    <TravelMemoryDayPage view={{ ...dayView, day: missingUrlDay, memory: overview(style) }} />,
  )
  assert.doesNotMatch(html, /這一天沒有已配置的旅行影片/)
}

const day8: TravelMemoryDay = {
  ...day,
  id: 8,
  dayIdentity: '1:day-08',
  dayKey: 'day-08',
  day: 8,
  title: '石梅灣艾美純度假 → 返程',
  moments: [
    {
      momentKey: 'pool',
      title: '旅程最後一次下水',
      placements: [{ placementKey: 'pool-photo', type: 'photo', media: photo, caption: '旅程最後一天的度假亮點。' }],
    },
    {
      momentKey: 'beach',
      title: '在海邊替假期收尾',
      placements: [{ placementKey: 'beach-photo', type: 'photo', media: photo, caption: '為八日旅程留下安靜的尾聲。' }],
    },
  ],
}
const day8Html = renderToStaticMarkup(
  <TravelMemoryDayPage
    view={{ ...dayView, day: day8, memory: overview('family-scrapbook'), previousDay: { dayKey: 'day-07', title: '上一日' }, nextDay: null }}
  />,
)
assert.match(day8Html, /data-travel-memory-layout="scrapbook-day"/)
assert.match(day8Html, /旅程最後一天的度假亮點。/)
assert.match(day8Html, /為八日旅程留下安靜的尾聲。/)
assert.equal((day8Html.match(/<figcaption/g) ?? []).length, 3)

assert.match(day8Html, /這一天的封面照片/)
assert.match(day8Html, /href="\/travel\/201307-hainan\/day\/day-07"/)

const nullThenPhotoDay: TravelMemoryDay = {
  ...day,
  moments: [
    {
      momentKey: 'hero-selection',
      title: '首張有效照片作為場景主視覺',
      placements: [
        { placementKey: 'missing-photo', type: 'photo', media: null },
        { placementKey: 'valid-photo', type: 'photo', media: photo, caption: '有效的場景照片。' },
      ],
    },
  ],
}
const cinematicHeroHtml = renderToStaticMarkup(
  <TravelMemoryDayPage
    view={{ ...dayView, day: nullThenPhotoDay, memory: overview('cinematic-timeline') }}
  />,
)
assert.equal((cinematicHeroHtml.match(/src="\/media\/guanyin\.jpeg"/g) ?? []).length, 2)

const gallery: TravelMemoryGallery = {
  memory: overview('family-scrapbook'),
  selectedDayKey: null,
  selectedLocation: null,
  selectedType: null,
  locations: ['南山文化旅遊區'],
  page: 1,
  pageSize: 24,
  totalItems: 1,
  totalPages: 1,
  items: [
    {
      placementKey: 'guanyin-photo',
      dayKey: 'day-03',
      day: 3,
      momentKey: 'nanshan-sea-guanyin',
      location: '南山文化旅遊區',
      time: '11:00',
      caption: '南山文化旅遊區的海上觀音。',
      unclassified: false,
      type: 'photo',
      media: photo,
    },
  ],
}
const galleryHtml = renderToStaticMarkup(<TravelMemoryGalleryPage gallery={gallery} />)
assert.match(galleryHtml, /href="\/travel\/201307-hainan\/photos\?day=day-03"/)
assert.match(
  galleryHtml,
  /href="\/travel\/201307-hainan\/day\/day-03#moment-nanshan-sea-guanyin"/,
)
assert.match(galleryHtml, /南山文化旅遊區的海上觀音。/)
assert.match(galleryHtml, /location=/)
// Location lists stay collapsed at initial entry and expose the current selection.
assert.match(galleryHtml, /<details[^>]*>\s*<summary[^>]*>[\s\S]*?地點：所有地點（1）/)
assert.doesNotMatch(galleryHtml, /<details[^>]*\bopen(?:=|>)/)
assert.match(galleryHtml, /aria-label="按地點篩選媒體"/)
assert.match(galleryHtml, /max-h-64[\s\S]*overflow-y-auto/)

const privatePhoto: Media = {
  ...photo,
  id: 813,
  familyAssetKey: 'a'.repeat(64),
  url: '/api/family-media/813/original',
  sizes: {
    medium: { url: '/api/family-media/813/medium' },
    large: { url: '/api/family-media/813/large' },
  },
}
for (const style of styles) {
  const item = { ...gallery.items[0], type: 'photo' as const, media: privatePhoto }
  const privateGallery = { ...gallery, items: [item], memory: { ...overview(style), isPrivate: true } }
  const html = renderToStaticMarkup(<TravelMemoryGalleryPage gallery={privateGallery} />)
  const preview = html.match(/<img[^>]*src="\/api\/family-media\/813\/medium"[^>]*>/)?.[0] ?? ''
  assert.match(preview, /loading="lazy"/)
  assert.match(html, /<a[^>]*href="\/api\/family-media\/813\/original"[^>]*>開啟原圖<\/a>/)
  assert.doesNotMatch(html, /(?:src|srcSet)="\/api\/family-media\/813\/(?:original|large)"|<link[^>]*href="\/api\/family-media\/813\//)

  const missingMedium = { ...item, media: { ...privatePhoto, sizes: { large: privatePhoto.sizes?.large } } }
  const fallback = renderToStaticMarkup(<TravelMemoryGalleryPage gallery={{ ...privateGallery, items: [missingMedium] }} />)
  assert.doesNotMatch(fallback, /(?:src|srcSet)="\/api\/family-media\/813\//)
}

for (const style of styles) {
  const mappedGallery = {
    ...gallery,
    memory: { ...overview(style), isPrivate: true },
    photoPoints: { [photo.id]: { crs: 'WGS84' as const, latitude: 18, longitude: 109 } },
  }
  const html = renderToStaticMarkup(<TravelMemoryGalleryPage gallery={mappedGallery} />)
  assert.match(html, /相簿檢視/)
  assert.match(html, /照片地圖/)
  assert.match(html, /本頁 · 1 張有位置的照片/)
  assert.match(html, /href="\/travel\/201307-hainan\/day\/day-03#moment-nanshan-sea-guanyin"/)
  const empty = renderToStaticMarkup(<TravelMemoryGalleryPage gallery={{ ...mappedGallery, items: [], photoPoints: {} }} />)
  assert.match(empty, /這一頁沒有附位置的照片/)
}

for (const [slug, style] of [
  ['201307-hainan', 'family-scrapbook'],
  ['202308-east-australia', 'cinematic-timeline'],
  ['202602-thailand-phuket', 'editorial-journal'],
] as const) {
  const configuredGalleryHtml = renderToStaticMarkup(
    <TravelMemoryGalleryPage
      gallery={{ ...gallery, memory: { ...overview(style), slug } }}
    />,
  )
  assert.match(configuredGalleryHtml, new RegExp(`data-travel-memory-style="${style}"`))
  assert.match(configuredGalleryHtml, /回到每日故事/)
}

for (const [style, layout, landmark, structure] of [
  ['editorial-journal', 'editorial-gallery', '視覺檔案', /md:grid-cols-2[\s\S]*sm:grid-cols-\[7rem_1fr\]/],
  ['cinematic-timeline', 'cinematic-gallery', 'Contact sheet', /bg-white\/10[\s\S]*md:grid-cols-2[\s\S]*aspect-video/],
  ['family-scrapbook', 'scrapbook-gallery', '照片信封', /照片背面[\s\S]*sm:grid-cols-2[\s\S]*lg:grid-cols-3/],
] as const) {
  const html = renderToStaticMarkup(
    <TravelMemoryGalleryPage gallery={{ ...gallery, memory: overview(style) }} />,
  )
  assert.match(html, new RegExp(`data-travel-memory-layout="${layout}"`))
  assert.match(html, new RegExp(landmark))
  assert.match(html, structure)
}

for (const [style, emptyCaption] of [
  ['editorial-journal', '此影像未附敘事說明。'],
  ['cinematic-timeline', 'No scene note.'],
  ['family-scrapbook', '照片背面沒有留下文字。'],
] as const) {
  const html = renderToStaticMarkup(
    <TravelMemoryGalleryPage
      gallery={{ ...gallery, items: [{ ...gallery.items[0], caption: undefined }], memory: overview(style) }}
    />,
  )
  assert.match(html, new RegExp(emptyCaption.replace('.', '\\.')))
  assert.doesNotMatch(html, />海上觀音的無障礙替代文字</)
}

const duplicatePlacementGalleryHtml = renderToStaticMarkup(
  <TravelMemoryGalleryPage
    gallery={{
      ...gallery,
      items: [
        gallery.items[0],
        { ...gallery.items[0], momentKey: 'luhuitou-overlook' },
      ],
    }}
  />,
)
assert.equal((duplicatePlacementGalleryHtml.match(/南山文化旅遊區的海上觀音。/g) ?? []).length, 2)

for (const style of styles) {
  const mixedGallery = toTravelMemoryGallery({
    ...overview(style), externalVideos: [{ url: 'https://youtu.be/abcdefghijk', title: '全旅程影片測試' }],
  }, [day])
  const html = renderToStaticMarkup(<TravelMemoryGalleryPage gallery={mixedGallery} />)
  assert.match(html, /aria-label="按類型篩選媒體"/)
  assert.match(html, /type=photo/)
  assert.match(html, /type=youtube/)
  assert.match(html, /youtube-nocookie\.com\/embed\/lYP3m2N8yvs/)
  assert.match(html, /youtube-nocookie\.com\/embed\/abcdefghijk/)
  assert.match(html, /全旅程影片測試/)
  assert.doesNotMatch(html, /autoplay=1/)
  assert.match(html, /回到每日故事/)

  const selectedGallery = toTravelMemoryGallery(overview(style), [day], { dayKey: 'day-03', location: '南山文化旅遊區', type: 'youtube', page: 2, pageSize: 1 })
  const selectedHtml = renderToStaticMarkup(<TravelMemoryGalleryPage gallery={selectedGallery} />)
  const links = [...selectedHtml.matchAll(/<a\b([^>]+)>([^<]*)<\/a>/g)].map((match) => ({ attributes: match[1], label: match[2] }))
  const photoLink = links.find((link) => link.label === '照片')!
  const photoUrl = new URL(photoLink.attributes.match(/href="([^"]+)"/)![1].replaceAll('&amp;', '&'), 'https://example.test')
  assert.equal(photoUrl.searchParams.get('day'), 'day-03')
  assert.equal(photoUrl.searchParams.get('location'), '南山文化旅遊區')
  assert.equal(photoUrl.searchParams.get('type'), 'photo')
  assert.equal(photoUrl.searchParams.get('page'), null, 'changing type resets pagination')
  assert.match(links.find((link) => link.label === '影片')!.attributes, /aria-current="page"/)
  assert.match(links.find((link) => link.label === '上一頁')!.attributes, /type=youtube/)
  assert.doesNotMatch(selectedHtml, /<img/)
}

console.log('travel memory page tests passed')

function overview(style: TravelMemoryPresentationStyle): TravelMemoryOverview {
  return {
    title: '海南旅行回憶',
    slug: '201307-hainan',
    startDate: '2013-07-27T00:00:00.000Z',
    endDate: '2013-08-03T00:00:00.000Z',
    guestParticipants: [{ name: 'Tavis' }, { name: 'Grandma' }],
    travelLedger: {
      flights: [{
        dateLabel: '2026年2月10日',
        airline: '長榮航空',
        flightNumber: 'CI001',
        route: '台北 → 三亞',
        passengers: '全家同遊',
        departureTime: '08:25',
        arrivalTime: '11:30',
        terminal: '第 2 航廈',
        notes: '機場接送已安排',
      }],
      lodgings: [{
        hotel: '海邊家庭旅館',
        dateRange: '7/27–8/3',
        city: '三亞灣',
        roomType: '海景家庭房',
        highlights: '早餐與接機',
      }],
    },
    storySections: [{
      level: 2,
      title: '最難忘的一天',
      anchor: 'unforgettable-day',
      role: 'unforgettable-day',
      body: '全家在海邊一起看夕陽。',
    }],
    externalVideos: [{ title: '全旅程剪影', url: 'https://youtu.be/lYP3m2N8yvs' }],
    reminders: [{ category: '回憶補充', items: [{ text: '記得寫下照片背後的故事。' }] }],
    presentationStyle: style,
    days: Array.from({ length: 8 }, (_, index) => ({
      dayKey: `day-${String(index + 1).padStart(2, '0')}`,
      day: index + 1,
      title: `第 ${index + 1} 日`,
    })),
  }
}

for (const style of styles) {
  const story = renderToStaticMarkup(<TravelMemoryDayPage view={{ ...dayView, memory: overview(style) }} />)
  const href = story.match(/href="([^" ]+)"[^>]*>在相簿中查看/)?.[1]?.replaceAll('&amp;', '&')
  assert.ok(href, `${style}: photo links to album`)
  const url = new URL(href, 'https://example.test')
  assert.equal(url.searchParams.get('day'), day.dayKey)
  assert.equal(url.searchParams.get('moment'), 'nanshan-sea-guanyin')
  assert.equal(url.searchParams.get('placement'), 'guanyin-photo')
  const html = renderToStaticMarkup(<TravelMemoryGalleryPage gallery={{ ...gallery, memory: overview(style) }} />)
  assert.ok(html.includes(`id="${decodeURIComponent(url.hash.slice(1))}"`), `${style}: target anchor exists`)
}
