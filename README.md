# AllDebrid for IINA

Browse the videos in your AllDebrid library and play them in IINA on macOS.

![AllDebrid library in IINA](.github/alldebrid-library.png)

## Install

You need IINA 1.4.0 or later with plugins enabled.

1. [Download alldebrid.iinaplgz](https://github.com/yboyer/iina-plugin-alldebrid/releases/latest/download/alldebrid.iinaplgz).
2. Open the downloaded file to install the plugin in IINA.

## Play a video

Open **Plugins → AllDebrid → AllDebrid Library…** in IINA.

1. Click **Sign in to AllDebrid**.
2. Confirm the PIN in your browser.
3. Return to the library and click **Play** on a ready video. The video opens in a new IINA window.

Your AllDebrid account needs access to magnets and link unlocking. Playback depends on file availability and IINA’s supported formats.

## Manage your library

- **Refresh** loads the videos in your magnets, including videos in nested folders. The plugin skips the contents of archives and ISO images. Add or restart magnets in AllDebrid.
- **Search** finds videos by magnet name, file path, or metadata. It ignores case and accents.
- **Ready only** shows videos that are ready to play.
- **Settings → Theme** saves your choice of System, Light, or Dark.

### Delete a video

**Deleting the last remaining video in a magnet deletes the entire magnet from your AllDebrid account, including any non-video files.** Search and filters do not affect which video counts as the last one.

If the magnet has other remaining videos, **Delete** hides the selected video locally, even after a refresh or restart. If AllDebrid fails to delete the magnet, the last video stays in the library so you can retry.

## Optional TMDB metadata

To show movie titles, episode names, and posters, get an **API key (v3)** from your [TMDB account settings](https://www.themoviedb.org/settings/api). Open **Settings** in the plugin, enter the key, and click **Save**. To turn this feature off, clear the key and click **Save** again.

The plugin matches videos by filename and requests titles in French. Matches can be incorrect. You can play videos without a TMDB key or when TMDB is unavailable.

## Privacy

- The plugin stores API keys in IINA’s plugin preferences, outside the macOS Keychain.
- **Sign out** clears the saved AllDebrid key, the displayed library, and pending operations. It keeps your TMDB key, theme, and hidden videos. You can revoke the key in your [AllDebrid API key settings](https://alldebrid.com/apikeys/).
- The plugin sends no telemetry. If you enable TMDB, it sends titles, years, and season and episode numbers to TMDB. Posters load from TMDB’s image host.
- File listings and AllDebrid file links stay in memory for the session. IINA streams from the host that serves the video and may keep the playback URL in its history.

## Development

To build from source, use npm and the Node.js version in `.node-version`. Run these commands from the repository root.

```sh
npm ci
npm run pack
```

Open `dist/alldebrid.iinaplgz` to install your build. For local development, link the built plugin to IINA and rebuild after source changes.

```sh
/Applications/IINA.app/Contents/MacOS/iina-plugin link dist/plugin
```

Run the checks with these commands.

```sh
npm run lint   # Check formatting, lint rules, and TypeScript types
npm test       # Build the plugin and run the test suite
```

Test sign-in and playback manually on macOS with an AllDebrid account.

API documentation for [IINA](https://docs.iina.io/) and [AllDebrid](https://docs.alldebrid.com/).
