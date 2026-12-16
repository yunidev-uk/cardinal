# <img src="src/logo.svg" alt="" width="40" height="40" align="center"> Cardinal

A simple screenreader with integration for various TTS apis.

## Install or update

Open the [latest release](https://github.com/yunidev-uk/cardinal/releases/latest) and choose the file for your browser under **Assets**.

### Firefox for desktop (153 or later)

Open `cardinal-firefox-<version>.xpi` in Firefox and click **Add**. Firefox updates Cardinal automatically.

### Chrome and Brave

Download `cardinal-<version>.zip`.

#### First install

1. Extract the ZIP to a permanent folder.
2. Open `chrome://extensions` or `brave://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.

#### Update

Cardinal checks daily for updates and shows a toolbar badge when one is available.

1. Extract the ZIP into **the same folder** and replace the old files to keep your settings.
2. Open `chrome://extensions` or `brave://extensions` and click Cardinal’s **Reload** button.
3. Refresh any open article tabs.

## Features

- Read full articles or selected text aloud.
- Choose from device voices, ElevenLabs or Mistral.
- Follow along with word highlighting and automatic scrolling.
- Click any word in the article to jump to it.
- Move the player and adjust playback speed and volume.
- Pause automatically when you switch tabs or windows.

## Development

Run `npm ci` to install dependencies. Use `npm run format` to format files and `npm run check` to verify types, lint and formatting. See the [testing guide](TESTING.md) for editor setup and browser tests.
