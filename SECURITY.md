# Security policy

## Reporting a problem

Please report security problems privately, not in a public issue. Use **[Report a vulnerability](https://github.com/sharjeelfaiq/markbeam/security/advisories/new)** on the repository's Security tab. If that button is not available, contact the maintainer, [@sharjeelfaiq](https://github.com/sharjeelfaiq), using the contact details on their GitHub profile.

Include:

- what an attacker could do, and what they would need first
- the steps or the Markdown that show it
- the browser, and whether you saw it on markbeam.app or in a local copy (with the commit)

Never include a working access token or someone else's document. No response or fix time is guaranteed.

## What is supported

The version live on [markbeam.app](https://markbeam.app), which is built from `main`. Older commits do not get separate fixes.

## Where a problem would matter most

- **Script running from a document.** Markdown from a share link, an opened file or a repository is untrusted. The preview passes through DOMPurify, and `vercel.json` sets a content security policy.
- **Access tokens.** A GitHub or GitLab token stays in memory unless the user ticks *remember on this device*, which stores it in that browser's local storage. See `src/remoteAuth.js`.
- **Document text leaving the browser** in any way the user did not ask for.
