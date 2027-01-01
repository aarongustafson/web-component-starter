# Share-card scaffold

Use this directory to build a repeatable image of the real component, not a
screenshot of its documentation. The starter provides the capture mechanics and
series styling; each component owns its example and the state being shown.
Nothing captures, uploads, or publishes automatically.

## Author the example

Edit `index.html` to import the local component and show a small, realistic
example. Keep navigation, code blocks, headings, and unrelated controls out of
the artwork. Use `.share-card-stage` and `.share-card-panel` for one panel.
Add `data-panels="two"` to the stage for a paired comparison.

Load component-specific capture styles after `theme.css`. Override the
`--share-card-*` tokens there when needed; don't edit the shared theme just to
style one component. Keep production and managed demo-shell files unchanged.

In `capture.mjs`, replace the `setup` error with real interactions and
assertions. Wait for custom-element registration and meaningful rendered
output, not just a timeout. For example, select a real option and assert the
resulting count, or seek a real audio element and assert its progress. Never
redraw generated UI or replace component behavior with a mock.

Write meaningful `altText`, and record fictional fixtures and their source.
Declare the exact font specifications used. The shared theme uses local
**Arial** and **Arial Bold**, without redistributing either font. The capture
fails if a declared font isn't available. Use `fonts: []` only for artwork
without text.

The initial scaffold deliberately refuses to export until `setup` is authored.
It isn't a ready-made card or proof that enhancement works.

## Capture

Install the component's locked development dependencies and the Chromium
browser matching its declared Playwright version. Serve the repository root
from an HTTP server bound to `127.0.0.1`.

In the private workspace, use its server manager from the workspace root:

```sh
npm run servers:status -- COMPONENT-NAME
npm run servers:start -- COMPONENT-NAME
```

From the component repository root, pass the returned base URL:

```sh
node share-card/capture.mjs http://127.0.0.1:PORT
```

The capture also works outside the workspace with any equivalent local server.
It opens `/share-card/`, avoiding static-server redirects from `index.html`
that can break relative asset URLs.

`capture-core.mjs` uses a fresh Chromium context, a 1280 x 640 viewport, 2x
device scale, `en-US`, UTC, light colors, and reduced motion. It checks declared
fonts, image decoding, overflow, console errors, page exceptions, HTTP errors,
and failed or external requests. Component readiness and state assertions stay
in the local `setup` function.

External HTTP and WebSocket connections are blocked. Same-origin WebSockets
pass through to the local server; `setup` must assert the required state for
ongoing local connections.
The fresh Chromium context grants local-network access only to the loopback
page origin so local sockets still work when HTTP responses are intercepted.
All HTTP redirects are refused before following them, including same-origin
redirects. Use direct local URLs for the page and its assets.

Dedicated and shared workers aren't supported during capture. The runner adds
a separate `worker-src 'none'` Content Security Policy alongside any authored
policy; worker creation fails the capture before worker scripts or sockets can
run. Service workers are also disabled. Page and popup WebSockets still support
same-origin connections. This restriction applies only to capture, not the
component's production behavior.

The pointer starts in an empty margin before `setup`. Setup may move it to
establish a hover-dependent state; the runner won't move it away afterward.

Image checks cover visible, in-viewport images, including nested open shadow
roots; hidden and off-canvas images aren't decoded. Content inside closed shadow
roots still needs component-owned readiness assertions. Requests already
started by loading or setup must settle before capture, with another check
before export. Each settling check has a 10-second limit and reports the
pending URLs on timeout; failed checks leave existing image exports untouched.
This doesn’t wait for arbitrary future timers or replace meaningful setup
assertions.

Navigation, font readiness, and image decoding also have 10-second deadlines.
Navigation errors report pending request URLs; decode timeouts identify the
unfinished images. These failures preserve existing exports.
Upstream HTTP fetches also have their own finite timeout, so a failed request
cannot keep downloading while setup continues. Image resizing runs in a separate
blank page without weakening the composition's Content Security Policy.

Exports are staged together before replacing existing regular files. If a
replacement fails, the runner restores the previous set. Non-file targets are
rejected without replacing artwork. If restoration itself fails, the error
reports the staging directory containing recovery files. Replacement isn't
atomic across all three paths; don't run concurrent captures into one directory.
If cleanup fails after all replacements succeed, the exports remain installed
and the command warns with the staging path instead of reporting export failure.

After those assertions pass, it exports:

- `hero@2x.png`: opaque 2560 x 1280 master.
- `hero.png`: opaque 1280 x 640 PNG, strictly below 1,000,000 bytes.
- `preview.png`: 640 x 320, downsampled from the final image.

The command reports the actual Chromium version, alt text, dimensions, and byte
counts. Record the version and local setup with the finished card. Inspect both
the final image and preview after regeneration; automated checks don't
establish accessibility conformance or assistive-technology behavior.

Stop only previews you started, using the workspace manager when applicable:

```sh
npm run servers:stop -- COMPONENT-NAME
```

## Ownership

`capture-core.mjs` and `theme.css` are exact starter copies. `index.html`,
`capture.mjs`, local styles, fixtures, and this README become component-owned
when scaffolded. Preserve useful local explanations and alt text.

The workspace scaffold command never overwrites an existing `share-card`
directory. Its `--check` mode compares only the two shared files; it doesn't
validate the example, capture images, or update anything.

After reviewing and committing the card, use the workspace's guarded category
to enroll its shared tools:

```sh
npm run resources:sync -- COMPONENT-NAME --category share-card --dry-run
npm run resources:sync -- COMPONENT-NAME --category share-card --browser
```

First enrollment requires exact, tracked starter copies of the runner and
theme. The command generates `share-card/shared-source.json` with the starter
revision and hashes. Later updates verify that baseline before writing, and
refuse local drift. Don't create or edit the receipt manually.
Only those two shared files and the receipt are managed; authored capture
files and generated images stay local. Sync doesn't regenerate or inspect
images. The component's capture command remains usable without the wrapper.

Keep this directory out of runtime packages. The starter's explicit npm
published-file list already excludes it.
