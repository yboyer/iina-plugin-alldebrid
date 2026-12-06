import type { LibraryFile, LibraryState } from './types'
import { thumbnailUrl } from './tmdb-cache'

type Controls = {
  'preview-image': HTMLImageElement
  theme: HTMLSelectElement
  search: HTMLInputElement
  'ready-only': HTMLInputElement
  'tmdb-key': HTMLInputElement
  refresh: HTMLButtonElement
  disconnect: HTMLButtonElement
  connect: HTMLButtonElement
  'pin-link': HTMLAnchorElement
}
function el<K extends keyof Controls>(id: K): Controls[K]
function el(id: string): HTMLElement
function el(id: string): HTMLElement {
  return document.getElementById(id)!
}
type MediaButton = HTMLButtonElement & { mediaId?: string; magnetId?: string; isDelete?: boolean }

let state: LibraryState = { connected: false, busy: false, magnets: [] }
let posterTrigger: HTMLButtonElement | null = null
const preview = el('poster-preview')
function closePreview() {
  preview.hidden = true
  posterTrigger?.focus()
  posterTrigger = null
}
preview.addEventListener('click', closePreview)
preview.addEventListener('keydown', event => {
  if (event.key === 'Tab' || event.key === 'Escape') event.preventDefault()
  if (event.key === 'Escape') closePreview()
})
let renderedKey: string | null = null
let mediaButtons: MediaButton[] = []
let emptyMessage: HTMLElement | null = null
type FileEntry = { file: LibraryFile; magnetId: string; seriesKey?: string }
type FileRow = { signature: string; row: HTMLElement; buttons: MediaButton[] }
type SeasonRow = {
  disclosure: HTMLDetailsElement
  episodes: HTMLElement
  openBeforeSearch: boolean
  searching: boolean
}
type SeriesRow = {
  row: HTMLElement
  toggle: HTMLButtonElement
  title: HTMLElement
  count: HTMLElement
  poster: HTMLElement
  episodes: HTMLElement
  seasons: Map<number, SeasonRow>
  posterSignature?: string
  query?: string
}
let renderedRows = new Map<string, FileRow>()
let renderedSeries = new Map<string, SeriesRow>()
const expandedSeries = new Set<string>()
const pendingImages = new Map<string, ((source: string) => void)[]>()
iina.onMessage('tmdb-image', ({ url, source }) => {
  const receivers = pendingImages.get(url)
  pendingImages.delete(url)
  for (const receive of receivers || []) receive(source || url)
})
function loadImage(url: string, receive: (source: string) => void) {
  if (!state.tmdbImageCache) {
    receive(url)
    return
  }
  const pending = pendingImages.get(url)
  if (pending) pending.push(receive)
  else {
    pendingImages.set(url, [receive])
    iina.postMessage('tmdb-image', url)
  }
}
const deferredImages = new Map<Element, () => void>()
const imageObserver =
  typeof IntersectionObserver === 'undefined'
    ? undefined
    : new IntersectionObserver(
        entries => {
          for (const { target, isIntersecting } of entries) {
            if (!isIntersecting) continue
            imageObserver?.unobserve(target)
            deferredImages.get(target)?.()
            deferredImages.delete(target)
          }
        },
        { rootMargin: '200px' }
      )
function text<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  value: string,
  className?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.textContent = value
  if (className) node.className = className
  return node
}
function size(bytes: number) {
  if (!bytes) return 'Unknown size'
  const unit = bytes >= 1073741824 ? 1073741824 : 1048576
  return `${(bytes / unit).toFixed(1)}\u00a0${unit === 1073741824 ? 'GiB' : 'MiB'}`
}
function quantity(count: number, noun: string) {
  return `${count.toLocaleString('en')} ${noun}${count === 1 ? '' : 's'}`
}
function normalize(value: unknown) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}
function updateButton(button: MediaButton) {
  const deleting = state.deleting || []
  button.disabled =
    state.busy ||
    deleting.includes(button.mediaId || '') ||
    (!!button.isDelete && (state.deletingMagnets || []).includes(button.magnetId || ''))
  if (button.isDelete)
    button.textContent = deleting.includes(button.mediaId || '') ? 'Deleting…' : 'Delete'
}
function renderImage(
  slot: HTMLElement,
  url: string | null | undefined,
  pending: boolean | undefined,
  title: string,
  episodeImage = false
) {
  const hasPoster = !!url && thumbnailUrl.test(url)
  const missing = episodeImage ? 'No image' : 'No poster'
  const loading = episodeImage ? 'Loading image…' : 'Loading poster…'
  const placeholder = text('span', pending || hasPoster ? loading : missing, 'poster-placeholder')
  slot.replaceChildren(placeholder)
  if (hasPoster) {
    const poster = document.createElement('img')
    poster.className = 'poster'
    poster.alt = `${episodeImage ? 'Episode image' : 'Poster'}: ${title}`
    poster.loading = 'lazy'
    poster.referrerPolicy = 'no-referrer'
    const enlarge = text('button', '', 'enlarge-poster')
    enlarge.hidden = true
    enlarge.setAttribute(
      'aria-label',
      `Enlarge ${episodeImage ? 'episode image' : 'poster'}: ${title}`
    )
    enlarge.addEventListener('click', () => {
      posterTrigger = enlarge
      const image = el('preview-image')
      image.alt = poster.alt
      const large = url.replace('/w185/', episodeImage ? '/original/' : '/w780/')
      image.onerror = () => {
        image.onerror = null
        image.src = poster.src
      }
      image.src = poster.src
      loadImage(large, source => {
        if (posterTrigger === enlarge) image.src = source
      })
      preview.hidden = false
      preview.focus()
    })
    poster.addEventListener('load', () => {
      enlarge.hidden = false
      placeholder.hidden = true
    })
    poster.addEventListener('error', () => {
      if (poster.src !== url) {
        poster.src = url
        return
      }
      enlarge.hidden = true
      poster.hidden = true
      placeholder.hidden = false
      placeholder.textContent = missing
    })
    slot.append(poster, enlarge)
    const loadPoster = () =>
      loadImage(url, source => {
        poster.src = source
      })
    if (state.tmdbImageCache && imageObserver) {
      deferredImages.set(placeholder, loadPoster)
      imageObserver.observe(placeholder)
    } else loadPoster()
  }
}
function createFileRow(
  { file, magnetId }: FileEntry,
  signature: string,
  series?: SeriesRow
): FileRow {
  const row = document.createElement('article')
  row.className = series ? 'file series-episode' : 'file'
  const showEpisodeImage = !!(file.episodeImage || (series && state.tmdbConfigured))
  if (showEpisodeImage) row.className += ' file-with-episode-image'
  const meta = file.metadata
  const episode =
    meta?.season !== undefined
      ? `S${String(meta.season).padStart(2, '0')}${
          meta.episode !== undefined ? `E${String(meta.episode).padStart(2, '0')}` : ''
        }`
      : ''
  const labels = [
    episode,
    series ? undefined : meta?.year,
    meta?.resolution,
    meta?.language,
    meta?.codec,
    meta?.source,
    size(file.size),
  ].filter(Boolean)
  const title = file.tmdbTitle || meta?.title || file.name
  const fileTitle = file.episodeTitle ? `${title} — ${file.episodeTitle}` : title
  const heading = text(
    series ? 'h4' : 'h2',
    series ? file.episodeTitle || `Episode ${meta?.episode}` : fileTitle
  )
  heading.id = `title-${file.id}`
  const info = text('div', '', 'file-info')
  info.append(
    heading,
    text('small', labels.join(' · '), 'file-meta'),
    text('small', file.path, 'file-path')
  )
  const button: MediaButton = text('button', 'Play', 'play-media')
  button.addEventListener('click', () => iina.postMessage('play', file.id))
  const remove: MediaButton = text('button', 'Delete', 'delete-media')
  remove.title = 'Remove this video; the magnet is deleted from AllDebrid after its last video.'
  for (const control of [button, remove]) {
    control.mediaId = file.id
    control.magnetId = magnetId
    control.isDelete = control === remove
    control.id = `${control.isDelete ? 'delete' : 'play'}-${file.id}`
    control.setAttribute(
      'aria-labelledby',
      `${control.id} ${heading.id}${series ? ` ${series.title.id}` : ''}`
    )
  }
  remove.addEventListener('click', () => {
    remove.disabled = button.disabled = true
    remove.textContent = 'Deleting…'
    iina.postMessage('delete-media', file.id)
  })
  row.append(info, button)
  if (showEpisodeImage || !series) {
    const slot = text('div', '', 'poster-slot')
    if (showEpisodeImage)
      renderImage(slot, file.episodeImage, file.posterPending, `${title} ${episode}`, true)
    else renderImage(slot, file.poster, file.posterPending, title)
    row.append(slot)
  }
  row.append(remove)
  return { signature, row, buttons: [button, remove] }
}
function seriesTitle(file: LibraryFile) {
  const meta = file.metadata
  if (meta?.season === undefined || meta.episode === undefined) return undefined
  return normalize(meta.title).trim()
}
function seriesYears() {
  const years = new Map<string, number | null>()
  for (const magnet of state.magnets) {
    for (const file of magnet.files) {
      const year = file.metadata?.year
      if (year === undefined) continue
      const title = seriesTitle(file)
      if (!title) continue
      const known = years.get(title)
      years.set(title, known === undefined || known === year ? year : null)
    }
  }
  return years
}
function setExpanded(series: SeriesRow, expanded: boolean) {
  series.toggle.setAttribute('aria-expanded', String(expanded))
  series.episodes.hidden = !expanded
}
function createSeriesRow(key: string): SeriesRow {
  const id = encodeURIComponent(key)
  const row = text('section', '', 'series')
  const header = text('div', '', 'series-header')
  const poster = text('div', '', 'poster-slot')
  const heading = text('h2', '')
  const toggle = text('button', '', 'series-toggle')
  const label = text('span', '')
  const title = text('span', '', 'series-title')
  const count = text('span', '', 'series-count')
  const episodes = text('div', '', 'series-episodes')
  title.id = `series-title-${id}`
  episodes.id = `series-episodes-${id}`
  toggle.setAttribute('aria-controls', episodes.id)
  label.append(title, count)
  toggle.append(label)
  heading.append(toggle)
  header.append(poster, heading)
  row.append(header, episodes)
  const series: SeriesRow = {
    row,
    toggle,
    title,
    count,
    episodes,
    poster,
    seasons: new Map(),
  }
  toggle.addEventListener('click', () => {
    setExpanded(series, episodes.hidden === true)
    if (series.query) return
    if (episodes.hidden) expandedSeries.delete(key)
    else expandedSeries.add(key)
  })
  return series
}
function updateSeriesRow(series: SeriesRow, key: string, files: FileEntry[], query: string) {
  if (series.query !== query) {
    series.query = query
    setExpanded(series, !!query || expandedSeries.has(key))
  }
  const first = files[0].file
  const title = files.find(({ file }) => file.tmdbTitle)?.file.tmdbTitle || first.metadata!.title
  const poster =
    files.find(({ file }) => file.poster)?.file ||
    files.find(({ file }) => file.posterPending)?.file ||
    first
  const posterSignature = JSON.stringify([title, poster.poster || !!poster.posterPending])
  if (series.posterSignature !== posterSignature) {
    renderImage(series.poster, poster.poster, poster.posterPending, title)
    series.posterSignature = posterSignature
  }
  const episodes = new Set(
    files.map(({ file }) => `${file.metadata!.season}:${file.metadata!.episode}`)
  )
  const year = files.find(({ file }) => file.metadata?.year !== undefined)?.file.metadata?.year
  const labels = [year, quantity(episodes.size, 'episode')]
  if (episodes.size < files.length) labels.push(quantity(files.length, 'video'))
  if (series.title.textContent !== title) series.title.textContent = title
  const count = labels.filter(Boolean).join(' · ')
  if (series.count.textContent !== count) series.count.textContent = count
}
function reconcileRows(container: HTMLElement, desired: HTMLElement[]) {
  // Keep unchanged rows attached so posters and scroll position survive deletion.
  const keep = new Set<Element>(desired)
  for (const node of Array.from(container.children)) if (!keep.has(node)) node.remove()
  desired.forEach((node, index) => {
    if (container.children[index] !== node)
      container.insertBefore(node, container.children[index] || null)
  })
}
function createSeasonRow(season: number): SeasonRow {
  const disclosure = text('details', '')
  const summary = text('summary', '', 'series-season')
  summary.append(text('h3', `Season ${season}`))
  const episodes = text('div', '')
  disclosure.append(summary, episodes)
  return { disclosure, episodes, openBeforeSearch: false, searching: false }
}
function render() {
  const theme = ['light', 'dark'].includes(state.theme || '') ? state.theme! : 'system'
  document.documentElement.dataset.theme = theme
  el('theme').value = theme
  el('auth').hidden = state.connected
  el('tools').hidden = !state.connected
  el('refresh').hidden = el('disconnect').hidden = !state.connected && !state.pin
  el('refresh').disabled = state.busy || !!(state.deleting || []).length || !state.connected
  el('connect').disabled = state.busy || !!state.pin
  el('count').hidden = state.busy && !state.magnets.length
  el('message').textContent = state.message || ''
  el('tmdb-status').textContent = state.tmdbMessage || ''
  el('tmdb-hint').textContent = state.tmdbConfigured
    ? 'TMDB enabled. Save an empty key to disable.'
    : 'Add your TMDB API key to enable movie posters.'
  el('pin').hidden = !state.pin
  if (state.pin) {
    el('code').textContent = state.pin.code
    el('pin-link').href = state.pin.url
  }
  for (const button of mediaButtons) updateButton(button)
  if (emptyMessage) emptyMessage.hidden = state.busy
  const query = normalize(el('search').value).trim()
  const readyOnly = el('ready-only').checked
  const renderKey = JSON.stringify([state.connected, state.libraryRevision, query, readyOnly])
  if (renderKey === renderedKey) return
  renderedKey = renderKey
  const entries: (HTMLElement | FileEntry)[] = []
  const groups = new Map<string, FileEntry[]>()
  const years = seriesYears()
  const words = query.split(/\s+/).filter(Boolean)
  const nextRows = new Map<string, FileRow>()
  const nextSeries = new Map<string, SeriesRow>()
  if (!state.connected) expandedSeries.clear()
  mediaButtons = []
  emptyMessage = null
  let total = 0
  let shown = 0
  for (const magnet of state.magnets) {
    total += magnet.files.length
    if (readyOnly && !magnet.ready) continue
    const matches = words.every(word => normalize(magnet.name).includes(word))
    const files = magnet.files.filter(file => {
      const searchable = normalize(
        [
          magnet.name,
          file.path,
          file.tmdbTitle,
          file.episodeTitle,
          ...Object.values(file.metadata || {}),
        ].join(' ')
      )
      return words.every(word => searchable.includes(word))
    })
    if (!matches && !files.length) continue
    shown++
    if (magnet.error || !files.length) {
      const notice = text('section', '', 'magnet-notice')
      notice.append(text('div', magnet.name || 'Untitled'))
      notice.append(
        text(
          'small',
          magnet.error ||
            (magnet.ready
              ? 'No videos found in this magnet.'
              : magnet.status || 'Files will be available when the magnet is ready.')
        )
      )
      entries.push(notice)
    }
    for (const file of files) {
      const title = seriesTitle(file)
      const year = title ? (file.metadata?.year ?? years.get(title)) : undefined
      const key = title ? JSON.stringify([title, year]) : undefined
      const entry = { file, magnetId: magnet.id, seriesKey: key }
      entries.push(entry)
      if (!key) continue
      const group = groups.get(key)
      if (group) group.push(entry)
      else groups.set(key, [entry])
    }
  }
  function fileRow(entry: FileEntry, series?: SeriesRow) {
    const { file, magnetId } = entry
    const signature = JSON.stringify([file, magnetId, series?.title.id, state.tmdbConfigured])
    const cached = renderedRows.get(file.id)
    const result =
      cached?.signature === signature ? cached : createFileRow(entry, signature, series)
    nextRows.set(file.id, result)
    for (const button of result.buttons) {
      updateButton(button)
      mediaButtons.push(button)
    }
    return result.row
  }
  const desired: HTMLElement[] = []
  for (const entry of entries) {
    if (!('file' in entry)) {
      desired.push(entry)
      continue
    }
    const key = entry.seriesKey
    const files = key ? groups.get(key) : undefined
    if (!key || !files || files.length < 2) {
      desired.push(fileRow(entry))
      continue
    }
    if (nextSeries.has(key)) continue
    const series = renderedSeries.get(key) || createSeriesRow(key)
    updateSeriesRow(series, key, files, query)
    files.sort((a, b) => {
      const first = a.file.metadata!
      const second = b.file.metadata!
      return first.season! - second.season! || first.episode! - second.episode!
    })
    const episodesBySeason = new Map<number, HTMLElement[]>()
    for (const file of files) {
      const season = file.file.metadata!.season!
      const row = fileRow(file, series)
      const episodes = episodesBySeason.get(season)
      if (episodes) episodes.push(row)
      else episodesBySeason.set(season, [row])
    }
    const seasonRows: HTMLElement[] = []
    const searching = query.length > 0
    for (const [season, rows] of episodesBySeason) {
      const group = series.seasons.get(season) || createSeasonRow(season)
      if (group.searching !== searching) {
        if (searching) group.openBeforeSearch = group.disclosure.open
        group.disclosure.open = searching || group.openBeforeSearch
        group.searching = searching
      }
      reconcileRows(group.episodes, rows)
      series.seasons.set(season, group)
      seasonRows.push(group.disclosure)
    }
    reconcileRows(series.episodes, seasonRows)
    nextSeries.set(key, series)
    desired.push(series.row)
  }
  const totals = `${quantity(state.magnets.length, 'magnet')} · ${quantity(total, 'video')}`
  const count =
    query || readyOnly ? `${shown.toLocaleString('en')} of ${totals} in library` : totals
  el('count').textContent = state.connected ? count : ''
  if (state.connected && !shown) {
    emptyMessage = text('p', state.magnets.length ? 'No results.' : 'No magnets in this account.')
    emptyMessage.hidden = state.busy
    desired.push(emptyMessage)
  }
  const results = el('magnets')
  reconcileRows(results, desired)
  for (const target of deferredImages.keys()) {
    if (results.contains(target)) continue
    imageObserver?.unobserve(target)
    deferredImages.delete(target)
  }
  renderedRows = nextRows
  renderedSeries = nextSeries
}
for (const action of ['refresh', 'connect', 'disconnect'] as const)
  el(action).addEventListener('click', () => iina.postMessage(action, null))
el('settings-toggle').addEventListener('click', () => {
  const settings = el('settings')
  settings.hidden = !settings.hidden
  el('settings-toggle').setAttribute('aria-expanded', String(!settings.hidden))
})
el('pin-link').addEventListener('click', event => {
  event.preventDefault()
  iina.postMessage('open-pin', null)
})
el('theme').addEventListener('change', () => {
  state.theme = el('theme').value
  render()
  iina.postMessage('theme', state.theme)
})
el('search').addEventListener('input', render)
el('ready-only').addEventListener('change', render)
el('tmdb-save').addEventListener('click', () => {
  iina.postMessage('tmdb-key', el('tmdb-key').value)
  el('tmdb-key').value = ''
})
iina.onMessage('state', value => {
  state = value
  render()
})
iina.postMessage('ready', null)
