# Flow in Chrome by Collabute — Chrome Web Store listing

## Name

Flow in Chrome by Collabute

## Short description

Let Flow, your Collabute assistant, do tasks on the sites you're signed in to, in background tabs.

## Detailed description

Flow in Chrome lets Flow, the assistant in the Collabute desktop app, work in your own Chrome. Ask Flow by voice or chat to check a site, look something up in a web app you're signed in to, or gather information across tabs, and it does the work in background tabs grouped under "Flow" while you keep working.

- Uses the sites you're already signed in to. No passwords are shared with Collabute.
- Works in its own tabs. Flow can read the tab you're on, but it only clicks and scrolls in tabs it opened.
- Hands you anything only you should do. Submit-like clicks (buy, send, delete) and sensitive fields (passwords, payment, ID numbers) are refused in code; for those and for sign-ins, Flow brings the tab to the front and shows a bar so you can finish or stop.
- You choose the access. Website access is optional and asked for with one click when you connect; remove it any time in Chrome.

Requires the Collabute desktop app and a Collabute account. Pair the extension from Collabute's settings, then grant website access.

## Support and privacy

- Homepage: https://collabute.ai
- Support: https://collabute.ai/support
- Privacy policy: https://collabute.ai/privacy-policy

## Privacy disclosure summary

Only while doing a task the user asked Flow to do, the extension sends Collabute the URL, title, visible text and structure of the pages Flow works on (and a screenshot when a page has no readable text). Collabute uses it, including with its AI providers, only to complete the request. The extension stores a revocable opaque device credential, an installation identifier and a short list of hostnames locally, transmits data only over HTTPS to Collabute, and does not sell data or use it for advertising.

## Chrome Web Store Privacy practices answers

### Single purpose description

Let the user's Collabute assistant, Flow, carry out the tasks the user asks for on websites in the user's own Chrome, in background tabs, handing control back to the user for sign-ins and sensitive steps.

### storage justification

Stores the revocable device credential and installation identifier that pair the extension with the user's Collabute account, a short list of hostnames that need to be shown on screen to load, and session-only identifiers of the tabs and window Flow is using.

### alarms justification

Wakes the Manifest V3 service worker every 30 seconds to keep the connection to Collabute alive so tasks the user starts reach the browser. No tracking or unrelated background work.

### tabs justification

Opens pages for the user's task in background tabs, reads the URL and title of Flow's tabs and of the user's current tab when a task needs it, and brings a tab to the front when the user has to sign in or decide.

### tabGroups justification

Groups the tabs Flow opens under a "Flow" tab group so the user can see and close what the assistant is working on.

### scripting justification

Injects the extension's bundled page script into Flow's tabs to read the page's text and structure, click and scroll, and show the in-page handoff bar. No remote code.

### Host permission justification

`https://api.collabute.ai/*` is required to pair with the user's Collabute account and receive the user's tasks. Access to other sites (`<all_urls>`) is an optional permission the user grants with a click when connecting, because the user decides which sites Flow works on; without it the extension cannot read or act on any page. It can be revoked at any time in Chrome.

### Remote code

Select **No, I am not using remote code**. All executable JavaScript is bundled in the uploaded package. The extension receives task instructions (which page to open, what to read or click) from Collabute as data and never downloads, evaluates or executes code from a server.

### User data categories and certifications

Select **Authentication information**, **Personally identifiable information**, **Personal communications**, **Web history**, **User activity**, and **Website content**. The device credential is authentication information; pages Flow reads can show names and email addresses, which is personally identifiable information; chat and email pages Flow reads at the user's request are personal communications; URLs of the pages Flow works on are web history; Flow's clicks and the user's handoff choices are user activity; page text, structure and screenshots are website content. Certify all three declarations: Collabute does not sell or transfer user data except to provide the requested service, does not use it for unrelated purposes, and does not use it for creditworthiness or lending.

### Privacy policy URL

`https://collabute.ai/privacy-policy`, once the landing release with the "Flow in Chrome" section is deployed.
