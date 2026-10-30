// Copied from collabute-desktop (scripts/sync-desktop-agent.mjs). Edit there, then sync.
// Does the page look like a sign-in wall? Used to tell the agent a sign-in is
// needed (signInRequired) and to finish browserWaitForUser({reason: "sign_in"})
// automatically once the user is through.

export interface SignInSignals {
  url: string;
  hasVisiblePasswordField: boolean;
  // A short sample of the page's visible text.
  pageText: string;
  // Visible text/select fields. A password field on a long form (an
  // application with "create a password") isn't a sign-in wall.
  visibleFieldCount?: number;
}

// Sign-in and sign-up pages: email, password, maybe name and confirm.
const SIGN_IN_MAX_FIELDS = 6;

const SIGN_IN_URL =
  /(^|[./-])(login|signin|sign-in|log-in|auth|sso|oauth|account|accounts)([./?#-]|$)/i;

const SIGN_IN_TEXT =
  /\b(sign in|sign-in|log in|log-in|login|continue with (google|apple|microsoft|github|email|linkedin)|email address|enter your (email|password)|forgot (your )?password|one-time code|verification code|magic link)\b/i;

export function looksLikeSignIn({
  url,
  hasVisiblePasswordField,
  pageText,
  visibleFieldCount,
}: SignInSignals): boolean {
  if (
    hasVisiblePasswordField &&
    (visibleFieldCount === undefined || visibleFieldCount <= SIGN_IN_MAX_FIELDS)
  ) {
    return true;
  }
  let target: string;
  try {
    const parsed = new URL(url);
    target = `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return false;
  }
  return SIGN_IN_URL.test(target) && SIGN_IN_TEXT.test(pageText);
}
