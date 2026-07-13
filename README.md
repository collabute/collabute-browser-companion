# Collabute Browser Companion

Chrome/Chromium Manifest V3 companion for Google Meet browser auto-capture.

It pairs using a short-lived dashboard code, stores only a revocable opaque device credential, and reports only the canonical Google Meet URL after the user has joined. It does not request microphone, camera, tabs, webRequest, or broad host permissions.

## Local pilot

```bash
pnpm install
pnpm run build:dev
```

Load `dist/` as an unpacked extension in `chrome://extensions`. Start setup from Collabute Meeting Notetaker, copy the pairing code, and paste it into the extension popup.

Use `pnpm run build` for the production API origin. The Chrome Web Store listing URL and exact extension ID are runtime gateway configuration, not frontend build variables.
