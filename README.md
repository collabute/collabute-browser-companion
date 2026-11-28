# Collabute Browser Companion

Chrome/Chromium Manifest V3 companion for Google Meet browser auto-capture.

It pairs using a short-lived dashboard code, stores a revocable opaque device credential, and reports the canonical Google Meet URL after the user has joined. During the meeting it sends displayed participant names, participant count, and timestamped active-speaker changes so Collabute can label live and saved transcript speakers.

It does not read captions, participant email addresses, meeting audio, video, or chat. Google Meet participant IDs are used only transiently while inspecting the page and never leave the tab. Unsent name events may remain in session-only Chrome storage for bounded delivery retries. The extension does not request microphone, camera, tabs, webRequest, or broad host permissions.

## Local development

```bash
pnpm install
pnpm run build:local   # gateway at http://localhost:8080
```

`pnpm build` targets production (`https://api.collabute.ai`).

Load `dist/` as an unpacked extension in `chrome://extensions`. Start setup from Collabute Meeting Notetaker, then use the one-time pairing code in the extension popup.

## Customer release

Customer installs are distributed through the Chrome Web Store, never through a GitHub release. Run `pnpm run package:store` to generate the Store upload ZIP, then follow [the release guide](./CHROME_WEB_STORE_RELEASE.md).

The Chrome Web Store listing URL and its stable extension ID are runtime gateway configuration, not frontend build variables.
