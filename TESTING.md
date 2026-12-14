# Testing Lamplight

## Run the offline suite

Use Node.js 22.17 or newer. Run the following from the repository root.

```sh
npm ci
npx playwright install chromium
npm test
```

The suite type-checks the source, builds the extension and runs Playwright in a temporary Chromium profile. It uses a local article fixture, synthetic audio and simulated provider responses. No API key is needed.

## Coverage

- **Branding** checks the extension name, toolbar title, settings tab and decoded icon dimensions at six sizes.
- **Settings** checks masked keys, whitespace validation, provider selection, saved settings, editable preview text, reset behavior and the layout of custom voice ID fields at desktop and narrow widths.
- **Playback** delays the final audio packet for each supported model and checks that playback and highlighting start before it arrives. Tests cover audio decoding on pages with restrictive media policies, API errors, workspace voices and playback without an automatic switch to device speech.
- **Reading** checks article filtering, selection boundaries, click-to-seek across inline markup, normal links, focus changes, muting, corner snapping, free placement and highlight cleanup.
- **Timing** covers Unicode offsets, repeated whitespace, long articles, alignment across audio packets and estimated word timing across silent gaps.

The browser suite uses an isolated test manifest granting access to the intercepted article fixture. It checks native context menu registration and sends a simulated selection event to the registered handler. Headless Chromium does not display the native menu.

## Separate live checks

An extraction pass across 49 news and blog pages on 26 domains found article text on 48 pages. One subscriber page exposed no article body. All 60,219 extracted words matched their source DOM ranges. This checks highlight placement. It does not establish whether a publisher exposed the whole article or whether the spoken words were timed precisely. No article text was sent to a speech provider in this pass.

A separate Mistral check matched all 36 Professional preset IDs to the voice catalog and streamed the bundled preview passage. ElevenLabs streaming and timestamps were tested with simulated responses. Live site and provider checks are separate from `npm test`.
