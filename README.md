# <img src="src/logo.svg" alt="" width="40" height="40" align="center"> Cardinal

Cardinal reads articles aloud in Chrome and highlights the current word on the page. Choose ElevenLabs, Mistral or a voice installed on your device.

## Install or update

Download the **cardinal** ZIP from the [latest release](https://github.com/yunidev-uk/cardinal/releases/latest) and extract it to a folder you can keep in place.

**Updating Cardinal or upgrading from Lamplight?** Extract the ZIP into the same folder you already load in Chrome. Replace the old files, click **Reload** on the extension at `chrome://extensions` and refresh any open article tabs. Using the same folder keeps your saved settings and keys.

Cardinal checks GitHub Releases at most once every 24 hours. When a newer stable release has a ZIP ready, an arrow appears on the toolbar icon. Click **Download** in the player or settings to open that release on GitHub and choose the **cardinal** ZIP under **Assets**. Updates are installed manually.

For a new installation, follow these steps.

1. Open `chrome://extensions` in Chrome 120 or later and enable **Developer mode**.
2. Click **Load unpacked** and select the folder containing `manifest.json`. If you built from source, select `extension`.
3. Cardinal starts with **Device voices** and automatically matches the page language. For a cloud voice, select its provider, enter a key and click **Save changes**. Pin Cardinal in Chrome's Extensions menu.
4. Open an article. Click Cardinal, then Play. To hear one passage immediately, select it and right-click **Narrate selection**. Chrome shows the command only when there is a selection. The toolbar also works on a selection if you want to cue it first.

Enter API keys only in the extension settings. Device voices work without a key.

## Controls

- Drag the top grip to snap to the nearest corner with a 24 px inset. Hold Ctrl or Command through release for free placement. Focus the grip and use arrow keys to reposition it with the keyboard.
- Drag the top slider to seek. Unplayed sections contribute estimated times until their audio loads. Speed, volume and placement are remembered. Click the speaker to mute and the gear to open settings.
- Click the speed to choose 0.75×, 1.00×, 1.25×, 1.50×, 1.75× or 2.00×. The checkmark shows the current speed. Use the arrow keys and Enter to choose, or Escape to cancel. Older saved speeds use the nearest available setting.
- Click a word while playing to jump to it. When paused or before pressing Play, clicking a word cues it without requesting speech. Normal link clicks and text selections are left alone.
- Auto-pause is off by default. Choose **When tab is hidden** for a tab switch or minimized window, or **When page loses focus** to include switching apps or focusing the address bar. Press Play to resume.
- Highlight color, word highlighting and automatic scrolling can be changed independently. Click the preview passage to type or paste plain text, then press Play. Editing stops playback. Reset preview restores the muffin passage and player position. Custom text stays in that settings tab until reset or reload.
- Close with ×, Escape while focused on the player, or another click on the toolbar icon. Closing discards cached audio.

## Voices and costs

**ElevenLabs** defaults to Eleven v4 Turbo, using the [dialogue WebSocket](https://elevenlabs.io/docs/api-reference/text-to-dialogue/ttd-websocket) with character alignment enabled for highlighting. Eleven v4 and Eleven v3 use the [dialogue streaming API](https://elevenlabs.io/docs/api-reference/text-to-dialogue/stream-with-timestamps) with one voice. Multilingual v2 and Flash v2.5 use [streaming speech with timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/stream-with-timestamps). Stability and similarity sliders apply to the speech endpoint. Choose a model and voice available to your account. Loading [account voices](https://elevenlabs.io/docs/api-reference/voices/search) also needs voice read access.

**Mistral** uses [Voxtral TTS 3 audio streaming](https://docs.mistral.ai/studio/audio/text-to-speech/stream-speech). Choose a Professional or Classic preset, enter a custom ID, or click **Load voices** to see [saved workspace voices](https://docs.mistral.ai/studio/audio/text-to-speech/voices). Saved professional voices appear under **Workspace · Professional**. Create and manage your voices in Mistral. Only the selected workspace voice is remembered when you save.

Voxtral supplies no word timestamps. Cardinal starts with an estimated pace of 2.65 words per second and allocates more time to longer words. When a passage finishes downloading, Cardinal measures audio energy in 15 ms frames and distributes the words across the louder frames to account for pauses. Highlighting and jumps to a word remain approximate.

**Device voices** use locally installed voices exposed by Chrome. Boundary events drive highlighting when available. Other voices use approximate timing. Speed or volume changes can restart speech at the current word. If the browser exposes no local voices, install a system voice or select a cloud provider.

Cardinal verifies cloud keys with a read-only request to [ElevenLabs voices](https://elevenlabs.io/docs/api-reference/voices/search) or [Mistral models](https://docs.mistral.ai/api/endpoint/models). Restricted ElevenLabs keys need Voices read access. The check sends no text and generates no speech. It confirms authentication for that endpoint. Access to individual speech models, available credits and future key validity can still change.

When you click **Save changes**, Cardinal checks the selected cloud provider and any new keys you entered. If verification fails, the error appears beside the key and the draft stays unsaved. To remove a key, clear the field, select Device voices or another configured provider, then save.

Cloud playback and previews use provider credits. If a provider rejects speech access after verification, Cardinal stops playback and requires verification again. It never retries the passage using a different voice.

Playback sends one passage at a time to the selected provider and prepares up to one passage ahead. ElevenLabs passages have a 360-character limit for the opening and 600 thereafter. Mistral passages have a 235-character limit. Cardinal prefers sentence boundaries.

On supported pages, Cardinal plays incoming MP3 audio even when the next passage is still downloading. Clicking an ElevenLabs word starts playback once its timestamp and audio arrive. Jumping far into a new passage can still take time because the audio arrives in order. Seeking with the slider needs the final duration, and Mistral word jumps need the completed recording.

When streaming playback is unavailable, the player buffers the same audio without another paid request. Pausing or closing cannot undo a request already sent. Audio stays in memory during the session. A voice change resets the session.

## Privacy and limitations

- The extension requests active-tab access, script injection, a native selection context menu, local storage, scheduled alarms and the two speech API origins. It does not run on all sites automatically. No analytics, backend or remote code are used.
- The update check requests public release information from GitHub, including when you use device voices. It sends no reading content, page URL, cookies or API keys. If a check fails, Cardinal waits another 24 hours before trying again.
- Narrate selection replaces the current playback in that tab and starts the chosen voice. If a form field or embedded frame has no corresponding top-level range, Cardinal can still speak the selection text supplied by Chrome but cannot highlight it in place.
- Keys are kept in extension-local storage restricted to trusted extension contexts. They are masked in the UI. Local storage is not a password vault. Use restricted keys, keep your browser profile private and revoke exposed keys.
- The extension reads the current top-level web document. Internal browser pages, the Chrome Web Store, built-in PDF viewers, cross-origin frames, canvas text and closed shadow trees are outside its scope. It cannot unlock subscriber content. When extraction misses content or includes clutter, select the desired passage and reopen the player.
- For cloud voices, Cardinal preserves pitch when you change speed. On pages that block audio element URLs, it stretches the recording in memory using Web Audio. Device voices use the system’s speech engine.

## Development

Use Node.js 22.17 or newer. Run `npm ci`, `npx playwright install chromium`, then `npm test`. Build separately with `npm run build`. The output is an unpacked `extension` directory and a key-free `cardinal.zip`. Reload the unpacked extension in Chrome after rebuilding and refresh open article tabs.

The reader prefers semantic article markup and uses Mozilla Readability on a detached copy for less structured sites. Word highlighting uses DOM ranges and the CSS Custom Highlight API. Licenses for Mozilla Readability and the bundled Noto Sans font are included in each build.

See [the test report](TESTING.md) for site coverage and verification details.
