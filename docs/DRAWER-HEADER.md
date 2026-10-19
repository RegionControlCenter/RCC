# Right drawers below the main header

Request: Telegram 48485, 2026-10-19.

- Mail advanced detail and edit drawers start at `--os-header-height`, the same token that sizes the main shell header.
- Their backdrop starts at the same boundary, so it does not dim or intercept the header.
- The shell header's flex basis also uses its height token; the inherited Clarity flex basis must not make its rendered height differ from the drawer boundary.
- Native Argo CD resource details use the header token instead of a separate pixel offset.
- Existing shared `os-panel` and application preview placement, drawer widths, bottom anchoring, scrolling, close behavior and confirmation dialogs are unchanged.
- Only the reviewed web deployment changes. Mail data, backend, authentication, signed plugins and original embedded applications are preserved.

Validate desktop and mobile drawer/backdrop geometry against `os-shell > .main-container > header.header`, including an overridden header token, bottom alignment, scrolling and closing.

Deployment continues through content-bound validation, signed review and the existing Argo CD application. The publisher accepts request 48485 only for the RCC web deployment and this guide.
