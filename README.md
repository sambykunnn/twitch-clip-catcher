# Clip Catcher for Twitch

## Install
1. Unzip `twitch-clip-catcher.zip` somewhere permanent (Chrome loads it from that folder).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `twitch-clip-catcher` folder.
4. Refresh any Twitch tabs that were already open.

## Use
- Open a clip. The toolbar icon shows a badge and a **Download clip** button appears on the page.
- Pick a quality and download. Files go to `Downloads/Twitch Clips/` as `Channel - Clip title.mp4`.
  If another extension that manages downloads was installed after this one, Chrome skips the subfolder and saves to `Downloads/`; the name stays the same.
- You can close the popup or the Twitch tab; the download continues as long as Chrome is open.
- Clips embedded on other websites are detected too. Or paste a link into the popup.

## Permissions
- `downloads`: save files and read their progress.
- `storage`: remember your settings and download list.
- `twitch.tv`: detect clips and ask Twitch for the video files.

Nothing is sent anywhere except Twitch and its video servers.

## If it stops working
Clip details come from the API Twitch's own website uses, which isn't officially documented.
If Twitch changes it, update `CLIP_QUERY` in `background.js`.
