# Contributing to Markbeam

Contributions are welcome. Two things to know before you open a pull request, and one of them
is a legal requirement rather than a preference.

## The licence

Markbeam is **AGPL-3.0-only**. In practice that means:

- Use it, read it, fork it, change it — all fine.
- Run it, modified, as a service other people can reach, and you must offer those people the
  source of your modified version (§13). A link in the interface is enough; the status bar's
  *Source* link is exactly that for markbeam.app.
- There is no version of this you can take closed. That is the point of the choice.

It was **MIT until 2026-09-01**. Anything published before that stays MIT for whoever copied
it; the change binds what comes after.

## Sign your commits — DCO

Every commit must carry a `Signed-off-by:` line. Git adds it for you:

```
git commit -s -m "fix: whatever you fixed"
```

That sign-off is you certifying the [Developer Certificate of Origin](https://developercertificate.org/):
that you wrote the change, or have the right to submit it, and that it may be distributed under
this project's licence. You keep your copyright. Nobody is asking you to assign anything.

A pull request without sign-off cannot be merged — not as a formality, but because the
provenance of every line has to be traceable for the licence to mean anything.

## Pick something to work on

- Issues labeled [`good first issue`](https://github.com/sharjeelfaiq/markbeam/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
  are small and name the file to look at.
- Issues labeled [`help wanted`](https://github.com/sharjeelfaiq/markbeam/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22)
  are larger.

Comment on an issue before you start, so two people do not fix the same thing. Skip an issue that
is already assigned.

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems
privately, as [SECURITY.md](SECURITY.md) describes, never in a public issue.

## Set up

You need Node 22 or later (`.nvmrc` holds the version CI uses), npm, Git and Google Chrome.

Fork the repository on GitHub, then:

```
git clone https://github.com/YOUR-USERNAME/markbeam.git
cd markbeam
git checkout -b short-name-for-your-change
npm install
npm run dev
```

The app opens at <http://localhost:5173>. Nothing needs to be configured: no `.env`, no account
and no token. `.env` is only for the live sync checks described in the README.

The tests start your own copy of Chrome and look for it at its usual Windows path. On macOS and
Linux, or if Chrome is somewhere else, set `CHROME_PATH` in the terminal that runs the tests:

| System | Command |
| --- | --- |
| macOS | `export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"` |
| Linux | `export CHROME_PATH=/usr/bin/google-chrome` |
| Windows (PowerShell) | `$env:CHROME_PATH = "C:/path/to/chrome.exe"` |

If port 5173 is taken, Vite picks another one and prints it. Set `MARKBEAM_URL` to that address
before you run the tests.

While you work, run only the suites you need: `npm test -- trash` runs those with "trash" in
their name. The README's *Architecture* section says what each file in `src/` does.

## Before you open the pull request

Read **`CLAUDE.md`**. Several parts of this codebase look arbitrary and are not, and each is
documented with the failure that produced it — the Mermaid render-version guard, the deliberate
inconsistency in how dependencies load, why the PDF exporter depends on `html2canvas-pro` rather
than `html2canvas`, and why `src/styles/preview.css` is parsed twice. Changing one of those
without knowing why it is there produces a bug that looks unrelated to your change.

Then:

```
npm install
npm run dev          # in one terminal
npm test             # in another — every suite must pass
```

`npm test` drives real Chrome against the running dev server, running suites four at a time.
There is no linter. If a suite passes alone but fails alongside others, that is a real
isolation bug — fix it, or mark it exclusive in `tests/run.mjs`; do not quietly serialise the
runner back. `MARKBEAM_CONCURRENCY=1` is for bisecting, not for shipping.

**Write the failing test first, and watch it fail.** A test that passes before *and* after your
change proves nothing, and this repo has been caught by exactly that: a Mermaid test used a 45ms
typing delay against a 150ms render debounce, so no intermediate render ever fired and the test
passed against known-broken code. Only the before/after comparison caught it.

Two more house rules worth stating, because breaking them is silent:

- **Never add a `[data-theme="dark"]` override to a component stylesheet.** Add a token to
  `src/styles/tokens.css`. The PDF exporter produces a light document by setting
  `data-theme="light"` on a cloned DOM, and an override defeats it.
- **Never edit source while a browser test is running.** Vite hot-reloads mid-run and gives you
  results that look real and are not.
- **Wait for state, never for a duration.** Use `ready(page)` and
  `waitFor(page, predicate, label)` from `tests/lib.mjs`; a bare `sleep()` is both slower and
  less reliable than the thing it stands in for. An unlabelled wait that never settles costs a
  run that hangs and prints nothing, which has happened here. If a `sleep()` genuinely has to
  stay — a debounce, a fuse — say in a comment what it waits for and why that is not
  observable.

## What gets merged

Anything that makes the editor better for people who write Markdown all day, with a test that
proves it. The backlog in `docs/tasks.md` is ordered by priority and records the reasoning
behind every completed change — it is the best guide to what this project considers worth doing
and how carefully it expects things to be done.

If you are unsure whether an idea fits, open an issue before building it.

## Open the pull request

Push your branch to your fork and open a pull request against `main`. `CLAUDE.md` says that work
happens directly on `main`; that describes the maintainer's own workflow, not yours.

Keep it to one fix or feature, fill in the template, and link the issue it closes. CI builds the
app and runs every suite. On your first pull request the run may wait until the maintainer
approves it.

The maintainer merges. A merge to `main` that passes CI is deployed to
[markbeam.app](https://markbeam.app), so expect careful review.
