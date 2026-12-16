# Testing Cardinal

## Run the offline suite

Use Node.js 22.17 or newer. Run the following from the repository root.

```sh
npm ci
npx playwright install chromium
npm test
```

The suite runs `npm run check`, builds the extension and runs Playwright in a temporary Chromium profile. It uses a local article fixture, synthetic audio and simulated provider responses. No API key is needed.

## Lint and format

Run `npm run check` to check types, lint with Oxlint and verify formatting with Prettier without changing files. Run `npm run lint:fix` to apply safe lint fixes and `npm run format` to format the repo. For individual checks, use `npm run typecheck`, `npm run lint` or `npm run format:check`.

In VS Code, install the recommended workspace extensions for lint diagnostics and formatting on save.

## Test Firefox

Run `npm run test:firefox` after `npm ci`. Selenium Manager locates or downloads Firefox and geckodriver. Set `FIREFOX_BINARY` to the path of a particular Firefox executable to test another version. Firefox 153 is the minimum because it [supports adopted stylesheets in extension content scripts](https://bugzilla.mozilla.org/show_bug.cgi?id=1751346).

The test installs `cardinal-firefox.zip` temporarily in a fresh headless profile. Set `FIREFOX_XPI` to a signed XPI path to run the same checks with a regular installation. The test drives Firefox's toolbar, context menu and permission prompt in this isolated profile. It uses a loopback article with a restrictive content policy, Firefox's test voice, simulated Mistral responses and the bundled MP3.

Coverage includes saved settings, preview and article highlighting, click-to-seek, device playback, player cleanup, browser-specific updates, selection-only narration and cloud consent. Revoking website content access must block the next speech request. The ElevenLabs fixture plays a 440 Hz tone and checks the outgoing and incoming audio separately when seeking, pausing and resuming.

## Build and sign a Firefox release

`npm run build` writes `extension/` and `cardinal.zip` for Chromium and `extension-firefox/` and `cardinal-firefox.zip` for Firefox. The version in `src/manifest.json` must match `package.json`. Keep the Firefox add-on ID unchanged across releases.

1. Run both test suites, then run `npx web-ext lint --self-hosted --source-dir extension-firefox`.
2. Create a source ZIP with `src/`, `LICENSE`, `build.mjs`, `tsconfig.json`, `package.json`, `package-lock.json` and a README listing the build environment and the commands `npm ci` and `npm run build`. The output to compare is `extension-firefox/`.
3. With the Mozilla developer credentials available as `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, run `npx web-ext sign --channel unlisted --source-dir extension-firefox --upload-source-code <source.zip>`.
4. Run `npm run package:firefox -- <signed.xpi>` with Mozilla's returned file. This compares the XPI to the build and writes `cardinal-firefox-<version>.xpi` and `firefox-updates.json`. The update manifest includes the signed file's SHA-256 hash and a version-specific download link. Run the Firefox tests again with `FIREFOX_XPI` set to the signed file.
5. Test the upgrade as described below. Upload both generated files alongside `cardinal-<version>.zip` to a draft GitHub release tagged `v<version>`. Publish it as the latest stable release only after all three assets are present. Every latest release must include `firefox-updates.json` because installed copies use the [same update URL](https://github.com/yunidev-uk/cardinal/releases/latest/download/firefox-updates.json).

### Test a signed Firefox update

Save the [signed 1.5.0 baseline](https://github.com/yunidev-uk/cardinal/releases/download/v1.5.0/cardinal-firefox-1.5.0.xpi) in the repository root. After packaging, run `node --test tests/firefox-update.mjs`. The test serves the generated manifest and signed XPI on loopback. After publishing, set `FIREFOX_LIVE_UPDATE=1` and rerun the test to check the public feed and download.

The test points a disposable profile's fallback update address at the feed because 1.5.0 shipped without an update URL. It triggers Firefox's background update check, verifies the new version is active with its own update URL and checks saved preferences. Real 1.5.0 users need one manual upgrade.

## Coverage

- **Branding** checks the full and short names, toolbar title, settings tab, wordmark, logo and decoded icon dimensions at six sizes. It also checks the favicon URL that Chromium reports for the settings tab.
- **Chromium updates** uses simulated GitHub responses and a real browser alarm. It checks the 24-hour limit across startup events and failed checks, numeric version ordering, ZIP availability and the release links in settings and the player. It also measures the square update badge at all six toolbar scales and checks that the regular bird returns when the update clears.
- **Speed and pitch** measures a 440 Hz tone at 0.75× and 2.00× during streaming, cached playback and the Web Audio fallback. It also checks pitch, duration and stereo alignment at all six speeds, the checked menu item, keyboard controls, positioning and saved speeds.
- **Pause and seek** cuts a 125 Hz tone at its peak with the audio renderer four blocks ahead of the reported clock. At each playback speed, the test checks for abrupt sample changes, overlapping full-volume tones, silence after pause and playback at the selected position after a seek.
- **Settings** checks the default device voice, masked keys, whitespace validation, read-only provider verification, rejected keys, connection failures, stale responses, saved settings, editable preview text, reset behavior and the layout of custom voice ID fields at desktop and narrow widths.
- **Playback** delays the final audio packet for each supported model and checks that playback and highlighting start before it arrives. A separate test starts a prefetched passage and clicks a later word while that passage is still streaming. It verifies that playback reaches the next word before the response finishes, with one request per passage. Tests also cover restrictive media policies, API errors, workspace voices and playback without an automatic switch to device speech.
- **Reading** checks article filtering, selection boundaries, click-to-seek across inline markup, normal links, focus changes, muting, corner snapping, free placement and highlight cleanup.
- **Article extraction** runs the real reader on small, synthetic publisher layouts. It checks hidden mobile copies, headline selection across feeds, embedded recommendations, in-story dates, signup and access screens, div-only blog posts, and the DOM range of every extracted word. It also verifies that filtering automatic narration leaves explicit selections available.
- **Dragging** checks Ctrl placement after a page intercepts a release, takes pointer capture, or loses focus. The player must stay still on hover and allow the next drag.
- **Timing** covers the opening and subsequent passage limits, Unicode offsets, repeated whitespace, long articles, alignment across audio packets and estimated word timing across silent gaps.

The browser suite uses an isolated test manifest granting access to the intercepted article fixture. It checks native context menu registration and sends a simulated selection event to the registered handler. Headless Chromium does not display the native menu.

## Upgrade from Lamplight

We loaded the published 1.3.2 ZIP in a temporary Chromium profile, saved test keys and reading preferences, then replaced the files in the same folder with the 1.4.0 ZIP. After restarting Chromium, the extension kept its ID, stored settings, keys, volume, speed and player position. The existing **Narrate selection** menu remained registered. We also compared the permissions in both manifests and checked all six packaged icons against the approved artwork.

In a temporary Brave profile, we reproduced a cached Lamplight favicon after replacing 1.3.2 with 1.4.3 in the same folder. Both versions used the same icon URLs. After upgrading to 1.4.4, Brave cached the cardinal artwork under the new filenames and kept it across a restart.

## Separate live checks

During development of 1.3.2, we compared the previous and revised readers on 200 article URLs across 109 hostnames and repeated targeted checks after fixes. We reviewed the opening and closing text, changes between versions and likely interface labels. The BBC regression article went from 907 to 890 words after removing unrelated links, dates and recommendations.

Counting one sample per URL, 195 returned article text, including excerpts. The other five presented subscription or traffic screens. All 230,684 extracted words matched their source DOM ranges. This checks highlight placement. It does not establish whether the full article was available, whether every paragraph was selected or how accurately speech was timed. No article text was sent to a speech provider in these checks.

A separate Mistral check matched all 36 Professional preset IDs to the voice catalog and streamed the bundled preview passage. ElevenLabs streaming and timestamps were tested with simulated responses. Live site and provider checks are separate from `npm test`.
