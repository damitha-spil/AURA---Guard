# Model and API key settings

SPIL REO supports official subscription CLIs (`antigravity-cli`, `claude-cli`, `opencode-cli`), Anthropic API (`anthropic-api`), and **15 HTTPS OpenAI-compatible API providers** (`openai-api`, `gemini-api`, `openrouter-api`, `deepseek-api`, `mistral-api`, `groq-api`, `xai-api`, `zai-api`, `perplexity-api`, `together-api`, `fireworks-api`, `cerebras-api`, `huggingface-api`, `nvidia-api`, `ollama-cloud-api`) without hand-editing files.

## Where each value comes from

For every value, the first of these that is set wins:

1. Environment: `QSB_<NAME>`, then `AURA_GUARD_<NAME>` (`BRAIN`, `MODEL` for the API model, `CLI_MODEL` for the plan model). Keys use each provider's env var (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `ZAI_API_KEY`, `PERPLEXITY_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY`, `CEREBRAS_API_KEY`, `HF_TOKEN`, `NVIDIA_API_KEY`, `OLLAMA_API_KEY`).
2. `data/settings.json` (this machine, written by **Settings -> Providers** or `brain backend` / `brain model`).
3. `guard.config.local.json`, the `brain` section.
4. Built-in default: backend `auto` (tries `anthropic-api`, `claude-cli`, `antigravity-cli`), model `claude-sonnet-5-5` (API) or `sonnet` / `gemini-4-neon-medium` (CLI plan).

`data/settings.json` holds provider settings and selected models cleanly per machine (`settings.json.bak` keeps the prior copy). It never stores plaintext API keys.

## The model list

`roles/models.json` lists built-in models (plus live `GET <base>/models` discovery for configured OpenAI-compatible providers in `engine/src/brain/providers.ts`). Custom model ids are validated against `MODEL_ID_RE` (letters, digits, and `. _ : / -`, up to 120 characters, starting with a letter or digit).

## The API key (and connector tokens)

API keys and external connector tokens (Composio, n8n, Google NotebookLM, Open Notebook, AnythingLLM, Dify, RAGFlow, Obsidian Local REST, Outline, and custom bridges) are stored encrypted, never in plaintext config files:

- **Windows:** DPAPI (`CurrentUser` scope) through PowerShell. The key goes to PowerShell on stdin; the encrypted text is saved in `data/secrets/anthropic.key.dpapi`. It is decrypted for each request and not kept.
- **macOS / Linux:** `security` or `secret-tool`, only if installed, with the key on stdin. Otherwise Guard says to use the `ANTHROPIC_API_KEY` environment variable. (Written to the tools' documented behaviour; not run on those systems.)
- An environment key always wins over a stored one.

What this protects: other users of the computer, and someone who copies the disk. What it does not protect: a program running as the same signed-in user, which can ask Windows to decrypt the key the same way Guard does. Keep the account locked down and use a key with a spending limit.

A key must have no spaces or line breaks, 20 to 300 plain printable characters. No prefix is required. It is never returned by the API, printed, logged or put in an error.

## API (behind the token cookie and the Host/Origin checks)

All replies carry `Cache-Control: no-store`. Request bodies are limited to 4 KB.

- `GET /api/brain` returns `wanted`, `wantedSource`, `picked`, `reason`, `backends[]`, `models {current, sources, catalogue}`, `apiKey {source, storage, canStore}`, `planCli {found, version?, path?}`.
- `PUT /api/brain` with `{backend?, models?}`. `models` values of `null` clear a choice. Returns the same shape as GET.
- `PUT /api/brain/key` with `{key}`. Returns `{ok, source, stored}`; `source` is `env` (with a `message`) when the environment key is set and wins.
- `DELETE /api/brain/key` removes the stored key.
- `POST /api/brain/test` runs one tiny masked call. Returns `{ok, backend, model, ms, error?}`.

## Command line

```
brain models
brain backend <auto|anthropic-api|claude-cli>
brain model <anthropic-api|claude-cli> <model name>
brain key set        (reads stdin or a hidden prompt; never an argument)
brain key status
brain key remove
```
