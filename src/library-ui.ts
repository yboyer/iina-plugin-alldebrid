import type { LibraryState, Metadata } from './types'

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
let renderedRows = new Map<
  string,
  { signature: string; row: HTMLElement; buttons: MediaButton[] }
>()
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
  const container = el('magnets')
  const desired: HTMLElement[] = []
  const nextRows = new Map<
    string,
    { signature: string; row: HTMLElement; buttons: MediaButton[] }
  >()
  mediaButtons = []
  emptyMessage = null
  let total = 0
  let shown = 0
  for (const magnet of state.magnets) {
    total += magnet.files.length
    if (readyOnly && !magnet.ready) continue
    const words = query.split(/\s+/).filter(Boolean)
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
      desired.push(notice)
    }
    for (const file of files) {
      const signature = JSON.stringify([file, magnet.name, state.tmdbConfigured])
      const cached = renderedRows.get(file.id)
      if (cached?.signature === signature) {
        nextRows.set(file.id, cached)
        for (const button of cached.buttons) {
          updateButton(button)
          mediaButtons.push(button)
        }
        desired.push(cached.row)
        continue
      }
      const row = document.createElement('article')
      row.className = 'file'
      const meta: Partial<Metadata> = file.metadata || {}
      const episode =
        meta.season !== undefined
          ? `S${String(meta.season).padStart(2, '0')}${
              meta.episode !== undefined ? `E${String(meta.episode).padStart(2, '0')}` : ''
            }`
          : ''
      const labels = [
        episode,
        meta.year,
        meta.resolution,
        meta.language,
        meta.codec,
        meta.source,
        size(file.size),
      ].filter(Boolean)
      const title = file.tmdbTitle || meta.title || file.name
      const heading = text('h2', file.episodeTitle ? `${title} — ${file.episodeTitle}` : title)
      heading.id = `title-${file.id}`
      const info = text('div', '', 'file-info')
      info.append(
        heading,
        text('small', labels.join(' · '), 'file-meta'),
        text('small', file.path, 'file-path')
      )
      const button: MediaButton = text('button', 'Play', 'play-media')
      button.disabled = state.busy
      mediaButtons.push(button)
      button.addEventListener('click', () => iina.postMessage('play', file.id))
      const remove: MediaButton = text('button', 'Delete', 'delete-media')
      remove.disabled = state.busy
      remove.title = 'Remove this video; the magnet is deleted from AllDebrid after its last video.'
      mediaButtons.push(remove)
      for (const control of [button, remove]) {
        control.mediaId = file.id
        control.magnetId = magnet.id
        control.isDelete = control === remove
        control.id = `${control.isDelete ? 'delete' : 'play'}-${file.id}`
        control.setAttribute('aria-labelledby', `${control.id} ${heading.id}`)
        updateButton(control)
      }
      remove.addEventListener('click', () => {
        remove.disabled = button.disabled = true
        remove.textContent = 'Deleting…'
        iina.postMessage('delete-media', file.id)
      })
      row.append(info, button)
      const hasPoster = /^https:\/\/image\.tmdb\.org\/t\/p\/w185\/[a-zA-Z0-9_-]+\.(jpg|png)$/.test(
        file.poster || ''
      )
      const slot = text('div', '', 'poster-slot')
      const placeholder = text(
        'span',
        file.posterPending || hasPoster ? 'Loading poster…' : 'No poster',
        'poster-placeholder'
      )
      slot.append(placeholder)
      if (hasPoster) {
        const poster = document.createElement('img')
        poster.className = 'poster'
        poster.alt = `Poster: ${meta.title || file.name}`
        poster.loading = 'lazy'
        poster.referrerPolicy = 'no-referrer'
        const enlarge = text('button', '', 'enlarge-poster')
        enlarge.hidden = true
        enlarge.setAttribute('aria-label', `Enlarge poster: ${title}`)
        enlarge.addEventListener('click', () => {
          posterTrigger = enlarge
          const image = el('preview-image')
          image.alt = poster.alt
          const large = poster.src.replace('/w185/', '/w780/')
          image.onerror = () => {
            image.onerror = null
            image.src = poster.src
          }
          image.src = large
          preview.hidden = false
          preview.focus()
        })
        poster.addEventListener('load', () => {
          enlarge.hidden = false
          placeholder.hidden = true
        })
        poster.addEventListener('error', () => {
          enlarge.hidden = true
          poster.hidden = true
          placeholder.hidden = false
          placeholder.textContent = 'No poster'
        })
        poster.src = file.poster!
        slot.append(poster, enlarge)
      }
      row.append(slot)
      row.append(remove)
      nextRows.set(file.id, { signature, row, buttons: [button, remove] })
      desired.push(row)
    }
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
  // Keep unchanged rows attached so posters and scroll position survive deletion.
  const keep = new Set<Element>(desired)
  for (const node of Array.from(container.children)) if (!keep.has(node)) node.remove()
  desired.forEach((node, index) => {
    if (container.children[index] !== node)
      container.insertBefore(node, container.children[index] || null)
  })
  renderedRows = nextRows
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
