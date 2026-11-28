# Chrome Web Store release: Flow in Chrome

This extension is **Flow in Chrome by Collabute**. It lets Flow, the assistant in the Collabute desktop app, work in the user's own Chrome: it opens background tabs grouped under "Flow", reads pages, fills fields, clicks, and hands sign-ins and final steps to the user. Customers install it only from the Chrome Web Store, never from a GitHub release.

The listing is already published (last published version 0.5.4). A release uploads a new package to the same item, with a version above the published one.

## Build, test and package

```bash
pnpm install --frozen-lockfile   # add --ignore-scripts if pnpm refuses esbuild's build script
pnpm typecheck
pnpm test                        # node --test; the Gmail page tests run the page script in happy-dom
pnpm build                       # production gateway (https://api.collabute.ai) into dist/
pnpm run package:store           # builds again and writes release/collabute-browser-companion-<version>.zip
```

Before you upload:

- `dist/manifest.json` `version` equals `package.json` `version` (the build copies it), and that version is above the published one.
- The package was built for production: `pnpm build` or `pnpm run package:store` with no `COLLABUTE_GATEWAY_ORIGIN` set. Never upload a `build:local` package.
- The permissions haven't changed: `storage`, `alarms`, `tabs`, `tabGroups`, `scripting`, host permission `https://api.collabute.ai/*`, and optional `<all_urls>` (`tests/manifest.test.mjs` checks this). If they change, update the privacy answers in `store-listing.md` before you submit.

Upload the ZIP from `release/` in the Chrome Web Store Developer Dashboard. The publisher is the Collabute-owned developer account, with two-step verification on.

## Listing and privacy

Copy the listing text and the Privacy practices answers from [`store-listing.md`](./store-listing.md). They must match what this version does:

- Flow works only in tabs it opened. It can read the user's current tab but doesn't act on it.
- Page data (URL, title, visible text and structure, and a screenshot when a page has no readable text) goes to Collabute only during a task the user asked for.
- Flow presses send, submit, buy or delete controls only after the user's OK in Collabute (notch, voice or chat). A Gmail send is pressed only if the draft still matches the one the user was shown.
- When Flow is about to send a Gmail email, the extension reads the draft (from, to, cc, bcc, subject and body, with link targets) and sends it to Collabute to show the user. That's why **Personal communications** is declared.
- Gmail's Schedule send, the buttons of any Gmail dialog opened while an email is being written ("Send without a subject?", Insert link and the like), any compose button the extension doesn't recognize, and any Gmail email the extension can't read in full (attachment, hidden or trimmed content, unconfirmed recipients, over the size limits, and so on), are handed to the user to press. Flow never presses them.
- Passwords, payment and ID fields are refused in code.
- No remote code. The device credential is stored locally and can be revoked.
- The privacy policy URL is `https://collabute.ai/privacy-policy`.

Include a current screenshot and the 128 px icon.

## Rollout order for this release

1. **meeting-service** with the shown-Letter rule (collabute-meeting-service #201). It forwards `approvedDraftHash` only when a voice turn built a Letter for that action and the desktop says it was on screen for the yes (`letterShown`). Every other approval of a Gmail draft (text chat, a refused Letter, an older desktop) tells the user to press Send in Gmail themselves.
2. **The Collabute desktop release after 2027.16.0**, which sends `letterShown` (collabute-desktop #254). On 2027.16.0 the Letter appears but every yes is refused with "press Send yourself". The desktop's version is set at release from the update feed, so its `package.json` doesn't show it; check the published version in the update feed instead. This release also brings the Letter for drafts with an empty subject or Cc/Bcc recipients only, and its localized text.
3. **This extension**: submit the package and wait for review. Don't announce anything before the item is approved.

Older extension versions (0.5.4 and earlier) don't flag a non-English Gmail Send as needing approval. Chrome updates installed copies within a few hours of approval. After approval, check in the dashboard that the new version is live.

What this release changes on the server's side, with no server change needed:

- A Gmail Send with a readable draft pauses with `draft` (and its hash), as before.
- A Gmail Send whose draft can't be read no longer pauses for a plain confirmation. The click fails with `SUBMIT_REQUIRES_USER`, and the message carries the content-free reason code as `(reason: <code>)`, for example `(reason: attachment)`, `(reason: too-large)` or `(reason: schedule-send)`. The server's existing hint tells Flow to hand it to the user. The server can parse the code if it wants to say why.
- Two more codes come from Gmail controls rather than the draft, with the same `SUBMIT_REQUIRES_USER` hand-off:
  - `(reason: gmail-dialog)`: a button in a Gmail dialog opened while an email is being written, such as "Send without a subject?" ("OK" / "Send anyway"), the Schedule send dialog's times, or Insert link. Which dialog it is can't be told reliably, so none of their buttons is pressed. `browserFill` refuses its checkboxes and radios the same way.
  - `(reason: gmail-unknown-control)`: a button, link, checkbox or radio inside a compose that is neither Gmail's known Send / Send & Archive nor a known safe control (recipient fields, body, formatting toolbar, attach/insert icons, close/minimize/full screen, Discard). A safe area (recipients `.GS`, body `.Ap`, title bar `.Hm`) counts only inside the compose, outside the send toolbar, and only if it holds what that area holds in Gmail (a recipient field or list, the body editor, the title bar's icons), none of the form, the subject box or the buttons of the compose's bottom button group (where Send sits), and not several buttons of which one is labelled "send" in a known language. That label scan reads only a control's own labels (`aria-label`, `title`, `data-tooltip`, `alt`) and the text it shows itself; recipient chips, autocomplete suggestions and attachment chips (`.dL`) are skipped, since they carry people's names, addresses and file names ("Saada Ahmed", "전송희", `send-list.pdf`), not labels. An autocomplete suggestion (an option of the list a recipient input controls) is safe whatever its text. A safe control (formatting, attach/insert, close/minimize/full screen, Discard) counts only on the button itself, wrapping no other button, with no send-like label. Anything inside a dialog nested in the compose is never safe; a role wrapper that itself holds the compose (the popup's own `[role=dialog]` inside an outer wrapper) isn't a nested dialog. This is how a Send is caught if Gmail renames its hooks, in any language. It rests on the compose having a `[role=dialog]` or `div[role=region]` around it that holds the form (the nearest such one is the compose); without one, the extension falls back to the nearest element holding a compose form (one with a subject box or recipient field) and an editor within 6 levels above that form (see manual check 13). A stray form and an unrelated editor elsewhere on the page aren't a compose. The send-word list is finite, so a renamed Send that also carries a safe class and a label in an unlisted language would still pass: manual check 14 is what rules that out today.
- No press after the extension answered `TIMEOUT`: the deadline is checked in the service worker and again in the page, right before the press, so a page step that runs late doesn't press.

## Manual check in real Gmail

Use a clean Chrome profile with the store build (or the uploaded package loaded unpacked), paired to production, on a test Google account. Flow in Chrome shouldn't log any email content. The DevTools console of the service worker shows `[Flow] Gmail draft not shown: <reason>` when a draft can't be read.

1. **New email:** ask Flow to write and send an email. The approval shows from, to, cc, subject and body as typed. Approve it, and it's sent once.
2. **Reply:** reply in a thread (inline reply). The approval shows the reply's recipients and body. Approve it, and it's sent in the thread. If Gmail shows the trimmed-content toggle (the "…" for the quoted thread), expect a hand-off instead, with the console showing `hidden-content`: the quoted text would be sent without being shown.
3. **Changed after approval:** while the approval is showing, edit the body in Gmail, then approve. Nothing is sent, and Flow asks again with the new text.
4. **Link:** a body with a link whose text differs from its target shows `text <https://target>`.
5. **Attachment:** attach a file. Flow doesn't ask "Send?". It tells the user to press Send themselves, and the console shows `attachment`.
6. **Bcc:** add a Bcc recipient. The approval lists them under Bcc. If it can't (console `recipient-row`), Flow hands the press to the user and doesn't confirm.
7. **Another alias:** with several From addresses, pick a non-default one. The approval shows that From.
8. **Localized UI:** switch Gmail to German, and to one right-to-left language (Persian or Arabic). Send still pauses with the draft, and nothing is sent without approval.
9. **Send & Archive** (Settings → "Send & Archive" button on, in a reply): Flow's click on it pauses with the draft and sends only that draft.
10. **Schedule send:** ask Flow to schedule an email. It never presses the arrow beside Send, "Schedule send", or a preset such as "Tomorrow morning" or "Pick date & time". It hands them to the user: `schedule-send` for the arrow and menu item, `gmail-dialog` for the dialog's presets.
11. **Empty subject:** ask Flow to send an email with no subject. If Gmail asks "Send without a subject?", Flow hands it to the user (`gmail-dialog`) and doesn't press "OK".
12. **Compose controls:** run this (and check 13) in each kind of compose: a popup new email, the same popup in full screen (its ⤢ icon), an inline reply, and the full-page `?view=cm` compose. Flow can still use, without a hand-off, each of these bottom-toolbar icons: Formatting options, Attach files, Insert link, Insert emoji, Insert files using Drive, Insert photo, Toggle confidential mode, Insert signature; and Discard, the title bar's minimize / full screen / close, and the recipient controls: the Cc and Bcc toggles, picking an autocomplete suggestion while typing a recipient, and removing a recipient chip (its ×). Use recipients whose names contain a send word (for example a contact named "Senda Ruiz", or one in Korean or Thai such as "전송희"), and attach a file named `send-list.pdf`: a recipient's name or an attachment's file name no longer causes a hand-off. All of these should just work, not be handed off. If one of them is handed off with `gmail-unknown-control`, record which and where it sits in the Elements panel (for a suggestion: whether its `[role=listbox]` is inside `.GS`, and whether the recipient input's `aria-controls`/`aria-owns` names that listbox's id): its Gmail hook is missing from the safe list.
13. **Compose root (DevTools):** in each compose of check 12 (popup, full screen, inline reply, and `https://mail.google.com/mail/?view=cm&fs=1&to=<own address>`), and in a reply popped out (the ↗ on an inline reply), in a Flow tab, select Send in the Elements panel and run this. Like the extension, it walks out from Send through the `[role=dialog]` / `div[role=region]` wrappers and takes the nearest one that holds a form (the nearest wrapper alone may be an inner region without the form):

    ```js
    ((r) => [r, !!r?.querySelector('form'), !!r?.querySelector('[g_editable=true]')])((() => { for (let n = $0.closest('[role=dialog], div[role=region]'); n; n = n.parentElement?.closest('[role=dialog], div[role=region]')) if (n.querySelector('form')) return n; return null })())
    ```

    Expect a non-null element, `true`, `true`. Record the result either way. If it's `null` or a `false`, the compose has no role wrapper holding its form, and the extension uses its fallback root (the nearest element holding the form and an editor within 6 levels above the form), so every button on that page may be handed off: report it.

    In the full-screen compose also run:

    ```js
    $0.closest('[role=dialog]')?.parentElement?.closest('[role=dialog], div[role=region]')
    ```

    Expect `null` or an element that holds no form (`.querySelector('form')` is `null`). If an outer wrapper holds the form too, record it and confirm check 12 passes in that compose: the extension treats a dialog that holds the compose as the compose, not as a dialog nested in it, but that layout hasn't been seen in real Gmail.
14. **Send isn't on the safe list (DevTools):** in Gmail in English, then in German, open a new email and a reply with Send & Archive on. For Send, the arrow beside Send and Send & Archive, select the button in the Elements panel (so it's `$0`) and run in the console:

    ```js
    $0.closest('.GS, .Ap, .Hm, .J-Z-I, .J-Z-M-I, .aaA, .wG, img.Ha, img.Hl, img.Hq, .og')
    ```

    It must return `null` for each of them. Anything else means a safe hook sits on or around Send: stop the release and report it. (The list is the page script's `composeSafeArea` and `composeSafe`; keep the two in step.)
15. **Other sites:** a submit on a non-Gmail site still pauses for the plain confirmation, and it's pressed after the OK.
16. **Disconnect:** disconnecting in Collabute revokes the device credential. Flow can't act afterwards.

Record the console reason codes you saw. They show which Gmail checks hold on the real UI.

## Not covered

Known gaps in this release, not treated as Gmail send controls yet:

- **Calendar RSVP buttons** in an invitation email (Yes / No / Maybe) can send a reply email. They aren't treated as submit-like.
- **Gmail's "Unsubscribe"** can send an unsubscribe email for the user. It isn't treated as submit-like.
- **Non-English send buttons outside a compose**, for example Google Chat or Spaces inside Gmail, or a quick-reply box that isn't a compose form. Only Gmail's compose is guarded in every language; elsewhere a send button is caught only by the English submit words.
