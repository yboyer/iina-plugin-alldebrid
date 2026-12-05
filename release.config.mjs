// biome-ignore lint/correctness/noUndeclaredDependencies: The release job installs this package without saving it.
import { createReleaseConfig } from '@yboyer/semantic-release-config'

export default createReleaseConfig({
  npm: { npmPublish: false },
  prepareCmd: `node scripts/release.mjs \${nextRelease.version} && npm exec --no -- biome format --write Info.json && npm run pack`,
  gitAssets: ['package.json', 'package-lock.json', 'Info.json'],
  github: { assets: ['dist/alldebrid.iinaplgz'] },
})
