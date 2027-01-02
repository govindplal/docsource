# How docsource works

The technical side. To use docsource or set it up, the [README](../README.md) is all you need

```
 X, Instagram ──── extension, Add, export ─┐
 Web pages ─────── extension, phone share ─┤     ┌────────── GitHub Actions: sync ──────────┐
 Notion ────────── read by the sync ───────┼──▶  │ inbox in R2 → fetch → AI → search index  │
 Google Drive ──── script in your account ─┤     └────────────────────┬─────────────────────┘
 Files, notes ──── Add, AI agents ─────────┘                          ▼
                                 Cloudflare Pages site (password)  ◀── R2, D1, Vectorize
                                 and /mcp for AI agents
```

| Part | Where | What it does |
|---|---|---|
| The site | `site/`, `functions/`, `lib/` | Plain HTML, CSS and JS, with Cloudflare Pages Functions for the password, the API and the media |
| The sync | `pipeline/`, `.github/workflows/sync.yml` | Runs hourly, and right after you save something or a Drive file arrives. Fetches, reads, sorts and indexes |
| Storage | R2 bucket `docsource` | Media, documents, the library file and your choices. Private: nothing personal is in this repo |
| Search | D1 and Vectorize | Words and meaning |
| Bigger AI jobs | `cloud/`, on Modal | Watching posts a batch at a time and your rules, Claude in the chat, starting the hourly sync, and clearing a large backlog |
| The extension | `extension/` | Sends saves from your own signed-in Chrome |

## Fetching

X posts come through the public FxTwitter API, Instagram posts through yt-dlp's Instagram client, both logged out, so only public posts can be fetched. Four posts at a time, for up to five and a half hours a run; Instagram requests go one at a time, a few seconds apart. A post that can't be fetched after 5 tries stays as a note with its link

## The AI

Whisper for speech and Gemma 4 for words and pictures, on Cloudflare Workers AI through the site's own binding (`functions/api/sort-ai.js`), within the free 10,000 neurons a day. It reads the caption first, and only looks at the pictures and listens to the video when the caption isn't enough. With Modal set up, the sync only reads captions, so a new post has a title and a category within the hour, and the ones that need more are flagged and watched there together (see [Watching, on a GPU](#watching-on-a-gpu)). A post nobody has looked at after two days is done by the sync. Categories and the question it's asked are in `pipeline/sorting.py`

A post it keeps as text has its pictures and videos in the bin. Nothing is moved: being shown as text, after the AI looked at them and not just the caption, is what puts them there (`mediaBinned` in `site/app.js`), so showing the post as media again takes them out. The sync tells What was done about each new one (`say_kept_as_text` in `pipeline/run.py`). Deleting them writes the post to `media` in `data/deleted.json`, and the next sync removes the files and keeps the post, its text and what was said in the video

For a large backlog there are two faster ways:

- **Your laptop:** the site's "Sort on this computer" page uses Gemini Nano, built into Chrome, and Whisper. It needs Chrome 148+, 22 GB of free disk, and a GPU with more than 4 GB of memory or 16 GB of RAM
- **A Modal GPU:** Actions → **AI backlog (Modal)** → Run workflow. It skips what's sorted already

## Web pages

`pipeline/web.py`. The extension sends the page as you see it; from a phone only the address arrives and the sync opens the page, with Chrome when it needs its scripts. trafilatura takes the text out from between the menus and ads. The AI then says whether it's an article or a site, writes the note and lists what's inside. The text is kept either way, so the choice can be switched on the site. `/share` (`functions/share.js`) is what a phone's share menu opens

## Documents

- **Notion** (`pipeline/notion.py`): each sync lists every page the token can see, and reads new and edited ones. Nothing is written to Notion
- **Google Drive** ([`site/drive-sync.gs`](../site/drive-sync.gs)): runs in your own Google account, so no Google key is stored here. It sends only what's in a Drive folder you own named `docsource`, and the folders inside it. The site hands it out with its token filled in. [`drive-sync.appsscript.json`](../site/drive-sync.appsscript.json) keeps it to reading
- `pipeline/extract.py` reads PDF, Word, PowerPoint, Excel, EPUB, HTML, CSV, Markdown and text. Scanned PDFs have no text in them, and pictures inside documents aren't read

## AI agents (MCP)

`functions/mcp.js`, at `/mcp`, with the tools in `lib/tools.js`. It speaks the 2026-07-28 protocol and the earlier ones. Sign-in is OAuth with PKCE (`lib/oauth.js`); tokens are stored only as hashes (`lib/agents.js`)

- **Reading:** `search`, `get`, `recent`, `count`, `connections`, `lists`, `overview`, `picture`, `recall`, `working_on`. `search` ranks and leaves weak matches out; `recent` and `count` are exact, with the same filters
- **Changing:** `save_note`, `update_note`, `tag`, `add_to_list`, `connect`, `move_to_bin`, `restore`, `save_link`, `remember`, `forget`

Agents read from D1, where the sync keeps a short card for each thing: the whole library file is too big to open on every call

## The chat

`site/chat.js` → `functions/api/chat.js`, and then one of two answers. Claude goes first if it's connected. If it can't answer (its limit is reached, the token has expired, it can't be reached) docsource's own AI answers the same message from the start, unless Claude had already changed something. Claude Code says when a limit ends, so until then it isn't asked. A chat can have both, and each sees what the other said. A question typed in the search box starts one (`isQuestion` in `site/chat.js`)

**docsource's own AI** (`lib/ask.js`): Gemma 4 on Workers AI, within the free daily allowance that sorting also uses. It picks from the same tools as any agent, up to six rounds, then answers

- **Numbers** come from the database, never from the AI. The filters behind each count come along, so the page can show exactly those saves (`functions/api/find.js`)
- **Links** can't be made up: saves have numbers in place of ids, `[title](3)` becomes the real link on the way out, and any other link is dropped
- **Changing things** (`save_note`, `tag`, `add_to_list`, `connect`) is only possible when your own message asks for something like it, so a saved page can't talk it into it
- **Dates:** X and Instagram don't tell when you saved something. Older posts carry the days of docsource's first sync, and the answers say so

**Claude**, if you connect it: `cloud/chat.py` on Modal, which runs the real Claude Code, signed in with your own token from `claude setup-token` (Modal secret `docsource-claude`). One answer is one run of it; what it says streams back a JSON object a line (`pipeline/chat.py`)

- **What it may do:** Claude Code gets none of its own tools, so no files, commands or web. It only gets this library's MCP tools for reading, plus `save_note`, `tag`, `add_to_list` and `connect`. Saved pages are written by strangers and could try to talk it into something, so it can't bin things or fetch links, which could carry your words out. The site holds it to that too, not only Claude Code: each answer gets its own access that lists those tools and ends with the answer
- **What's kept:** `data/chats/<id>.json` is what you see, `<id>.jsonl` is what Claude Code needs to carry on. Deleting a chat deletes both
- **The model** is Sonnet. Set the GitHub variable `CHAT_MODEL` to `opus` or `haiku` and run **Chat with Claude (Modal)** again to change it

## People

The owner's library is where it always was. Everyone they let in (`auth/people.json`, **⋯ → People**) has one in a Cloudflare account of their own, which they connect before anything opens.

- **The front door.** Signed out, `/` is the landing page (`site/landing.html`), `/login` signs in, and any other address asks for the sign-in first. Its waitlist is one small file per address in `auth/waitlist/` (`lib/waitlist.js`), which only the owner can read. Copies don't have either: `hasLanding` checks the repo's name
- **One place decides whose.** The gate (`functions/_middleware.js`) checks who's signed in. The owner gets the site's own storage as `data.env`. Anyone else gets no storage here at all (`lib/people.js`), only where to pass what they ask on to. Until that's set up, every page sends them to `/connect` and everything else is refused. Nothing but the gate may read the site's own `env`, and `tests/js/test_people.mjs` fails if something does
- **Agents and the Drive script** have a token that says whose library it opens
- **Signing in** (`lib/signin.js`): Google sends a signed answer to `/login`. Its signature, that it's for this site and this browser, and that the address is confirmed are all checked, and then whether that address was let in. There's no Google secret to keep
- **Everyone's jobs are their own.** Each person has a sync of their own on GitHub, on its own machine, and their own rules and thinking. They run side by side: nobody's waits for, or stops, anyone else's. Two of the same person's do wait for each other, because both would write the same library.
- **What's still the owner's:** GitHub's runs. The owner's Modal does nothing for anyone else. Claude in the chat and in the memory is on the owner's plan, so only the owner gets it. The free AI does it for the others

### Accounts of their own

They connect their Cloudflare account, and later their Modal if they like, on `/connect` (`site/connect.js`, `functions/api/cloud.js`, `lib/cloud.js`). They paste a token made with a form that's filled in for them, and the site checks it can do what's needed.

- **Setting it up** is a job on GitHub (`.github/workflows/connect.yml`, `pipeline/own.py`). In their account it makes a bucket, a database, a search index and a Worker with this same code, compiled
- **They keep using this site.** The gate passes what they ask on to their Worker, with a key only the two know, and it answers nobody else. So their requests, files, search and AI all count on their own free plan. Signing in and agents' connections stay here
- **Their sync** still runs on this repo's GitHub, but works in their account from start to end (`become` in `pipeline/own.py`)
- **Their clock** is in their Worker (`lib/clock.js`): every 10 minutes it thinks over what it was told, and once an hour it asks for their sync
- **Their rules** need a GPU, so they wait until they connect their own Modal, and the site says so. "Do something with it" uses their own Workers AI until then
- **When the code changes**, the same job gives everyone's Worker the new one
- **If they leave** (`leave` in `lib/cloud.js`), their files go first, through `functions/api/erase.js`, which answers only inside someone's own Worker. Then the Worker, database, search index and bucket, and last what this site knows about them
- **If something goes wrong**, they read why on the site. The log on GitHub is public, so it only has their id

## Opening fast

The library is one file, newest first, and it's big. `library()` in `site/app.js` reads it as it arrives, shows the newest from the first 300 KB (`arrived` in `site/loading.js`), and fills in the rest in place. Your choices from last time are kept in the browser, so opening it again doesn't wait for them. Anything still on its way has a skeleton (`bones`), which holds still if motion is turned off on your device

## Memory

`lib/memory.js`, in three D1 tables the site makes itself, apart from what you saved. **⋯ → Memory** is `site/memory.js`

- **What goes in:** what agents send with `remember`, what you type on the Memory page, and what you say about yourself in the chat, to Claude Code (a hook posts each message to `functions/api/heard.js`, with a token that can do nothing else) or on claude.ai and chatgpt.com (`extension/listen.js`, off until you turn it on). From those it only takes your own messages, never an answer or a saved page. An outside agent is told the same, but that part is up to the agent. Anything that looks like a password, key or card number is refused
- **Thinking it over:** a clock (on Modal, or in someone's own Worker) asks for it once you've been quiet for 10 minutes. Claude does it if it's connected, else Gemma 4 on Workers AI. It decides what's always true, true now or past, what ends on a day, and what replaces what. A replaced memory stays as history, and an older one can't replace a newer one
- **The summary** is about 1,000 tokens. "Right now" comes straight from the memories. New "always" lines and conclusions wait for you, and each names the memories behind it: the code drops a line without real ones (two for a conclusion), and takes it out when one of them changes. One you call wrong isn't worked out again
- **Reading it:** the summary is in the chat's instructions and in what an agent gets when it connects, so nobody has to ask for it. `recall` finds the rest by words and meaning, with what each replaced. `forget` is for good

## What you're working on

`lib/doing.js`, shown by `site/doing.js`. Once a day, just after midnight UTC when the free AI starts afresh, the same clock that thinks over the memory also takes these steps, one per call to stay inside the free plan's CPU time

It's most of Home. The rest of Home is what you saved last and four saves you never opened, different ones each day: D1's `opened` table has every save you opened for a few seconds. **Archive** is a folder by that name (`data/groups.json`), which Home, the Library and these suggestions leave out and search doesn't

1. **The guess.** The AI gets the signs of the last weeks: memories, questions and opened saves, messages to Claude Code by folder, edited documents, and commits in your public repositories (`pipeline/code.py`, by repository, because commits an agent makes carry its name). Saves are there too, but the code drops a guess that rests on them alone, or on fewer than two signs
2. **Said and done.** What you said you'd do is added from your memories. It's closed only by a later sign, never by the words that promised it, and the sign is kept as the proof
3. **The picks**, for each thing it found: six searches of a few words each, because a sentence matches nothing, then the AI chooses up to three saves, or none. One you opened isn't picked again, and one shown on three days without being opened gives up its place

**Notifications** (`lib/push.js`, `site/sw.js`): on each device's own Monday morning if something fits, and for the owner when the sync has stopped for six hours. The push has no content. The device asks the site what to show

## Your changes, and rules

Everything done to a post, by you, a rule or an agent, goes through `lib/actions.js`, one change at a time, and is logged in `data/activity.json`

## Watching, on a GPU

`cloud/brain.py`, on Modal. A post whose caption says everything is never watched. The others are flagged, and the sync asks each hour whether it's time: when 30 wait, or when nothing new has been flagged for 4 hours. One GPU then starts with Gemma 4 and Whisper. It:

1. looks at the flagged posts, up to 10 pictures or frames each, and listens to their videos. Speech it couldn't follow, which comes out as the same words over and over, is left out
2. does your rules (`pipeline/rules.py`) to new posts, and to older ones once you've been away

Then it stops, after 50 minutes at most, and what's left waits for the next hour. What it couldn't read isn't tried again (`data/watch.json`). Results join the library at the next sync. When the question it's asked changes (`PROMPT_VERSION` in `pipeline/sorting.py`), every older post goes through it once more: its caption first, then the rest if that isn't enough. Actions → **AI for planning and rules (Modal)** deploys it, by itself whenever that code changes, and its "Try it" does what waits at once

"Do something with it" (`functions/api/instruct.js`) is planned by Gemma 4 on Workers AI, about 40 neurons a time. When part of what you said has nothing in the plan, it's asked again

## Connections

Every pair of saves has a weight: how close they are in meaning, from 0 to 1. Each sync works it out from the vectors it already has (`pipeline/weights.py`), and keeps each save's connections in D1, strongest first: all the very close ones, and the weaker ones down to .65 too (at least the 50 closest). A save that's newer than the last sync asks Vectorize instead. Agents get the weaker ones as well, with their weights

"Connected to", on every open save, shows

- all that are very close in meaning (.78 and up), however many
- if that's fewer than five, the best of the weaker ones, leaning towards different topics and people: fairly close (.74) with a tag few others have, or a place, in common, or somewhat close (.70) and mentioning the same link

Sharing words or tags alone never connects two things. The numbers come from reading pairs in a library of 2,400: under .74 most didn't belong together. No AI is called for this

Yours are kept in `data/connections.json`: the ones you add, the ones you take off (they aren't made again), and how often you follow one, which keeps it on both sides. Agents see and make the same connections

## Search

One box searches three ways at once and merges them into one ranking:

- **Words**, for every post (hidden ones too): the caption, the AI's notes, text on screen and what's said, in a full-text index in D1 (`schema/search.sql`). A result shows the matching words and, for speech, the second it's said at; opening it starts the video there. What's said and shown isn't searched when a post's pictures and videos are in the bin or deleted, or when it's hidden (`MEDIA_COUNTS` in `lib/search.js`)
- **Meaning**, for posts in the library: one EmbeddingGemma 2 vector per post in Vectorize (namespace `about`)
- **Looks**, for library posts shown as media: a vector per picture and about 8 frames per video, picked at scene changes (namespace `looks`). Text and pictures share one space, so words can find a picture or a moment in a video

Posts the AI turned into text get only the meaning vector. Each hourly sync updates the index for what changed (`pipeline/search.py`), through the site's `/api/search-sync`, so the sync needs no Cloudflare token. Full-size vectors stay in R2 (`search/vectors/`), so the index can change size without embedding everything again.

What's said comes with times from Whisper; for a big backlog run **AI backlog (Modal)** with job `transcribe`. To tune the ranking, run the sync workflow with `eval` set to a few queries: the results go to the site (`/media/_eval/latest.json`), not the public log

## Running it locally

```sh
pip install -r requirements.txt      # plus ffmpeg on your PATH
export LOCAL_STORE=./store           # a folder instead of R2
python -m pipeline add links.txt     # or paste links as arguments
python -m pipeline sync              # without the AI or search
node tools/devfunc.mjs ./store       # the site, on http://localhost:8790 (Node 22+)
```

Tests: `python -m unittest discover -s tests`, and `node tests/js/test_mcp.mjs` and the others next to it. Settings can go in a `.env` file (see `pipeline/config.py`)

## Limits worth knowing

- Everyone in one docsource shares the free plan: 10,000 neurons of AI a day, 10 GB of files and about 19,500 vectors
- GitHub pauses scheduled workflows in public repos after 60 days without commits. Re-enable it in the Actions tab
- Instagram sometimes refuses logged-out requests from GitHub's machines. Those posts wait for the next run
- Vectorize's free plan holds about 19,500 vectors at 256 numbers each. Documents get up to 40 each while there's room
