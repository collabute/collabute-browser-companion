# Chrome Web Store release

This extension is the customer distribution channel for Collabute Browser Companion. GitHub releases are development artifacts and must not be presented as the customer install path.

## Build the upload

```bash
pnpm run typecheck
pnpm test
pnpm run package:store
```

Upload the generated ZIP in `release/` to the Chrome Web Store Developer Dashboard.

## Listing and privacy information

Use [`store-listing.md`](./store-listing.md) for the listing copy. The listing must:

- state that the extension only works on Google Meet;
- disclose that it sends the Google Meet URL and a join event to Collabute after the user connects it;
- state that it does not read meeting audio, video, chat, participants, or page contents;
- use the live Collabute privacy-policy URL and matching Chrome Web Store privacy disclosures;
- include a current screenshot and the generated 128px icon.

The Chrome Web Store publisher must be a Collabute-owned developer account with two-step verification enabled. Submit the initial release for review; do not make a public dashboard claim before the item is approved.

## Activate the dashboard after approval

Once the Store gives the item a stable ID, set both values in each gateway environment:

```text
BROWSER_COMPANION_INSTALL_URL=https://chromewebstore.google.com/detail/<store-slug>/<extension-id>
BROWSER_COMPANION_EXTENSION_ID=<extension-id>
```

The ID enables the post-install `chrome-extension://…/pair.html` deep link, which completes pairing without requiring a user to paste a code. The Store URL is the only install destination displayed in the dashboard.

## Release check

1. Install from the Store listing in a clean Chrome profile.
2. Sign in to Collabute and choose **Add notetaker**.
3. Select **Install from Chrome Web Store**, install the extension, then select **Finish connection**.
4. Confirm the companion reports as connected and that joining a Google Meet creates the intended capture request.
5. Confirm disconnect revokes the device credential and stops further capture requests.
