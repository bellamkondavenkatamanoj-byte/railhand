# Railhand

An AI workflow automation site: marketing pages, templates, docs, a visual workflow editor and the server that runs the workflows.

## Run it

Needs Node 22.13 or later.

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:3000. No key is needed: AI steps use a small model that runs inside the app.

## The AI

The server picks the first of these that is set up:

1. **Claude** (paid): `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`. With a login, also set `ANTHROPIC_PROFILE` to your profile name.
2. **A free AI service** in the OpenAI format: `FREE_AI_URL`, `FREE_AI_MODEL` and, if it needs one, `FREE_AI_KEY`. For Ollama on your own machine the address is `http://localhost:11434/v1`.
3. **The built-in model** (free, private): a text classifier for billing, bug, sales, praise, idea and other, which also learns from examples typed into a Classify step. Extracting and writing are done with rules, not a language model.

The classifier got 47 of 60 (78%) right on the final hand-written test and 425 of 500 (85%) on real messages held back from training. It confuses bugs and ideas most often. Six numbers per word are kept from GloVe word vectors, so it copes with words it was not trained on. Part of the training text is written for this project; the rest is Banking77 (PolyAI, CC BY 4.0), CLINC150 (Larson et al. 2019, CC BY 3.0), Sentiment Labelled Sentences (Kotzias et al. 2015) and NLBSE 2024 issue titles. Check those terms before selling a product trained on them.

To see it work, and to download the data and train it again:

```bash
npm run demo
```

```bash
npm run data && npm run train
```

| Setting | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | Use Claude for AI steps |
| `FREE_AI_URL`, `FREE_AI_MODEL`, `FREE_AI_KEY` | none | Use a free AI service |
| `CLAUDE_MODEL` | `claude-opus-5-6` | Model for AI steps |
| `INVITE_CODE` | none | Code people need to create an account. With `SECURE_COOKIES=1` and no code, sign-up is closed |
| `AI_DAILY_LIMIT` | 200 | AI steps per account per day |
| `RESEND_API_KEY`, `MAIL_FROM` | none | Send email step |
| `SECURE_COOKIES` | off | Set to `1` behind HTTPS |
| `PORT`, `DATABASE` | `3000`, `railhand.db` | Listening port and SQLite file |

## Put it online

[Deploy to Render](https://render.com/deploy?repo=https://github.com/bellamkondavenkatamanoj-byte/railhand) reads `render.yaml`. It makes an invite code and keeps the database on a disk. The disk needs a paid Render plan. Find the invite code under the service's Environment page.

## Files

- `public/engine.js`: step types, running, validation, layout, AI prompts. Used by both the browser and the server.
- `public/templates.js`, `map.js`, `editor.js`, `store.js`, `main.js`: templates, map drawing, editor, storage, pages.
- `public/brain.js`, `model.js`: the built-in AI and its trained weights.
- `train/`: training data, training, test sets and demo.
- `server.js`: accounts, workflows, webhooks, schedules, outgoing requests.
- `test/`: run with `npm test`.

Signed out, the editor is a preview: it runs in the browser and shows messages and requests without sending them.

## Before opening it to the public

- Everyone with the invite code can use your AI key if you set one, up to `AI_DAILY_LIMIT` steps a day each. There is no email verification or password reset yet.
- Slack addresses and API headers typed into steps are stored unencrypted in the SQLite file.
- Run one process. Schedules and limits live in memory, and a run in progress is lost on restart.
- Prices, plan limits and the name are placeholders. Plans are not enforced and no payment is wired up.
