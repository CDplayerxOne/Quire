# Mockups

These are the reference screens for Quire's v1 UI, in the "black, white and one ribbon" direction. They're exported from the design canvas so agents and reviewers can read the exact markup, colours and copy without access to the canvas.

**Canvas (private to the owner; ask for access):** https://claude.ai/artifact/CXdvV3eQLNLzY15gQA1fr3, page **Direction v2**. The canvas also keeps the superseded v1 screens and navigation explorations for history. Don't build from those.

## Files

| File | Screen | Shows |
|---|---|---|
| `identity.dc.html` | Identity | Logo on black and white, small sizes, lockup, dark and light palettes, type sample |
| `doc-dial.dc.html` | Doc dial (interactive) | Circular dial on the Docs icon: scroll to turn, type to filter, click to open; section markers |
| `01-doc-read-mode.dc.html` | Doc, read mode | Rail, top bar, section markers, reading column, citation popover, an address-split widget |
| `02-lens-and-thread.dc.html` | Lens on + thread | Source underlines, stale section, thread count, an open Ask thread, orphaned threads |
| `03-compose-diff.dc.html` | Compose | Proposed text edit and new widget as diffs; the Compose panel with Pin session |
| `04-stacks.dc.html` | Stacks | Source table with statuses; GitHub repo set to **Source** vs **Link only** |
| `05-new-doc.dc.html` | New doc | "What should this doc be?", source picker, preview of streaming build |
| `06-phone-light.dc.html` | Phone, light theme | Read-only doc, reading progress, Contents / Lens / Ask bar |

## How to use them

- They are **reference, not code**. Each file is a canvas component: HTML inside `<x-dc>` with `{{ }}` bindings, plus a `DCLogic` script, and it needs the canvas runtime (`support.js`) to render. Don't import or copy them into `frontend/`. Rebuild the UI with React components and the tokens in [../DESIGN.md](../DESIGN.md).
- Treat [../DESIGN.md](../DESIGN.md) as the rules and these files as examples. If they disagree, DESIGN.md wins. Raise the mismatch in your PR.
- Sample content (a CS 341 study guide, the `cs341-course/*` repos) is placeholder. Don't ship it.
- To change a design, update the canvas first, then re-export the changed file here in the same PR as the code.
