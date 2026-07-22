# Collabute Browser Companion — Chrome Web Store listing

## Name

Collabute Browser Companion

## Short description

Connect Collabute Notetaker to Google Meet calls you join.

## Detailed description

Collabute Browser Companion helps you use Collabute Notetaker in Google Meet.

After you connect the extension from Collabute, it detects when you join a Google Meet and securely sends Collabute the meeting URL and join event. Collabute can then request that your visible notetaker join according to the capture policy you selected in Collabute.

The extension works only on `meet.google.com`. It does not read or record meeting audio, video, chat messages, participant lists, or page contents. It requests only storage permission to keep its revocable device credential on your device.

You can disconnect the companion at any time from Collabute Meeting Notetaker. Disconnecting revokes its credential and stops future capture requests.

## Support and privacy

- Homepage: https://collabute.ai
- Support: https://collabute.ai/support
- Privacy policy: https://collabute.ai/privacy-policy

## Privacy disclosure summary

The extension handles the Google Meet URL and the fact that you joined it, solely to request the Collabute Notetaker behavior you enabled. It stores a revocable opaque device credential locally in Chrome and transmits data only over HTTPS to Collabute. It does not sell data or use it for advertising.

## Chrome Web Store Privacy practices answers

### Single purpose description

Connect a user's Collabute account to Google Meet so Collabute can request its notetaker when the user joins a meeting, according to the meeting-capture policy the user or their Organization enabled.

### Storage justification

The extension uses Chrome local extension storage only for a revocable opaque device credential and installation identifier. This persists the user's connected state across browser sessions and authenticates the Google Meet join event sent to Collabute. The credential is removed when it is revoked or rejected.

### Host permission justification

The extension needs access only to `https://meet.google.com/*` to detect that the connected user has joined a Google Meet and obtain the canonical meeting URL. It needs access to `https://api.collabute.ai/*` only to exchange a one-time pairing code and send that meeting URL and join event to Collabute. It does not access other websites, browser history, audio, video, chat, participant lists, or general page content.

### Remote code

Select **No, I am not using remote code**. All executable JavaScript is bundled in the uploaded extension package. The extension makes HTTPS API requests to Collabute only for pairing and meeting-capture data; it never downloads, evaluates, injects, or executes code returned by a server.

### User data categories and certifications

Select **Authentication information** and **Web history**. The opaque device credential is authentication information because it keeps the browser connected to Collabute; the canonical URL of a Google Meet the user joins is web browsing activity. Do not select personally identifiable information, user activity, or website content: the extension does not collect those categories. Certify all three declarations: Collabute does not sell or transfer user data except to provide the extension's requested service, does not use it for unrelated purposes, and does not use it for creditworthiness or lending.

### Privacy policy URL

Use `https://collabute.ai/privacy-policy` after the website release containing the Browser Companion disclosure is deployed.
