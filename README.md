# rls-import-builder

Builds open source component libraries' Storybooks for Rocket Launch Studio's design system Lab, so a whole library
can be looked at there as its authors draw it. Plan: `docs/plans/import-engine/README.md` in
RocketLaunchStudio/rls-design-system (ROC-5879; this repo is ROC-5894).

Why a separate public repo: installing and building a library runs its code (its Storybook config, Vite config and
install scripts). That code must never run on a studio Mac, where it could read keys and tokens. Here it runs on
GitHub's throwaway hosted runners, in a repo with **no secrets** and a workflow token with **no permissions**
(`permissions: {}`). Every input is public open source.

## The workflow (`.github/workflows/build.yml`)

Started by `scripts/lab_import.py` in the design system repo with `workflow_dispatch` (`source`, `ref`, `shelf`,
`request`). Inputs reach steps only through `env:`, never inside a `run:` line.

| Job | Runs outside code? | Does |
| --- | --- | --- |
| `build` | Yes | Refuses a ref that is not a tag; checks out the library at the tag; reads how it builds (`builder/detect.mjs`: package manager, Node version, Storybook build script, output folder); installs with dependencies' install scripts blocked unless the library allows them by name; builds; packs the output |
| `check` | No | `builder/check.py`: refuses links, paths leaving the folder, files over 95 MB and builds over 400 MB; drops (and names) hidden files, types the Lab does not serve and paths its content route refuses; adds the in-memory storage shim to `iframe.html`; lists one item per component with its stories as states |
| `crawl` | Yes, in a browser sandbox | `builder/crawl.mjs`: opens every story in a sandboxed frame under the Lab's content header for outside code, records which draw, their console errors and any request that tried to leave the host; one picture per item |

Artifacts (`built`, `checked`, `crawl`) are kept 3 days. The design system's import command downloads `checked` and
`crawl`, checks them again and publishes to the Lab.

## Changing it

Pin every action to a full commit hash, keep `permissions: {}`, never add a secret, and keep inputs out of `run:`
lines. Check the workflow with `zizmor .github/workflows/build.yml` before pushing.

Licence: MIT (this repo's own files). Each library built here keeps its own licence.
