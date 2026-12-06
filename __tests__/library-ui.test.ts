import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

import { it } from 'vitest'

const require = createRequire(import.meta.url)

function harness(observeImages = false) {
  class Node {
    src = ''
    tag: string
    children: Node[] = []
    listeners: Record<string, () => void> = {}
    attributes: Record<string, string> = {}
    value = ''
    checked = false
    parent: Node | null = null
    open = false
    textContent = ''
    disabled = false
    hidden = false
    loading = ''
    className = ''

    constructor(tag: string) {
      this.tag = tag
    }
    append(...children: Node[]) {
      for (const node of children) {
        node.parent = this
        this.children.push(node)
      }
    }
    remove() {
      if (this.parent) {
        this.parent.children = this.parent.children.filter(node => node !== this)
        this.parent = null
      }
    }
    insertBefore(node: Node, reference: Node | null) {
      node.remove()
      const index = reference ? this.children.indexOf(reference) : this.children.length
      this.children.splice(index, 0, node)
      node.parent = this
    }
    replaceChildren(...children: Node[]) {
      this.children = children
    }
    addEventListener(name: string, callback: () => void) {
      this.listeners[name] = callback
    }
    focus() {}
    setAttribute(name: string, value: string) {
      this.attributes[name] = value
    }
    contains(node: Node): boolean {
      return this === node || this.children.some(child => child.contains(node))
    }
    toggle(open: boolean) {
      this.open = open
      this.listeners.toggle()
    }
  }
  const nodes = new Map<string, Node>()
  const messages: unknown[][] = []
  const handlers: Record<string, (value: Record<string, unknown>) => void> = {}
  const observed = new Set<Node>()
  let intersect!: (entries: { target: Node; isIntersecting: boolean }[]) => void
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/plugin/library-ui.js'), 'utf8'), {
    IntersectionObserver: observeImages
      ? class {
          constructor(callback: typeof intersect) {
            intersect = callback
          }
          observe(node: Node) {
            observed.add(node)
          }
          unobserve(node: Node) {
            observed.delete(node)
          }
        }
      : undefined,
    document: {
      documentElement: { dataset: {} },
      getElementById(id: string) {
        if (!nodes.has(id)) nodes.set(id, new Node(id))
        return nodes.get(id)
      },
      createElement: (tag: string) => new Node(tag),
    },
    iina: {
      onMessage: (name: string, callback: (typeof handlers)[string]) => {
        handlers[name] = callback
      },
      postMessage: (...args: unknown[]) => messages.push(args),
    },
  })
  return {
    nodes,
    messages,
    receive: handlers.state,
    receiveImage: handlers['tmdb-image'],
    showImages: () => intersect([...observed].map(target => ({ target, isIntersecting: true }))),
    Node,
  }
}
const library = {
  connected: true,
  busy: false,
  libraryRevision: 1,
  magnets: [
    {
      id: '1',
      name: 'Series',
      ready: true,
      files: [{ id: '1:0', name: 'Episode', path: 'Season/Episode.mkv', size: 42 }],
    },
  ],
}

it('renders videos without torrent names below paths and preserves rows across busy changes', () => {
  const h = harness()
  h.receive(library)
  const row = h.nodes.get('magnets')!.children[0]
  const button = row.children[1]
  assert.equal(row.tag, 'article')
  const [heading, metadata, path] = row.children[0].children
  assert.equal(heading.tag, 'h2')
  assert.equal(heading.textContent, 'Episode')
  assert.equal(metadata.textContent, '0.0\u00a0MiB')
  assert.equal(path.textContent, 'Season/Episode.mkv')
  assert.equal(row.children[0].children.length, 3)
  button.listeners.click()
  assert.deepEqual(h.messages.at(-1)!, ['play', '1:0'])
  h.receive({ ...library, busy: true })
  assert.equal(h.nodes.get('magnets')!.children[0], row)
  assert.equal(button.disabled, true)
  h.receive(library)
  assert.equal(button.disabled, false)
})
it('shows matching paths directly and updates empty states when busy changes', () => {
  const h = harness()
  h.receive(library)
  h.nodes.get('search')!.value = 'season'
  h.nodes.get('search')!.listeners.input()
  assert.equal(h.nodes.get('magnets')!.children.length, 1)
  assert.equal(
    h.nodes.get('magnets')!.children[0].children[0].children[2].textContent,
    'Season/Episode.mkv'
  )
  h.receive({ connected: true, busy: true, libraryRevision: 3, magnets: [] })
  const empty = h.nodes.get('magnets')!.children[0]
  assert.equal(empty.hidden, true)
  assert.equal(h.nodes.get('count')!.hidden, true)
  h.receive({ connected: true, busy: false, libraryRevision: 3, magnets: [] })
  assert.equal(h.nodes.get('magnets')!.children[0], empty)
  assert.equal(empty.hidden, false)
  assert.equal(h.nodes.get('count')!.hidden, false)
})

it('follows the plugin theme and switches immediately', () => {
  const h = harness()
  h.receive({ ...library, theme: 'dark' })
  assert.equal(h.nodes.get('theme')!.value, 'dark')
  h.nodes.get('theme')!.value = 'light'
  h.nodes.get('theme')!.listeners.change()
  assert.deepEqual(h.messages.at(-1)!, ['theme', 'light'])
  h.receive({ ...library, theme: 'system' })
  assert.equal(h.nodes.get('theme')!.value, 'system')
})

it('keeps the settings disclosure stable across updates and surfaces TMDB feedback when closed', () => {
  const h = harness()
  const settings = new h.Node('section')
  settings.hidden = true
  h.nodes.set('settings', settings)
  const toggle = h.nodes.get('settings-toggle')!
  toggle.listeners.click()
  h.receive(library)
  assert.equal(settings.hidden, false)
  assert.equal(toggle.attributes['aria-expanded'], 'true')
  toggle.listeners.click()
  h.receive({ ...library, tmdbMessage: 'Unable to save the TMDB API key.' })
  assert.equal(settings.hidden, true)
  assert.equal(toggle.attributes['aria-expanded'], 'false')
  assert.equal(h.nodes.get('tmdb-status')!.textContent, 'Unable to save the TMDB API key.')
})

it('ignores accents and combines search words across magnet names and file metadata', () => {
  const h = harness()
  h.receive({
    ...library,
    magnets: [
      {
        ...library.magnets[0],
        name: 'Cinéma',
        files: [
          {
            id: '1:0',
            name: 'Amélie.2001.mkv',
            path: 'Films/Amélie.2001.mkv',
            metadata: { title: 'Amélie', year: 2001, resolution: '1080P' },
          },
          { id: '1:1', name: 'Autre.mkv', path: 'Films/Autre.mkv' },
        ],
      },
    ],
  })
  h.nodes.get('search')!.value = '  CINEMA amelie 1080p '
  h.nodes.get('search')!.listeners.input()
  assert.equal(h.nodes.get('magnets')!.children.length, 1)
  const row = h.nodes.get('magnets')!.children[0]
  assert.equal(row.children[0].children[0].textContent, 'Amélie')
  assert.equal(row.children[0].children[1].textContent, '2001 · 1080P · Unknown size')
})

it('clears the submitted TMDB key and loads posters lazily with a failure fallback', () => {
  const h = harness()
  h.nodes.set('tmdb-key', new h.Node('input'))
  h.nodes.get('tmdb-key')!.value = 'key'
  h.nodes.get('tmdb-save')!.listeners.click()
  assert.deepEqual(h.messages.at(-1)!, ['tmdb-key', 'key'])
  assert.equal(h.nodes.get('tmdb-key')!.value, '')
  h.receive({
    ...library,
    tmdbConfigured: true,
    magnets: [
      {
        ...library.magnets[0],
        files: [
          { ...library.magnets[0].files[0], poster: 'https://image.tmdb.org/t/p/w185/poster.jpg' },
        ],
      },
    ],
  })
  const slot = h.nodes.get('magnets')!.children[0].children[2]
  const placeholder = slot.children[0]
  const poster = slot.children[1]
  assert.equal(placeholder.textContent, 'Loading poster…')
  poster.listeners.load()
  assert.equal(placeholder.hidden, true)
  assert.equal(poster.tag, 'img')
  assert.equal(poster.loading, 'lazy')
  poster.listeners.error()
  assert.equal(poster.hidden, true)
  assert.equal(placeholder.hidden, false)
  assert.equal(placeholder.textContent, 'No poster')
})

it('requests cached image bytes when a poster becomes visible and when it is enlarged', () => {
  const h = harness(true)
  const url = 'https://image.tmdb.org/t/p/w185/poster.jpg'
  const source = 'data:image/jpeg;base64,/9gA/9k='
  h.receive({
    ...library,
    tmdbConfigured: true,
    tmdbImageCache: true,
    magnets: [{ ...library.magnets[0], files: [{ ...library.magnets[0].files[0], poster: url }] }],
  })
  const [, poster, enlarge] = h.nodes.get('magnets')!.children[0].children[2].children
  assert.equal(poster.src, '')
  assert.equal(
    h.messages.some(([name]) => name === 'tmdb-image'),
    false
  )
  h.showImages()
  assert.deepEqual(h.messages.at(-1), ['tmdb-image', url])
  h.receiveImage({ url, source })
  assert.equal(poster.src, source)
  poster.listeners.load()
  enlarge.listeners.click()
  const large = url.replace('/w185/', '/w780/')
  assert.deepEqual(h.messages.at(-1), ['tmdb-image', large])
  h.receiveImage({ url: large, source: null })
  assert.equal(h.nodes.get('preview-image')!.src, large)
})

it('keeps placeholders for missing movie and episode posters with or without TMDB', () => {
  for (const tmdbConfigured of [false, true]) {
    for (const metadata of [{ title: 'Movie' }, { title: 'Series', season: 3, episode: 1 }]) {
      const h = harness()
      h.receive({
        ...library,
        tmdbConfigured,
        magnets: [{ ...library.magnets[0], files: [{ ...library.magnets[0].files[0], metadata }] }],
      })
      const slot = h.nodes.get('magnets')!.children[0].children[2]
      assert.equal(slot.className, 'poster-slot')
      assert.equal(slot.children.length, 1)
      assert.equal(slot.children[0].textContent, 'No poster')
    }
  }
})

it('shows a placeholder during poster lookup and preserves unavailable magnet status and layout', () => {
  const h = harness()
  h.receive({
    ...library,
    tmdbConfigured: true,
    magnets: [
      { ...library.magnets[0], files: [{ ...library.magnets[0].files[0], posterPending: true }] },
    ],
  })
  const slot = h.nodes.get('magnets')!.children[0].children[2]
  assert.equal(slot.children[0].textContent, 'Loading poster…')
  h.receive({
    ...library,
    libraryRevision: 2,
    magnets: [{ id: '2', name: 'Pending torrent', ready: false, status: 'Downloading', files: [] }],
  })
  const notice = h.nodes.get('magnets')!.children[0]
  assert.equal(notice.tag, 'section')
  assert.equal(notice.children[0].textContent, 'Pending torrent')
  assert.equal(notice.children[1].textContent, 'Downloading')
})

it('targets the individual video for deletion and follows the busy state', () => {
  const h = harness()
  h.receive(library)
  const row = h.nodes.get('magnets')!.children[0]
  const button = row.children.at(-1)!
  assert.equal(button.textContent, 'Delete')
  button.listeners.click()
  assert.deepEqual(h.messages.at(-1)!, ['delete-media', '1:0'])
  h.receive({ ...library, busy: true })
  assert.equal(button.disabled, true)
  h.receive(library)
  assert.equal(button.disabled, false)
})

it('keeps other magnets usable during deletion and preserves their rows and posters', () => {
  const h = harness()
  const first = library.magnets[0]
  const second = {
    id: '2',
    name: 'Movie',
    ready: true,
    files: [
      {
        id: '2:0',
        name: 'Movie',
        path: 'Movie.mkv',
        poster: 'https://image.tmdb.org/t/p/w185/movie.jpg',
      },
    ],
  }
  h.receive({ ...library, magnets: [first, second] })
  const container = h.nodes.get('magnets')!
  const original = container.children[1]
  const poster = original.children[2].children[1]
  h.receive({ ...library, magnets: [first, second], deleting: ['1:0'], deletingMagnets: ['1'] })
  assert.equal(container.children[0].children.at(-1)!.textContent, 'Deleting…')
  assert.equal(original.children[1].disabled, false)
  assert.equal(original.children.at(-1)!.disabled, false)
  h.receive({ ...library, libraryRevision: 2, magnets: [second] })
  assert.equal(container.children.length, 1)
  assert.equal(container.children[0], original)
  assert.equal(original.children[2].children[1], poster)
  assert.equal(h.nodes.get('count')!.textContent, '1 magnet · 1 video')
})
it('updates the empty state after deleting the only search result without losing other files', () => {
  const h = harness()
  const magnet = {
    ...library.magnets[0],
    files: [library.magnets[0].files[0], { id: '1:1', name: 'Movie', path: 'Movie.mkv' }],
  }
  h.nodes.get('search')!.value = 'episode'
  h.receive({ ...library, magnets: [magnet] })
  h.receive({ ...library, libraryRevision: 2, magnets: [{ ...magnet, files: [magnet.files[1]] }] })
  assert.equal(h.nodes.get('magnets')!.children[0].textContent, 'No results.')
  assert.equal(h.nodes.get('count')!.textContent, '0 of 1 magnet · 1 video in library')
})

it('renders searchable TMDB titles and episode names', () => {
  const h = harness()
  const state = {
    ...library,
    magnets: [
      {
        ...library.magnets[0],
        files: [
          {
            ...library.magnets[0].files[0],
            metadata: { title: 'show', season: 3, episode: 7 },
            tmdbTitle: 'La Série',
            episodeTitle: 'Le retour',
          },
        ],
      },
    ],
  }
  h.receive(state)
  const info = h.nodes.get('magnets')!.children[0].children[0]
  assert.equal(info.children[0].textContent, 'La Série — Le retour')
  assert.equal(info.children[1].textContent, 'S03E07 · 0.0\u00a0MiB')
  h.nodes.get('search')!.value = 'série retour'
  h.nodes.get('search')!.listeners.input()
  assert.equal(h.nodes.get('magnets')!.children.length, 1)
})

it('renders season-only metadata without an undefined episode number', () => {
  const h = harness()
  h.receive({
    ...library,
    magnets: [
      {
        ...library.magnets[0],
        files: [
          {
            ...library.magnets[0].files[0],
            metadata: { title: 'Show', season: 2 },
          },
        ],
      },
    ],
  })
  const info = h.nodes.get('magnets')!.children[0].children[0]
  assert.equal(info.children[1].textContent, 'S02 · 0.0\u00a0MiB')
})

it('groups episodes across magnets and sorts them by season and episode', () => {
  const h = harness()
  const poster = 'https://image.tmdb.org/t/p/w185/series.jpg'
  const first = {
    id: '1:0',
    path: 'Series.S02E10.mkv',
    metadata: { title: 'Série', year: 2023, season: 2, episode: 10 },
  }
  const second = {
    id: '2:0',
    path: 'Series.S01E02.mkv',
    metadata: { title: 'sErie', year: 2023, season: 1, episode: 2 },
    episodeTitle: 'The return',
    episodeImage: 'https://image.tmdb.org/t/p/w185/episode.jpg',
    tmdbTitle: 'La Série',
    poster,
  }
  const third = {
    id: '2:1',
    path: 'Series.S02E02.mkv',
    metadata: { title: 'Serie', year: 2023, season: 2, episode: 2 },
  }
  const alternate = { ...third, id: '2:2', path: 'Series.S02E02.720p.mkv' }
  const movie = { id: '3:0', path: 'Series.mkv', metadata: { title: 'Série', year: 2023 } }
  const remake = { ...first, id: '4:0', metadata: { ...first.metadata, year: 2025 } }
  h.receive({
    ...library,
    magnets: [
      { ...library.magnets[0], files: [first] },
      { id: '3', name: 'Movie', ready: true, files: [movie] },
      { id: '2', name: 'Pack', ready: true, files: [second, third, alternate] },
      { id: '4', name: 'Remake', ready: true, files: [remake] },
    ],
  })
  const [group, movieRow, remakeRow] = h.nodes.get('magnets')!.children
  assert.equal(group.className, 'series')
  assert.equal(movieRow.className, 'file')
  assert.equal(remakeRow.className, 'file')
  const [header, episodes] = group.children
  const [slot, heading] = header.children
  const toggle = heading.children[0]
  const [title, count] = toggle.children[0].children
  assert.equal(slot.children[1].tag, 'img')
  assert.equal(title.textContent, 'La Série')
  assert.equal(count.textContent, '2023 · 3 episodes · 4 videos')
  assert.equal(toggle.attributes['aria-expanded'], 'false')
  assert.equal(episodes.hidden, true)
  toggle.listeners.click()
  assert.equal(toggle.attributes['aria-expanded'], 'true')
  assert.equal(episodes.hidden, false)
  const [seasonOne, seasonTwo] = episodes.children
  assert.deepEqual(
    episodes.children.map(season => season.children[0].children[0].textContent),
    ['Season 1', 'Season 2']
  )
  assert.equal(seasonOne.tag, 'details')
  assert.equal(seasonOne.open, false)
  assert.equal(seasonTwo.open, false)
  const rows = [...seasonOne.children[1].children, ...seasonTwo.children[1].children]
  assert.deepEqual(
    rows.map(row => row.children[0].children[2].textContent),
    [second.path, third.path, alternate.path, first.path]
  )
  assert.equal(rows[0].children[0].children[0].textContent, 'The return')
  assert.equal(rows[0].children[2].children[1].src, second.episodeImage)
  assert.ok(rows.slice(1).every(row => row.children.length === 3))
  rows[0].children[1].listeners.click()
  rows[1].children[2].listeners.click()
  assert.deepEqual(h.messages.slice(-2), [
    ['play', '2:0'],
    ['delete-media', '2:1'],
  ])
})

it('groups episodes with and without a year when the series has one known year', () => {
  const h = harness()
  const episode = (id: string, season: number, number: number, year?: number) => ({
    id,
    path: `Silo.${year ? `${year}.` : ''}S0${season}E0${number}.mkv`,
    metadata: { title: 'Silo', year, season, episode: number },
  })
  const magnet = {
    ...library.magnets[0],
    files: [episode('1:0', 2, 1), episode('1:1', 2, 2), episode('1:2', 3, 4, 2023)],
  }
  h.receive({ ...library, magnets: [magnet] })
  const container = h.nodes.get('magnets')!
  const [group] = container.children
  assert.equal(container.children.length, 1)
  assert.equal(group.className, 'series')
  assert.equal(group.children[1].children.length, 2)
  const search = h.nodes.get('search')!
  search.value = 'S02'
  search.listeners.input()
  assert.equal(container.children[0], group)
  assert.equal(group.children[1].children.length, 1)
  search.value = ''
  search.listeners.input()
  h.receive({
    ...library,
    libraryRevision: 2,
    magnets: [{ ...magnet, files: [...magnet.files, episode('1:3', 1, 1, 2025)] }],
  })
  assert.equal(container.children.length, 3)
  assert.equal(container.children[0].children[1].children.length, 1)
})

it('reveals matching episodes during search and keeps the library disclosure state', () => {
  const h = harness()
  const episode = (id: string, number: number, resolution: string) => ({
    id,
    path: `Series.S01E0${number}.${resolution}.mkv`,
    metadata: { title: 'Series', season: 1, episode: number, resolution },
  })
  const first = episode('1:0', 1, '1080P')
  const second = episode('1:1', 2, '1080P')
  const third = episode('1:2', 3, '720P')
  const magnets = [{ ...library.magnets[0], files: [first, second, third] }]
  h.receive({ ...library, magnets })
  const container = h.nodes.get('magnets')!
  const group = container.children[0]
  const [header, episodes] = group.children
  const toggle = header.children[1].children[0]
  const search = h.nodes.get('search')!
  search.value = '1080p'
  search.listeners.input()
  assert.equal(container.children[0], group)
  assert.equal(episodes.hidden, false)
  assert.equal(episodes.children.length, 1)
  const season = episodes.children[0]
  assert.equal(season.open, true)
  assert.equal(season.children[1].children.length, 2)
  toggle.listeners.click()
  h.receive({ ...library, libraryRevision: 2, magnets })
  assert.equal(episodes.hidden, true)
  search.value = ''
  search.listeners.input()
  assert.equal(season.open, false)
  search.value = '720p'
  search.listeners.input()
  assert.equal(container.children[0].className, 'file')
  search.value = ''
  search.listeners.input()
  const reopened = container.children[0]
  assert.equal(reopened.children[1].hidden, true)
  reopened.children[0].children[1].children[0].listeners.click()
  h.receive({
    ...library,
    libraryRevision: 3,
    magnets: [{ ...magnets[0], files: [first, second] }],
  })
  assert.equal(container.children[0], reopened)
  assert.equal(reopened.children[1].hidden, false)
  assert.equal(reopened.children[1].children[0].children[1].children.length, 2)
})
