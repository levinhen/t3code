# Text generation models

T3 Code uses an LLM for lightweight background text tasks: thread titles, branch names, commit messages, PR titles/descriptions, voice transcript cleanup, and translating a turn (the translate button under an agent's reply translates what it wrote that turn into the app's language). Configure the default in **Settings → Threads → Text generation model** (overridable separately in **Settings → Source control & issues** and **Settings → Voice**).

By default, a coding agent handles these tasks by starting a session per request. Adding a dedicated **text generator** API is usually much faster and cheaper.

## Add a text generator

Open **Settings → Providers → Text generators → Add generator** (**Add text generator** on mobile; stored per environment; API keys support [Secrets](./secrets.md)):

- **OpenAI** or **Anthropic**: Enter an API key.
- **OpenRouter**: Enter an OpenRouter API key to use any model it serves.
- **Custom (OpenAI-compatible)**: Enter a base URL (e.g. Ollama at `http://localhost:11434/v1` or LM Studio—`localhost` resolves on the environment's server).

Click **Test** beside a model picker to verify the key works, or **Show models** to refresh the catalog. On mobile, **Test** and **Models** are on the generator's own page; pull the list down to refresh it. Disabling or removing a generator falls back to the environment's default text generation model.

## Translate with a machine translation service

A turn can also be translated by Google Translate or Azure Translator instead of a model. Add your keys under **Settings → Providers → Translation → Add service**, then set **Translate with** to **Machine translation**. T3 Code tries the services that are on from the top down and moves to the next when one fails (a used-up free quota, for example), so you can stack free tiers. Code, links, and URLs are sent as placeholders and stay as written; a line whose code or links the service still mangles after a retry stays untranslated. Messages already written in the app's language aren't sent. Use **Test** in a service's menu to check its key.

T3 Code only spends free allowances. It counts the characters it sends with each key and skips a service once a turn would take it past 90% of that service's free monthly allowance (Google's monthly credit, Azure's Free (F0) tier); each service's row shows this month's count. It can't see what other apps send with the same account, and it can't tell a paid Azure resource from a free one, so use free-tier keys for translation only.

## Translate a thread automatically

To read an agent's notes while it works, turn on **Translate agent messages automatically** in the thread's menu (click the thread title, right-click the thread, or search the command palette; in the mobile app, long-press the thread in the list). Each agent message is then translated once it finishes, below the message, and the turn's translate button steps aside. The switch belongs to the thread on this device, since the translation follows this device's app language. Messages already written in that language are skipped, and the server keeps finished translations for 30 days, so reopening the thread or reading it on another device doesn't spend characters again.

## Translate a question

When an agent stops to ask you something, the question card has a translate button in its header. It shows the questions and options in the app's language in place of the agent's wording, and the button switches back to the original. In threads that translate automatically, questions arrive translated. Your answer still goes back to the agent as the option it wrote.

## Limitations

- **Review guides** always require a coding agent (Codex or Claude), not a text generator—choose one under **Settings → Source control & issues → Review guide model**.
- A [managed policy](./managed-policy.md) that restricts providers also disables text generators.
