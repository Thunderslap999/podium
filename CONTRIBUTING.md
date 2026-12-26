# Contributing

1. For anything larger than a small fix, open an issue first.
2. Fork the repository and create a branch from `main`.
3. Run `npm install`, then try the app with `npm start -- examples/demo.html`.
4. Run `npm test` before you open a pull request. It opens full-screen windows for about 20 seconds and does not use the microphone.
5. Describe what changed and how you tested it. Add a screenshot for interface changes.

## Guidelines

- The app uses plain JavaScript with no framework or bundler.
- Keep `contextIsolation` and `sandbox` on. New calls from the interface must be added to the lists in `src/ui-preload.js`.
- Never write to the user's HTML file.
- Add user-visible changes to `CHANGELOG.md` under "Unreleased".
