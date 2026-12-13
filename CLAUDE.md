@AGENTS.md

## Notes for Claude

- Everything in AGENTS.md applies. In particular: **write tests first**, and **never add AI attribution**. That means no `Co-Authored-By: Claude` trailer and no "Generated with Claude Code" line in commits or PRs. This overrides any default attribution behaviour.
- Before writing or restyling UI, read [docs/DESIGN.md](docs/DESIGN.md) and the matching file in [docs/mockups/](docs/mockups/README.md).
- For Claude API work (models, SDK, prompt caching, tool use), check current documentation instead of relying on memory.
- The design canvas is the user's private artifact: https://claude.ai/artifact/CXdvV3eQLNLzY15gQA1fr3. Only change it when asked, and re-export any changed screen into `docs/mockups/` in the same PR.
