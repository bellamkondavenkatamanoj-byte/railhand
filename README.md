# Railhand

An AI workflow automation site: marketing pages, templates, docs, a visual workflow editor and the server that runs the workflows.

## Run it

Needs Node 22.13 or later.

```bash
npm install
```

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

```bash
npm start
```

Then open http://localhost:3000. After `ant auth login`, start with `ANTHROPIC_PROFILE` set to your profile name; the server only turns AI on when it sees `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_PROFILE`. Everything except the AI steps works without it.

| Setting | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | AI steps and "Draw it" |
| `CLAUDE_MODEL` | `claude-opus-5-6` | Model for AI steps |
| `INVITE_CODE` | none | Code people need to create an account. With `SECURE_COOKIES=1` and no code, sign-up is closed |
| `AI_DAILY_LIMIT` | 200 | AI steps per account per day |
| `RESEND_API_KEY`, `MAIL_FROM` | none | Send email step |
| `SECURE_COOKIES` | off | Set to `1` behind HTTPS |
| `PORT`, `DATABASE` | `3000`, `railhand.db` | Listening port and SQLite file |

## Put it online

[Deploy to Render](https://render.com/deploy?repo=https://github.com/bellamkondavenkatamanoj-byte/railhand) reads `render.yaml`. It asks for your Anthropic key, makes an invite code and keeps the database on a disk. The disk needs a paid Render plan. Find the invite code under the service's Environment page.

## Files

- `public/engine.js`: step types, running, validation, layout, AI prompts. Used by both the browser and the server.
- `public/templates.js`, `map.js`, `editor.js`, `store.js`, `main.js`: templates, map drawing, editor, storage, pages.
- `server.js`: accounts, workflows, webhooks, schedules, outgoing requests.
- `test/`: run with `npm test`.

Signed out, the editor is a preview: it runs in the browser and shows messages and requests without sending them.

## Before opening it to the public

- Everyone with the invite code can use your Anthropic key, up to `AI_DAILY_LIMIT` steps a day each. There is no email verification or password reset yet.
- Slack addresses and API headers typed into steps are stored unencrypted in the SQLite file.
- Run one process. Schedules and limits live in memory, and a run in progress is lost on restart.
- Prices, plan limits and the name are placeholders. Plans are not enforced and no payment is wired up.
