# Agent instructions

Read [the demo editing guide](demo/README.md) before changing demos or their tests.
Author examples in [examples/](examples/README.md), then run
`npm run examples:build`; do not edit the generated demo pages, example styles,
behavior entry point, or catalog. Keep public runtime dependencies explicit in
`examples/index.json` and npm package publication separate from Pages staging.

- Shared demo assets and tests come from
  [web-component-starter](https://github.com/aarongustafson/web-component-starter).
  In a component repository, do not edit those copies or bypass their drift checks.
- Fix shared layout, colors, focus, code enhancement, and common test behavior
  in the starter, then propagate the validated files. Do not mask shared defects
  with component-local overrides.
- Keep component examples, translations, runtime code/styles, and
  component-specific regression tests local. Preserve progressive enhancement,
  native keyboard behavior, and authored content.
- Keep Custom Elements Manifest metadata selective and behavior-focused. Document
  only native attributes the runtime genuinely uses, preserve API provenance
  with `inheritedFrom`, and follow the manifest guidance in
  `WEB-COMPONENTS-BEST-PRACTICES.md`. Keep source/JSDoc and manifest descriptions
  synchronized and add a focused contract test for manifest changes.
- Work on a feature branch. Write a focused failing regression test first, then
  implement and run the applicable lint, unit, and browser checks. Do not weaken
  shared tests or edit provenance to obtain a pass.
- Do not change versions, publishing automation, tags, or releases without
  explicit direction.
- Keep Pages artifact upload in a build job and deployment in a separate job
  with `needs: build`. Same-job lookups can race artifact publication; retrying
  that job also repeats the upload and can produce duplicate artifacts
  ([upstream issue](https://github.com/actions/deploy-pages/issues/451)).

When working in a checkout that includes `SETUP.md`, follow that guide for
template setup changes. Generated components retain this file and the
demo guide, but do not retain the one-time setup material.
