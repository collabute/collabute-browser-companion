# Collabute Browser Companion — Chrome Web Store listing

## Name

Collabute Browser Companion

## Short description

Connect Collabute Notetaker to Google Meet calls you join.

## Detailed description

Collabute Browser Companion helps you use Collabute Notetaker in Google Meet.

After you connect the extension from Collabute, it detects when you join a Google Meet and securely sends Collabute the meeting URL and join event. While the meeting is active, it also sends displayed participant names, participant count, and timestamped active-speaker changes so Collabute can label live and saved transcript speakers.

The extension works only on `meet.google.com`. It does not read or record captions, meeting audio, video, chat messages, participant email addresses, or general page contents. Google Meet participant IDs are used transiently inside the page and never leave the tab. It requests storage for its revocable credential and temporary retry queue, and alarms permission for reliable delivery retries.

You can disconnect the companion at any time from Collabute Meeting Notetaker. Disconnecting revokes its credential and stops future capture requests.

## Support and privacy

- Homepage: https://collabute.ai
- Support: https://collabute.ai/support
- Privacy policy: https://collabute.ai/privacy-policy

## Privacy disclosure summary

The extension handles the canonical Google Meet URL, join state, displayed participant names, participant count, and active-speaker timing solely for the Collabute capture and transcript-labeling features you enabled. It stores a revocable opaque device credential locally and may keep unsent name events in session-only Chrome storage for retry. It transmits data only over HTTPS to Collabute and does not sell data or use it for advertising.

## Chrome Web Store Privacy practices answers

### Single purpose description

Connect a user's Collabute account to Google Meet so Collabute can request its notetaker and label transcript speakers using displayed participant names and active-speaker timing.

### Storage justification

The extension uses Chrome local extension storage for a revocable opaque device credential and installation identifier. Chrome session storage temporarily holds unsent name-only speaker events for reliable delivery and is cleared on authentication revocation. The credential is removed when it is revoked or rejected.

### Alarms justification

The extension uses the alarms permission only to wake its Manifest V3 service worker and retry a temporarily interrupted Collabute API delivery. It does not schedule user tracking, advertising, or unrelated background work.

### Host permission justification

The extension needs access only to `https://meet.google.com/*` to detect that the connected user joined a Google Meet, obtain the canonical meeting URL, read displayed participant names, participant count, and active-speaker visual state. It needs access to `https://api.collabute.ai/*` only to pair and send capture and name-only speaker events. It does not access other websites, captions, email, audio, video, chat, or unrelated page content.

### Remote code

Select **No, I am not using remote code**. All executable JavaScript is bundled in the uploaded extension package. The extension makes HTTPS API requests to Collabute only for pairing and meeting-capture data; it never downloads, evaluates, injects, or executes code returned by a server.

### User data categories and certifications

Select **Authentication information**, **Personally identifiable information**, **Web history**, **User activity**, and **Website content**. The opaque device credential is authentication information; displayed participant names are personally identifiable information and website content; the canonical Meet URL is web history; and active-speaker changes are user activity. Certify all three declarations: Collabute does not sell or transfer user data except to provide the requested service, does not use it for unrelated purposes, and does not use it for creditworthiness or lending.

### Privacy policy URL

Use `https://collabute.ai/privacy-policy` after the website release containing the Browser Companion disclosure is deployed.
