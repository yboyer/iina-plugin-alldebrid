import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

import { it } from 'vitest'

import type { LibraryState } from '../src/types'

const require = createRequire(import.meta.url)
const { videos } = require('../dist/plugin/library.js')
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

type ResponseBody = Record<string, unknown>
interface RequestOptions {
  data: Record<string, string | number>
  headers: Record<string, string>
}
type Responder = (url: string, options: RequestOptions) => ResponseBody | Promise<ResponseBody>
type Timer = () => void | Promise<void>
type TestState = LibraryState & { message: string; tmdbMessage: string }

async function harness(
  key = 'secret',
  initialResponse: Responder = () => ({ magnets: [] }),
  storage: Record<string, unknown> = {},
  disk = new Map<string, string | Buffer>()
) {
  const handlers: Record<string, (value?: string) => void> = {}
  const calls: { url: string; options: RequestOptions }[] = []
  const opened: { url: string }[] = []
  const downloads: string[] = []
  const images: { url: string; source: string | null }[] = []
  const timers: (Timer | null)[] = []
  let lastState!: TestState
  let onMainThread = false
  let deferPlayback = false
  const playbackTimers: Timer[] = []
  let bootCalls: typeof calls = []
  let response: Responder = () => ({ magnets: [] })
  const request = async (url: string, options: RequestOptions) => {
    calls.push({ url, options })
    const body = await response(url, options)
    return {
      text: JSON.stringify(
        url.startsWith('https://api.themoviedb.org/') ? body : { status: 'success', data: body }
      ),
      statusCode: body?.httpStatus || 200,
    }
  }
  const context = {
    require: (name: string) => {
      throw new Error(`IINA entry must be self-contained: ${name}`)
    },
    setTimeout: (callback: Timer, delay: number) => {
      if (delay === 0) {
        const run = () => {
          onMainThread = true
          try {
            void callback()
          } finally {
            onMainThread = false
          }
        }
        if (deferPlayback) playbackTimers.push(run)
        else queueMicrotask(run)
        return 0
      }
      if (delay === 150) {
        void callback()
        return 0
      }
      timers.push(callback)
      return timers.length
    },
    clearTimeout: (id: number) => {
      timers[id - 1] = null
    },
    iina: {
      http: {
        get: request,
        post: request,
        download: async (url: string, path: string) => {
          downloads.push(url)
          disk.set(path, Buffer.from([0xff, 0xd8, 0x00, 0xff, 0xd9]))
        },
      },
      file: {
        exists: (path: string) => disk.has(path),
        read: (path: string) => String(disk.get(path)),
        write: (path: string, content: string) => disk.set(path, content),
        handle: (path: string) => ({
          read: (length: number) => Buffer.from(disk.get(path)!).subarray(0, length),
          close() {},
        }),
      },
      preferences: {
        get: (name: string) => storage[name],
        set: (name: string, value: unknown) => {
          storage[name] = value
        },
        sync() {},
      },
      menu: { item: (_name: string, fn: () => void) => fn, addItem() {} },
      standaloneWindow: {
        setProperty() {},
        setFrame() {},
        loadFile() {},
        open() {},
        onMessage: (name: string, fn: (value?: string) => void) => {
          handlers[name] = fn
        },
        postMessage: (name: string, value: TestState | (typeof images)[number]) => {
          if (name === 'tmdb-image') images.push(JSON.parse(JSON.stringify(value)))
          else lastState = JSON.parse(JSON.stringify(value))
        },
      },
      utils: { open() {} },
      global: {
        createPlayerInstance: (options: { url: string }): number | boolean => {
          // biome-ignore lint/suspicious/noMisplacedAssertion: Every simulated player creation must run on the main thread.
          assert.equal(
            onMainThread,
            true,
            'player windows must be created from the main-thread timer'
          )
          return opened.push(options)
        },
      },
    },
  }
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/plugin/global.js'), 'utf8'), context)
  if (key) {
    response = (url, options) => {
      if (url.endsWith('pin/get'))
        return { pin: 'ABCD', check: 'check', user_url: 'https://alldebrid.com/pin/?pin=ABCD' }
      if (url.endsWith('pin/check')) return { activated: true, apikey: key }
      return initialResponse(url, options)
    }
    handlers.connect()
    await tick()
    await timers.shift()!()
    await tick()
    bootCalls = calls.slice()
    calls.length = 0
  }
  return {
    handlers,
    calls,
    bootCalls,
    opened,
    downloads,
    images,
    timers,
    playbackTimers,
    deferPlayback: () => {
      deferPlayback = true
    },
    refusePlayback: () => {
      context.iina.global.createPlayerInstance = () => false
    },
    state: () => lastState,
    respond: (fn: Responder) => {
      response = fn
    },
  }
}
it('discovers videos recursively and excludes archives, audio and files without links', () => {
  assert.deepEqual(
    videos([
      {
        n: 'Season',
        e: [
          { n: 'Episode.MKV', s: 42, l: 'https://alldebrid.com/f/a' },
          { n: 'a.zip', l: 'x' },
          { n: 'b.mp3', l: 'x' },
          { n: 'c.mp4' },
        ],
      },
    ]),
    [
      {
        name: 'Episode.MKV',
        path: 'Season/Episode.MKV',
        size: 42,
        link: 'https://alldebrid.com/f/a',
      },
    ]
  )
})
it('loads all magnets, requests ready files and unlocks before playback', async () => {
  const h = await harness()
  h.respond(url => {
    if (url.endsWith('magnet/status'))
      return {
        magnets: [
          { id: 1, filename: 'Ready', statusCode: 4 },
          { id: 2, filename: 'Downloading', statusCode: 1 },
        ],
      }
    if (url.endsWith('magnet/files'))
      return { magnets: [{ id: '1', files: [{ n: 'film.mp4', l: 'https://alldebrid.com/f/a' }] }] }
    return { link: 'https://cdn.example/film.mp4' }
  })
  h.handlers.refresh()
  await tick()
  assert.equal(h.state().magnets.length, 2)
  assert.equal(h.calls.length, 2)
  assert.equal(h.calls[1].options.data['id[0]'], '1')
  assert.equal(h.calls[0].options.headers.Authorization, 'Bearer secret')
  assert.equal(Reflect.get(h.state().magnets[0].files[0], 'link'), undefined)
  h.handlers.play('1:0')
  await tick()
  assert.equal(h.opened[0].url, 'https://cdn.example/film.mp4')
  assert.equal(h.calls[2].options.data.link, 'https://alldebrid.com/f/a')
})
it('saves the key and refreshes the account after PIN authentication', async () => {
  const storage: Record<string, unknown> = {}
  const h = await harness('', undefined, storage)
  h.respond(url => {
    if (url.endsWith('pin/get'))
      return {
        pin: 'ABCD',
        check: 'check',
        expires_in: 600,
        user_url: 'https://alldebrid.com/pin/?pin=ABCD',
      }
    if (url.endsWith('pin/check')) return { activated: true, apikey: 'new-secret' }
    return { magnets: [] }
  })
  h.handlers.connect()
  await tick()
  assert.equal(h.state().pin!.code, 'ABCD')
  await h.timers.shift()!()
  await tick()
  assert.equal(h.calls.at(-1)!.options.headers.Authorization, 'Bearer new-secret')
  assert.equal(h.state().connected, true)
  assert.equal(h.state().pin, undefined)
  assert.equal(storage['alldebrid-api-key'], 'new-secret')
})
it('prevents an in-flight response from restoring the private library after disconnect', async () => {
  const h = await harness()
  let finish!: (body: ResponseBody) => void
  h.respond(
    () =>
      new Promise<ResponseBody>(resolve => {
        finish = resolve
      })
  )
  h.handlers.refresh()
  h.handlers.disconnect()
  finish({ magnets: [{ id: 1, filename: 'private', statusCode: 4 }] })
  await tick()
  assert.deepEqual(h.state().magnets, [])
  assert.equal(h.state().connected, false)
})
it('preserves other magnets and reports incomplete loading after partial file failures', async () => {
  const h = await harness()
  h.respond(url =>
    url.endsWith('magnet/status')
      ? {
          magnets: [
            { id: 1, statusCode: 4 },
            { id: 2, statusCode: 4 },
          ],
        }
      : {
          magnets: [
            { id: '1', error: { code: 'MAGNET_INVALID_ID' } },
            { id: '2', files: [{ n: 'ok.mkv', l: 'x' }] },
          ],
        }
  )
  h.handlers.refresh()
  await tick()
  assert.ok(h.state().magnets[0].error)
  assert.equal(h.state().magnets[1].files.length, 1)
  assert.match(h.state().message, /1 magnet/)
})
it('waits for delayed links to become ready before opening them', async () => {
  const h = await harness()
  h.respond(url => {
    if (url.endsWith('magnet/status')) return { magnets: [{ id: 1, statusCode: 4 }] }
    if (url.endsWith('magnet/files'))
      return { magnets: [{ id: '1', files: [{ n: 'film.mp4', l: 'x' }] }] }
    if (url.endsWith('link/unlock')) return { delayed: 123 }
    return { status: 2, link: 'https://cdn.example/ready.mp4' }
  })
  h.handlers.refresh()
  await tick()
  h.handlers.play('1:0')
  await tick()
  assert.equal(h.opened.length, 0)
  void h.timers.shift()!()
  await tick()
  assert.equal(h.opened[0].url, 'https://cdn.example/ready.mp4')
})

it('starts signed out when no AllDebrid key is saved', async () => {
  const h = await harness('')
  h.handlers.ready()
  assert.equal(h.state().connected, false)
  assert.equal(h.calls.length, 0)
})

it('restores the saved AllDebrid key after restart and clears it on sign-out', async () => {
  const storage: Record<string, unknown> = {}
  await harness('saved-secret', undefined, storage)
  const h = await harness('', undefined, storage)
  h.handlers.ready()
  await tick()
  assert.equal(h.state().connected, true)
  assert.equal(h.calls.length, 1)
  assert.ok(h.calls[0].url.endsWith('magnet/status'))
  assert.equal(h.calls[0].options.headers.Authorization, 'Bearer saved-secret')
  h.handlers.disconnect()
  assert.equal(storage['alldebrid-api-key'], '')
  assert.equal(h.state().connected, false)
  const restarted = await harness('', undefined, storage)
  restarted.handlers.ready()
  assert.equal(restarted.state().connected, false)
  assert.equal(restarted.calls.length, 0)
})

it('reports failure and releases the controls when player creation is refused', async () => {
  const h = await harness()
  h.respond(url => {
    if (url.endsWith('magnet/status')) return { magnets: [{ id: 1, statusCode: 4 }] }
    if (url.endsWith('magnet/files'))
      return { magnets: [{ id: '1', files: [{ n: 'film.mp4', l: 'x' }] }] }
    return { link: 'https://cdn.debrid.it/film.mp4' }
  })
  h.handlers.refresh()
  await tick()
  h.refusePlayback()
  h.handlers.play('1:0')
  await tick()
  assert.match(h.state().message, /could not open the playback link/)
  assert.equal(h.state().busy, false)
})

function libraryResponse(magnets: ResponseBody[]): Responder {
  return (url, options) => {
    if (url.endsWith('magnet/status')) return { magnets }
    if (url.endsWith('magnet/files'))
      return {
        magnets: Object.values(options.data).map(id => ({
          id,
          files: [{ n: 'film.mp4', l: `https://alldebrid.com/f/${id}` }],
        })),
      }
    return { link: 'https://cdn.example/film.mp4' }
  }
}
it('loads 817 ready magnets with two file requests using indexed form fields', async () => {
  const h = await harness()
  h.respond(
    libraryResponse(Array.from({ length: 817 }, (_, index) => ({ id: index + 1, statusCode: 4 })))
  )
  h.handlers.refresh()
  await tick()
  const requests = h.calls.filter(call => call.url.endsWith('magnet/files'))
  assert.equal(requests.length, 2)
  assert.equal(Object.keys(requests[0].options.data).length, 500)
  assert.equal(requests[0].options.data['id[499]'], '500')
  assert.equal(Object.keys(requests[1].options.data).length, 317)
  assert.equal(h.state().magnets.filter(magnet => magnet.files.length === 1).length, 817)
})
it('retains files and playback source links for unchanged magnets', async () => {
  const h = await harness()
  h.respond(libraryResponse([{ id: 1, statusCode: 4 }]))
  h.handlers.refresh()
  await tick()
  h.calls.length = 0
  h.handlers.refresh()
  await tick()
  assert.equal(h.calls.length, 1)
  assert.equal(h.state().magnets[0].files[0].name, 'film.mp4')
  h.handlers.play('1:0')
  await tick()
  assert.equal(h.calls.at(-1)!.options.data.link, 'https://alldebrid.com/f/1')
})
it('retries only failed batches on refresh', async () => {
  const h = await harness()
  const magnets = Array.from({ length: 501 }, (_, index) => ({ id: index + 1, statusCode: 4 }))
  const respond = libraryResponse(magnets)
  h.respond((url, options) => {
    if (url.endsWith('magnet/files') && options.data['id[0]'] === '1')
      throw new Error('Network failure')
    return respond(url, options)
  })
  h.handlers.refresh()
  await tick()
  assert.match(h.state().message, /500 magnet/)
  h.calls.length = 0
  h.respond(respond)
  h.handlers.refresh()
  await tick()
  assert.equal(h.calls.length, 2)
  assert.equal(Object.keys(h.calls[1].options.data).length, 500)
  assert.equal(
    h.state().magnets.every(magnet => magnet.files.length === 1 && !magnet.error),
    true
  )
})
it('ignores pending file responses after sign-out', async () => {
  const h = await harness()
  let finish!: (body: ResponseBody) => void
  h.respond(url =>
    url.endsWith('magnet/status')
      ? { magnets: [{ id: 1, statusCode: 4 }] }
      : new Promise<ResponseBody>(resolve => {
          finish = resolve
        })
  )
  h.handlers.refresh()
  await tick()
  h.handlers.disconnect()
  finish({ magnets: [{ id: 1, files: [{ n: 'private.mp4', l: 'x' }] }] })
  await tick()
  assert.deepEqual(h.state().magnets, [])
})

it('cancels playback queued for the main thread on disconnect', async () => {
  const h = await harness()
  h.respond(libraryResponse([{ id: 1, statusCode: 4 }]))
  h.handlers.refresh()
  await tick()
  h.deferPlayback()
  h.handlers.play('1:0')
  await tick()
  assert.equal(h.playbackTimers.length, 1)
  assert.equal(h.opened.length, 0)
  assert.equal(h.state().busy, true)
  h.handlers.disconnect()
  void h.playbackTimers.shift()!()
  await tick()
  assert.equal(h.opened.length, 0)
  assert.equal(h.state().connected, false)
  assert.equal(h.state().message, 'Signed out.')
  assert.equal(h.state().busy, false)
})

it('retries transient PIN polling failures and completes authentication', async () => {
  for (const failure of [
    new Error('Offline'),
    { statusCode: 503, text: 'Unavailable' },
    { statusCode: 429, text: '{}' },
  ]) {
    const h = await harness('')
    let checks = 0
    h.respond(url => {
      if (url.endsWith('pin/get'))
        return {
          pin: 'ABCD',
          check: 'check',
          expires_in: 600,
          user_url: 'https://alldebrid.com/pin/?pin=ABCD',
        }
      if (url.endsWith('pin/check')) {
        if (++checks === 1) throw failure
        return { activated: true, apikey: 'new-secret' }
      }
      return { magnets: [] }
    })
    h.handlers.connect()
    await tick()
    await h.timers[0]!()
    await tick()
    assert.equal(h.state().pin!.code, 'ABCD')
    assert.match(h.state().message, /Retrying/)
    await h.timers[1]!()
    await tick()
    assert.equal(h.state().connected, true)
    assert.equal(h.state().pin, undefined)
  }
})
it('stops PIN polling on definitive errors, expiry and sign-out', async () => {
  for (const scenario of ['invalid', 'expired', 'disconnect']) {
    const h = await harness('')
    h.respond(url => {
      if (url.endsWith('pin/get'))
        return {
          pin: 'ABCD',
          check: 'check',
          expires_in: scenario === 'expired' ? -1 : 600,
          user_url: 'https://alldebrid.com/pin/?pin=ABCD',
        }
      if (scenario === 'invalid')
        // biome-ignore lint/style/useThrowOnlyError: IINA rejects HTTP requests with plain response objects.
        throw {
          statusCode: 400,
          text: JSON.stringify({ status: 'error', error: { code: 'PIN_INVALID' } }),
        }
      throw new Error('Offline')
    })
    h.handlers.connect()
    await tick()
    await h.timers[0]!()
    await tick()
    assert.equal(h.timers.length, scenario === 'disconnect' ? 2 : 1)
    const calls = h.calls.length
    if (scenario === 'disconnect') {
      const retry = h.timers[1]!
      h.handlers.disconnect()
      await retry()
      await tick()
    }
    assert.equal(h.calls.length, calls)
    assert.equal(h.state().pin, undefined)
    assert.equal(h.state().connected, false)
  }
})

it('preserves the theme preference across restart and sign-out and rejects invalid values', async () => {
  const storage: Record<string, unknown> = {}
  const h = await harness('', undefined, storage)
  h.handlers.ready()
  assert.equal(h.state().theme, 'system')
  h.handlers.theme('dark')
  assert.equal(storage['library-theme'], 'dark')
  h.handlers.disconnect()
  assert.equal(h.state().theme, 'dark')
  h.handlers.theme('invalid')
  assert.equal(storage['library-theme'], 'dark')
  const reopened = await harness('', undefined, storage)
  reopened.handlers.ready()
  assert.equal(reopened.state().theme, 'dark')
  reopened.handlers.theme('light')
  assert.equal(reopened.state().theme, 'light')
  reopened.handlers.theme('system')
  assert.equal(storage['library-theme'], 'system')
})

it('merges incremental status changes, preserves files and applies deletions and fullsync replacements', async () => {
  const h = await harness('secret', (url, options) =>
    url.endsWith('magnet/status')
      ? {
          fullsync: true,
          counter: 1,
          magnets: [
            { id: 1, filename: 'Film', statusCode: 4 },
            { id: 2, filename: 'Pending', statusCode: 1 },
          ],
        }
      : libraryResponse([])(url, options)
  )
  const session = h.bootCalls.find(call => call.url.endsWith('magnet/status'))!.options.data.session
  h.respond((url, options) =>
    url.endsWith('magnet/status')
      ? { counter: 2, magnets: [{ id: 2, downloaded: 42 }] }
      : libraryResponse([])(url, options)
  )
  h.handlers.refresh()
  await tick()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].options.data.session, session)
  assert.equal(h.calls[0].options.data.counter, 1)
  assert.equal(h.state().magnets[0].files.length, 1)
  assert.equal(h.state().magnets[1].name, 'Pending')
  h.respond((url, options) =>
    url.endsWith('magnet/status')
      ? { counter: 3, magnets: [{ id: 2, deleted: true }] }
      : libraryResponse([])(url, options)
  )
  h.handlers.refresh()
  await tick()
  assert.equal(h.state().magnets.length, 1)
  h.respond(() => ({ fullsync: true, counter: 1, magnets: [] }))
  h.handlers.refresh()
  await tick()
  assert.deepEqual(h.state().magnets, [])
})

it('identifies movies and episodes from filenames while preserving unknown titles', () => {
  const { metadata } = require('../dist/plugin/library.js')
  assert.deepEqual(metadata('Amélie.2001.1080p.MULTI.x265.BluRay.mkv'), {
    year: 2001,
    resolution: '1080P',
    language: 'MULTI',
    codec: 'X265',
    source: 'BLURAY',
    title: 'Amélie',
  })
  assert.deepEqual(metadata('Série.S02E03.720p.VOSTFR.WEB-DL.mp4'), {
    season: 2,
    episode: 3,
    resolution: '720P',
    language: 'VOSTFR',
    source: 'WEB-DL',
    title: 'Série',
  })
  assert.equal(metadata('Show.2x12.mkv').episode, 12)
  assert.equal(metadata('Un titre inconnu.mkv').title, 'Un titre inconnu')
})

it('updates the cache for file changes, readiness, deletion and full snapshots', async () => {
  const h = await harness()
  let magnets: ResponseBody[] = [{ id: 1, filename: 'Film', statusCode: 4, size: 10 }]
  h.respond((url, options) => libraryResponse(magnets)(url, options))
  const refresh = async (expected: number) => {
    h.calls.length = 0
    h.handlers.refresh()
    await tick()
    assert.equal(h.calls.filter(call => call.url.endsWith('magnet/files')).length, expected)
  }
  await refresh(1)
  magnets = [{ ...magnets[0], downloaded: 10, downloadSpeed: 0 }]
  await refresh(0)
  magnets = [{ ...magnets[0], size: 20 }]
  await refresh(1)
  magnets = [{ ...magnets[0], statusCode: 1 }]
  await refresh(0)
  assert.equal(h.state().magnets[0].files.length, 0)
  h.handlers.play('1:0')
  await tick()
  assert.match(h.state().message, /File not found/)
  magnets = [{ ...magnets[0], statusCode: 4 }]
  await refresh(1)
  await refresh(0)
  magnets = []
  await refresh(0)
  magnets = [{ id: 1, statusCode: 4 }]
  await refresh(1)
  h.handlers.disconnect()
  assert.equal(h.state().magnets.length, 0)
})

const tmdbLibrary = (url: string) =>
  url.endsWith('magnet/status')
    ? { magnets: [{ id: 1, filename: 'Movies', statusCode: 4 }] }
    : {
        magnets: [
          {
            id: 1,
            files: [
              { n: 'Amélie.2001.mkv', l: 'a' },
              { n: 'Amélie.2001.1080p.mkv', l: 'b' },
              { n: 'Show.S01E01.mkv', l: 'c' },
            ],
          },
        ],
      }

it('restores TMDB results and image bytes across plugin restarts', async () => {
  const storage = { 'tmdb-api-key': 'key' }
  const disk = new Map<string, string | Buffer>()
  const poster = 'https://image.tmdb.org/t/p/w185/poster.jpg'
  const episode = 'https://image.tmdb.org/t/p/original/episode.jpg'
  const first = await harness(
    'secret',
    url => {
      if (url.includes('/search/movie')) return { results: [{ poster_path: '/poster.jpg' }] }
      if (url.includes('/search/tv')) return { results: [{ id: 42, name: 'Série' }] }
      if (url.includes('/season/')) return { name: 'Pilote', still_path: '/episode.jpg' }
      return tmdbLibrary(url)
    },
    storage,
    disk
  )
  first.handlers['tmdb-image'](poster)
  first.handlers['tmdb-image'](episode)
  await tick()
  assert.deepEqual(first.downloads, [poster, episode])

  const restarted = await harness('secret', tmdbLibrary, storage, disk)
  assert.equal(
    restarted.bootCalls.some(call => call.url.includes('api.themoviedb.org')),
    false
  )
  assert.equal(restarted.state().magnets[0].files[0].poster, poster)
  assert.equal(restarted.state().magnets[0].files[2].episodeTitle, 'Pilote')
  assert.equal(restarted.state().magnets[0].files[2].posterPending, false)
  restarted.handlers['tmdb-image'](poster)
  restarted.handlers['tmdb-image'](episode)
  restarted.handlers['tmdb-image']('https://image.tmdb.org/t/p/w185/../../poster.jpg')
  await tick()
  assert.deepEqual(restarted.downloads, [])
  assert.deepEqual(restarted.images, [
    { url: poster, source: 'data:image/jpeg;base64,/9gA/9k=' },
    { url: episode, source: 'data:image/jpeg;base64,/9gA/9k=' },
  ])
})

it('saves completed TMDB results while another lookup is still pending', async () => {
  const storage = { 'tmdb-api-key': 'key' }
  const disk = new Map<string, string | Buffer>()
  let finishSeriesLookup!: (body: ResponseBody) => void
  const pendingSeries = new Promise<ResponseBody>(resolve => {
    finishSeriesLookup = resolve
  })
  await harness(
    'secret',
    url => {
      if (url.includes('/search/movie'))
        return { results: [{ title: 'Amélie', poster_path: '/poster.jpg' }] }
      if (url.includes('/search/tv')) return pendingSeries
      return tmdbLibrary(url)
    },
    storage,
    disk
  )

  try {
    const restarted = await harness(
      'secret',
      url => {
        if (url.includes('/search/tv')) return { results: [] }
        return tmdbLibrary(url)
      },
      storage,
      disk
    )
    assert.equal(
      restarted.bootCalls.some(call => call.url.includes('/search/movie')),
      false
    )
    assert.equal(restarted.state().magnets[0].files[0].tmdbTitle, 'Amélie')
  } finally {
    finishSeriesLookup({ results: [] })
  }
})

it('stores the TMDB key, searches by title and year, caches duplicates and enriches episodes', async () => {
  const storage: Record<string, unknown> = {}
  const h = await harness('secret', tmdbLibrary, storage)
  h.respond(url => {
    if (url.includes('/search/tv'))
      return { results: [{ id: 42, name: 'Série officielle', poster_path: '/series.jpg' }] }
    if (url.includes('/season/')) return { name: 'Le commencement', still_path: '/episode.jpg' }
    if (url.includes('/search/movie'))
      return {
        results: [{ title: 'Le Fabuleux Destin d’Amélie Poulain', poster_path: '/poster.jpg' }],
      }
    return tmdbLibrary(url)
  })
  h.handlers['tmdb-key'](' tmdb-secret ')
  await tick()
  assert.equal(storage['tmdb-api-key'], 'tmdb-secret')
  assert.equal(h.state().tmdbConfigured, true)
  const calls = h.calls.filter(call => call.url.includes('/search/movie'))
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /query=Am%C3%A9lie/)
  assert.match(calls[0].url, /primary_release_year=2001/)
  assert.equal(calls[0].options.headers, undefined)
  assert.equal(h.state().magnets[0].files[0].poster, 'https://image.tmdb.org/t/p/w185/poster.jpg')
  assert.equal(h.state().magnets[0].files[1].poster, h.state().magnets[0].files[0].poster)
  assert.equal(h.state().magnets[0].files[0].tmdbTitle, 'Le Fabuleux Destin d’Amélie Poulain')
  assert.equal(h.state().magnets[0].files[2].poster, 'https://image.tmdb.org/t/p/w185/series.jpg')
  assert.equal(h.state().magnets[0].files[2].tmdbTitle, 'Série officielle')
  assert.equal(h.state().magnets[0].files[2].episodeTitle, 'Le commencement')
  assert.equal(
    h.state().magnets[0].files[2].episodeImage,
    'https://image.tmdb.org/t/p/w185/episode.jpg'
  )
  assert.equal(h.calls.filter(call => call.url.includes('/search/tv')).length, 1)
  assert.match(
    h.calls.find(call => call.url.includes('/season/'))!.url,
    /tv\/42\/season\/1\/episode\/1\?/
  )
  assert.equal(JSON.stringify(h.state()).includes('tmdb-secret'), false)
  h.handlers.refresh()
  await tick()
  assert.equal(h.calls.filter(call => call.url.includes('/search/movie')).length, 1)
  h.handlers['tmdb-key']('')
  await tick()
  assert.equal(h.state().tmdbConfigured, false)
  assert.equal(h.state().magnets[0].files[0].poster, null)
  assert.equal(h.state().magnets[0].files[0].tmdbTitle, undefined)
  assert.equal(h.state().magnets[0].files[2].episodeTitle, undefined)
  assert.equal(h.state().magnets[0].files[2].episodeImage, undefined)
})
it('retries TMDB failures on refresh, caches missing posters and keeps playback available', async () => {
  const h = await harness('secret', tmdbLibrary)
  h.respond(url => {
    if (url.includes('/search/movie')) throw new Error('Offline')
    return url.endsWith('link/unlock')
      ? { link: 'https://cdn.example/movie.mkv' }
      : tmdbLibrary(url)
  })
  h.handlers['tmdb-key']('key')
  await tick()
  assert.match(h.state().tmdbMessage, /Unable to load TMDB/)
  assert.equal(h.state().magnets[0].files[0].posterPending, false)
  h.handlers.play('1:0')
  await tick()
  assert.equal(h.opened.length, 1)
  h.respond(url => (url.includes('/search/') ? { results: [] } : tmdbLibrary(url)))
  h.handlers.refresh()
  await tick()
  assert.equal(h.state().tmdbMessage, '')
  assert.equal(h.state().magnets[0].files[0].poster, null)
  const count = h.calls.length
  h.handlers.refresh()
  await tick()
  assert.equal(h.calls.slice(count).filter(call => call.url.includes('/search/movie')).length, 0)
})
it('shares TMDB series results and retries episode failures without losing the series poster', async () => {
  const seriesLibrary = (url: string) =>
    url.endsWith('magnet/status')
      ? { magnets: [{ id: 1, filename: 'Series', statusCode: 4 }] }
      : {
          magnets: [
            {
              id: 1,
              files: [
                { n: 'Show.S03E07.mkv', l: 'a' },
                { n: 'Show.S03E08.mkv', l: 'b' },
                { n: 'Show.S03E07.1080p.mkv', l: 'c' },
              ],
            },
          ],
        }
  const h = await harness('secret', seriesLibrary)
  let offline = true
  h.respond(url => {
    if (url.includes('/search/tv'))
      return { results: [{ id: 42, name: 'La Série', poster_path: '/series.jpg' }] }
    if (url.includes('/episode/7')) {
      if (offline) throw new Error('Offline')
      return { name: 'Le retour' }
    }
    if (url.includes('/episode/8'))
      return Promise.reject({ statusCode: 404, text: '{"success":false}' })
    return seriesLibrary(url)
  })
  h.handlers['tmdb-key']('key')
  await tick()
  assert.match(h.state().tmdbMessage, /Unable to load TMDB/)
  assert.equal(h.state().magnets[0].files[0].tmdbTitle, 'La Série')
  assert.equal(h.state().magnets[0].files[0].poster, 'https://image.tmdb.org/t/p/w185/series.jpg')
  assert.equal(h.state().magnets[0].files[1].episodeTitle, undefined)
  offline = false
  h.handlers.refresh()
  await tick()
  assert.equal(h.state().tmdbMessage, '')
  assert.equal(h.state().magnets[0].files[0].episodeTitle, 'Le retour')
  assert.equal(h.state().magnets[0].files[2].episodeTitle, 'Le retour')
  assert.equal(h.calls.filter(call => call.url.includes('/search/tv')).length, 1)
  assert.equal(h.calls.filter(call => call.url.includes('/episode/8')).length, 1)
  const count = h.calls.length
  h.handlers.refresh()
  await tick()
  assert.equal(h.calls.slice(count).filter(call => call.url.includes('themoviedb')).length, 0)
})
it('uses the first TMDB movie title even without a poster', async () => {
  const h = await harness('secret', tmdbLibrary)
  h.respond(url =>
    url.includes('/search/')
      ? {
          results: [
            { title: 'Titre officiel', poster_path: null },
            { title: 'Autre film', poster_path: '/wrong.jpg' },
          ],
        }
      : tmdbLibrary(url)
  )
  h.handlers['tmdb-key']('key')
  await tick()
  assert.equal(h.state().magnets[0].files[0].tmdbTitle, 'Titre officiel')
  assert.equal(h.state().magnets[0].files[0].poster, null)
})
it('ignores pending TMDB responses after sign-out and key replacement', async () => {
  for (const action of ['disconnect', 'replace']) {
    const h = await harness('secret', tmdbLibrary)
    let resolve!: (body: ResponseBody) => void
    h.respond(
      () =>
        new Promise<ResponseBody>(done => {
          resolve = done
        })
    )
    h.handlers['tmdb-key']('old-key')
    await tick()
    assert.equal(h.state().magnets[0].files[0].posterPending, true)
    if (action === 'disconnect') h.handlers.disconnect()
    else h.handlers['tmdb-key']('')
    resolve({ results: [{ poster_path: '/stale.jpg' }] })
    await tick()
    assert.equal(JSON.stringify(h.state()).includes('stale.jpg'), false)
    assert.equal(h.state().magnets.length, action === 'disconnect' ? 0 : 1)
  }
})

const deletionLibrary = (url: string) =>
  url.endsWith('magnet/status')
    ? { magnets: [{ id: 1, filename: 'Two videos', statusCode: 4 }] }
    : {
        magnets: [
          {
            id: 1,
            files: [
              { n: 'one.mkv', l: 'a' },
              { n: 'two.mkv', l: 'b' },
            ],
          },
        ],
      }
it('preserves media deletion across refresh and restart and deletes the magnet only for the last video', async () => {
  const storage: Record<string, unknown> = {}
  const h = await harness('secret', deletionLibrary, storage)
  h.respond(deletionLibrary)
  h.handlers['delete-media']('1:0')
  await tick()
  assert.equal(h.calls.length, 0)
  assert.deepEqual(
    h.state().magnets[0].files.map(file => file.id),
    ['1:1']
  )
  h.handlers.refresh()
  await tick()
  assert.deepEqual(
    h.state().magnets[0].files.map(file => file.id),
    ['1:1']
  )
  const restarted = await harness('secret', deletionLibrary, storage)
  assert.deepEqual(
    restarted.state().magnets[0].files.map(file => file.id),
    ['1:1']
  )
  restarted.respond(() => ({}))
  restarted.handlers['delete-media']('1:1')
  await tick()
  assert.equal(restarted.calls.length, 1)
  assert.match(restarted.calls[0].url, /v4\/magnet\/delete$/)
  assert.equal(restarted.calls[0].options.data.id, '1')
  assert.deepEqual(restarted.state().magnets, [])
  restarted.respond(() => ({ magnets: [], counter: 1 }))
  restarted.handlers.refresh()
  await tick()
  assert.deepEqual(restarted.state().magnets, [])
})
it('preserves the video when last-media deletion fails and ignores pending deletion after disconnect', async () => {
  const h = await harness('secret', deletionLibrary)
  h.handlers['delete-media']('1:0')
  await tick()
  h.respond(() => {
    throw new Error('Offline')
  })
  h.handlers['delete-media']('1:1')
  await tick()
  assert.equal(h.state().magnets[0].files[0].id, '1:1')
  assert.equal(h.state().busy, false)
  assert.match(h.state().message, /Unable to connect/)
  let finish!: (body: ResponseBody) => void
  h.respond(
    () =>
      new Promise<ResponseBody>(resolve => {
        finish = resolve
      })
  )
  h.handlers['delete-media']('1:1')
  await tick()
  h.handlers.disconnect()
  finish({})
  await tick()
  assert.deepEqual(h.state().magnets, [])
  assert.equal(h.state().message, 'Signed out.')
})

it('scopes pending deletion to a magnet, rejects duplicates and allows other playback', async () => {
  const listing = (url: string) =>
    url.endsWith('magnet/status')
      ? {
          magnets: [
            { id: 1, statusCode: 4 },
            { id: 2, statusCode: 4 },
          ],
        }
      : {
          magnets: [
            { id: 1, files: [{ n: 'one.mkv', l: 'a' }] },
            { id: 2, files: [{ n: 'two.mkv', l: 'b' }] },
          ],
        }
  const h = await harness('secret', listing)
  let finish!: (body: ResponseBody) => void
  h.respond(url =>
    url.endsWith('magnet/delete')
      ? new Promise<ResponseBody>(resolve => {
          finish = resolve
        })
      : { link: 'https://cdn.example/two.mkv' }
  )
  h.handlers['delete-media']('1:0')
  await tick()
  assert.equal(h.state().busy, false)
  assert.deepEqual(h.state().deleting, ['1:0'])
  h.handlers['delete-media']('1:0')
  h.handlers.refresh()
  await tick()
  assert.equal(h.calls.length, 1)
  h.handlers.play('2:0')
  await tick()
  assert.equal(h.opened.length, 1)
  finish({})
  await tick()
  assert.deepEqual(h.state().deleting, [])
  assert.deepEqual(
    h.state().magnets.map(magnet => magnet.id),
    ['2']
  )
})
it('keeps remaining poster results after deletion without restarting TMDB lookups', async () => {
  const h = await harness('secret', tmdbLibrary)
  h.respond(url =>
    url.includes('/search/movie') ? { results: [{ poster_path: '/movie.jpg' }] } : tmdbLibrary(url)
  )
  h.handlers['tmdb-key']('key')
  await tick()
  const poster = h.state().magnets[0].files[1].poster
  const before = h.calls.length
  h.handlers['delete-media']('1:0')
  await tick()
  assert.equal(h.calls.length, before)
  assert.equal(h.state().magnets[0].files[0].poster, poster)
})
