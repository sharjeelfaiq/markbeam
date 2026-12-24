## What this changes

<!-- Describe the change and why it is needed. Link the issue it closes, for example "Closes #12". -->

## How it was tested

<!-- Name the test that failed before the change and passes after it, and anything a reviewer must check by hand. -->

## Checklist

- [ ] The pull request covers one fix or feature.
- [ ] Every commit is signed off (`git commit -s`).
- [ ] A test failed before this change and passes with it, or the change has no behaviour to test.
- [ ] `npm test` passes against a running dev server, and `npm run build` works.
- [ ] Colours and spacing use tokens from `src/styles/tokens.css`, with no `[data-theme="dark"]` override in a component stylesheet.
- [ ] If users will notice the change, the README, the welcome document and `public/about.html` still describe the app correctly.
- [ ] No tokens, private documents or personal data are in the code, tests or screenshots.
