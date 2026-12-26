# Security

Only the latest version on `main` receives fixes.

## Reporting a vulnerability

Please do not open a public issue. Use **Security > Report a vulnerability** on the GitHub repository, and include the steps to reproduce it.

## What to know when opening decks

An HTML deck is a web page and runs its own scripts. Podium runs it in a sandbox, without access to Node.js, the microphone or the camera, and blocks new windows and navigation to other pages. The deck can still load content from the internet, so only open decks you trust.
