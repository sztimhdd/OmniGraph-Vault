# VitaX public reader release

This directory tracks the December 12, 2026 deployed reader independently of the older repository snapshot. The API serves the desk only when the operator has explicitly enabled remote article access and the site's public and article databases belong to this release.

## Release layout

Place the contents of this directory's `code/` within the existing immutable release layout. Each package has sibling `site/`, `public.sqlite`, `articles.sqlite`, `manifest.json` and `receipt.json`. Keep the existing media mount. Use Python 3.12 with SQLite FTS5 and the reader environment. The index is local derived data.

From a staged release's `code/` directory, run `python -B -m vitax.desk.catalog` before promotion. This validates the release and snapshot, creates the index in the release root, and replaces the previous index only after integrity checks. Use the existing VitaX publisher for promotion and rollback. Check the homepage, `/desk/today`, `/desk/search`, `/api/health`, `/library`, and `/digest/status.json` after restart.

## Producer and desktop integration

`producer.patch` is a unified diff against the corresponding deployed versions, identified by `base.sha256`. Apply the two credit translation script changes on the desktop. The export, media, refresh, publishing and Wiki changes belong on the producer. Check applicable hashes and run `git apply --check` against the matching sources before applying. The patch expects the existing publisher, Digest bundle and cache/receipt contracts. Apply the reader code with the publisher change so its staging and smoke checks can find the desk.

## Verification

Run `python smoke.py https://your-reader-host` against a published package to verify the read paths. Search and topic lookup use the local index. The ten-minute desk uses source dates, groups versions by stable publisher identity and keeps read state, followed queries and bookmarks in the browser. A copied passage includes a version hash so changes can be detected when reopening it.
