# Argos

Visits and errors of the site go to Argos (self-hosted): project `dpeluchedev/cameraman`
(id `135785037`), app `landing`. The Mac and iPhone apps send nothing.

Code: `src/site/Argos.astro` (rendered by `src/site/chrome/SiteFooter.astro` on every page),
`src/site/argos.ts` (the browser half) and `src/site/argos-release.mjs` (release and environment).

## Configuration

| Variable | Where | What |
|---|---|---|
| `PUBLIC_ARGOS_DSN` | Vercel, Production and Preview | Ingest key of the `landing` app. In the page by design, but never in the repo |

Without it the pages ship no Argos code at all, so local builds and CI send nothing.
A Vercel production deploy reports as `production`, a preview as `staging` and anything else as
`development`. The release is `landing@<first 12 characters of the commit>`.

## What is tracked

- Pageviews (with campaign tags and `?ref=`), reading time, scroll depth and web vitals.
- `outbound_click`, which includes the download links to GitHub, and `file_download`.
- `not_found` on the 404 page.
- Uncaught errors, through Sentry's SDK, without breadcrumbs: no clicks, keys, console or requests.
  It loads when the browser is idle.

## Consent

Nothing is tracked until the visitor accepts the notice (`src/site/Argos.astro`, texts in
`src/site/consent.json`). No answer counts as a no. The SDK keeps the answer in `argos.consent`.

- Do Not Track and Global Privacy Control count as a no, even over an earlier yes. The notice and
  its button are not shown.
- "Visit measurement", at the bottom of every page, opens the notice again.
- A later no also removes the IDs that were saved.

The "This website" section of `src/content/pages/<locale>/privacy.json` describes all of this:
change both together, and its date.

## Not covered

- Visitors who decline or do not answer are not counted at all. Counting them without storing
  anything needs changes in the Argos server, dashboards and SDK; proposed, not started.
- Visits of AI agents (ChatGPT, Claude) do not run the script. They need a Vercel middleware, as in
  `dpeluche-landing`.
- Source maps are not uploaded, so production stack traces stay minified.
- The site sets no Content-Security-Policy. If one is added, `connect-src` needs the host of the DSN.

## Check an install

`npx --no-install argos doctor` reads the code; after a deploy, `argos_setup_check` in the Argos MCP
says what arrives.
