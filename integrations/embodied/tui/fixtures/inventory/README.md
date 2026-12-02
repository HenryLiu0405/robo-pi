Output of `python -m pi_embodied inventory --json --skill examples/reach-feedback`, run from
`integrations/embodied` in a shell with no model credentials set, so every profile reads as not ready (matching
`../doctor/macbook-pro.json`). Regenerate it after changing the packaged Skills, the official Tools, the example
bundles or `models.json`:

```sh
cd integrations/embodied
env -u GEMINI_API_KEY -u AZURE_OPENAI_API_KEY -u AZURE_OPENAI_BASE_URL \
  python -m pi_embodied inventory --json --skill examples/reach-feedback > tui/fixtures/inventory/default.json
```
