# Collabute Browser Companion

Chrome/Chromium Manifest V3 companion for Google Meet browser auto-capture.

It pairs using a short-lived dashboard code, stores only a revocable opaque device credential, and reports only the canonical Google Meet URL after the user has joined. It does not request microphone, camera, tabs, webRequest, or broad host permissions.

## Local development

```bash
pnpm install
pnpm run build:dev
```

Load `dist/` as an unpacked extension in `chrome://extensions`. Start setup from Collabute Meeting Notetaker, then use the one-time pairing code in the extension popup.

## Customer release

Customer installs are distributed through the Chrome Web Store, never through a GitHub release. Run `pnpm run package:store` to generate the Store upload ZIP, then follow [the release guide](./CHROME_WEB_STORE_RELEASE.md).

The Chrome Web Store listing URL and its stable extension ID are runtime gateway configuration, not frontend build variables.
