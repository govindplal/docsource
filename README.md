# docsource

Everything I save on X and Instagram, next to my Notion pages, Google Drive files, uploads and notes, in one private site that AI agents can search and add to. Videos stay videos, images stay images, text stays text. When a reel or a screenshot is only there for the information in it, the AI turns it into readable text instead, and I can flip any post back

## How it works

```
 X bookmarks ─┐  collector script, or            ┌──────────── GitHub Actions (hourly) ────────────┐
              ├─ Instagram export, or pasted ──▶ │ R2 inbox → fetch post → store media in R2       │
 IG saves ────┘  links, via Add on the site      │ → AI: show as media or as text? → index         │
                                                 └───────────────────────────┬─────────────────────┘
                                                                             ▼
                                         Cloudflare Pages site (password) ◀── R2 (private bucket)
```

- **Fetching** runs on GitHub's machines, logged out. X posts come through the public FxTwitter API, Instagram posts through yt-dlp's Instagram client. Only public posts can be fetched
- **Storage** is a private Cloudflare R2 bucket: media, the index and your choices. Nothing personal goes in this repo, so it can stay public
- **The AI** listens to each video and looks at each image, then writes a title, summary, the spoken words, the on-screen text, links and tags, and decides `media` or `content`. Every post is searchable by all of that. It runs in one of three places:
  - **Cloudflare Workers AI** in the sync (Whisper for speech, Gemma 4 for pictures and the decision), within the free 10,000 neurons a day: roughly 100 posts a day
  - **Your own laptop**, on the site's "Sort on this computer" page: Gemini Nano built into Chrome plus Whisper in the browser, free and unlimited while the tab is open. Good for clearing a big backlog
  - **Gemini**, if `GEMINI_API_KEY` is set and `CF_AI_TOKEN` isn't
  - **A Modal GPU** for a big backlog: `cloud/sort_backlog.py` runs Whisper and Gemma 4 26B on an H100 and sorts thousands of posts in a few hours within Modal's free monthly credits. Add `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET` (modal.com → Settings → API tokens) as repository secrets, then Actions → **AI backlog (Modal)** → Run workflow. It skips posts that are already sorted and never overwrites a result that's waiting
- **The site** is plain HTML/CSS/JS in `site/` with Cloudflare Pages Functions in `functions/` for the password gate, the API and streaming media from R2

## One-time setup

You need a Cloudflare account and this repo

1. **R2 bucket**: In Cloudflare, open R2 Object Storage and create a bucket named `docsource` (R2 asks for a payment method even on the free tier: 10 GB storage, no download fees)
2. **R2 key**: In R2, Manage API tokens → Create API token → Object Read & Write, limited to the `docsource` bucket. Keep the Access Key ID, Secret Access Key and your Account ID (shown on the R2 overview)
3. **Workers AI token**: In Cloudflare, My Profile → API Tokens → Create Token → the **Workers AI** template, scoped to your account
4. **GitHub secrets**: In this repo, Settings → Secrets and variables → Actions, add `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `CF_AI_TOKEN`. Then run the sync workflow with **Only test the R2 and AI settings** ticked
5. **The site**: In Cloudflare, Workers & Pages → Create → Pages → connect this repo. No build command, output directory `site`. `wrangler.toml` binds the bucket. Then in the project's Settings → Variables and secrets add a secret `SITE_PASSWORD`, and redeploy
6. **Optional, instant syncs**: Make a fine-grained GitHub token for this repo with Actions: read and write, and add it to the Pages project as secret `GITHUB_TOKEN` (the repo name, `GITHUB_REPO`, is already in `wrangler.toml`). Adding links on the site then starts a sync right away instead of within the hour, and so does your laptop coming on: the extension asks when Chrome starts, or when you're back after the laptop slept, locked or sat idle for 30 minutes (`/api/sync-now`, skipped if a sync ran in the last 30 minutes)

## Getting your saves in

Open the site, press **Add**, and paste links or upload a file. Any of these work:

- **X bookmarks:** X's own data archive leaves bookmarks out. On a laptop, open x.com/i/bookmarks, open the console (F12), paste [`tools/collect-x-bookmarks.js`](tools/collect-x-bookmarks.js) and press Enter. It scrolls through everything and downloads a list of links
- **Instagram saves:** Accounts Center → Your information and permissions → Export your information → Create export → Export to device → Customize information, tick only Saved, format JSON. Upload the zip as it is. Or use [`tools/collect-instagram-saved.js`](tools/collect-instagram-saved.js) on instagram.com/&lt;you&gt;/saved/all-posts/ the same way as the X one
- **New saves later:** paste the post link into Add, from your phone too

A sync works on four posts at a time for up to about five and a half hours, so even a big first import is done in one or two runs. Instagram requests still go one at a time, a few seconds apart. Posts that can't be fetched (deleted, private) show up as a note with a link to the original after 5 tries

## The Chrome extension (automatic syncing)

`extension/` is a Chrome extension that keeps docsource up to date from your own signed-in browser, without passwords or API keys:

- When you bookmark a post on x.com or save one on instagram.com, it sends that link to docsource straight away
- Every few hours it opens your X bookmarks and Instagram Saved page in a minimised window for 20 seconds and sends anything new, which catches what you saved on your phone
- **All X bookmarks** and **All Instagram saves** in its popup scroll through everything once, for the first import
- When your laptop comes on (Chrome starts, or you're back after it slept, locked or sat idle for 30 minutes) it sends what's waiting and asks docsource for a sync. That needs the site's GitHub token (setup step 6); the popup shows whether the last ask started one

To install: download this repo (or the zip), open `chrome://extensions`, switch on Developer mode, press **Load unpacked** and pick the `extension` folder (to update it, replace the folder and press the reload arrow on its card). Then open your docsource site in the same Chrome and sign in, since the extension sends links with that login. Put your Instagram username in the popup (or just open your Saved page once and it fills it in)

It only reads pages you can already see, and only sends post links: the sync job fetches the posts themselves

## Documents

Notion pages, Google Drive files, uploads and notes sit in the library next to posts (the **Documents** filter), with their full text to read and search. The site's ⋯ menu → **Agents and sources** shows how each one is doing

- **Notion** (`pipeline/notion.py`): make a [personal access token](https://www.notion.so/developers/tokens) that can read content, and add it as the repository secret `NOTION_TOKEN`. It sees every page you can open in that workspace, and lasts a year at most. To share only some pages, use an internal connection's token instead. Every sync lists the pages and reads new and edited ones; nothing is written to Notion
- **Google Drive** ([`tools/drive-sync.gs`](tools/drive-sync.gs)): a script that runs every hour in your own Google account, so no Google key is stored here. It sends every Doc, Sheet and Slides file you own, and PDFs, Word files and the like only from a Drive folder named `docsource`. Set-up steps are at the top of the script; [`drive-sync.appsscript.json`](tools/drive-sync.appsscript.json) keeps it to reading
- **Uploads**: Add → documents or pictures. The original is kept next to its text
- **Notes**: saved by agents (below)

`pipeline/extract.py` reads PDF, Word, PowerPoint, Excel, EPUB, HTML, CSV, Markdown and text. Not covered: scanned PDFs (they have no text in them), and pictures inside documents. A page or file deleted in Notion or Drive stays here until you bin it; one deleted here doesn't come back

## Agents (MCP)

`https://docsource.pages.dev/mcp` is an MCP server (`functions/mcp.js`). Add it to Claude as a custom connector, or to Claude Code with `claude mcp add --transport http docsource https://docsource.pages.dev/mcp`. The agent sends you here to sign in, and you choose whether it may only read or also make changes

- **Reading**: `search`, `get`, `recent`, `lists`, `overview`, `picture`
- **Changing**: `save_note`, `update_note`, `tag`, `add_to_list`, `move_to_bin`, `restore`, `save_post`. Agents can't delete anything for good. What they do shows under **What was done**, with their name

Connections are listed, and can be removed, under **Agents and sources**. Only hashes of their tokens are stored. Agents read from D1, where the sync keeps a short card for each post and document. The server speaks the 2026-07-28 protocol and the earlier ones; sign-in is OAuth with PKCE (`lib/oauth.js`)

## Categories and hiding

The AI puts every post in a category (AI and Claude, Projects to build, Video editing and motion, Jobs and career, Places to visit, Food and restaurants and so on, listed in `pipeline/sorting.py`) and marks posts kept only for fun (comedy, dance, memes) as not useful. Those are hidden from the library, not deleted: the **Hidden** view shows them, and any post can be kept or hidden by hand from its detail view. It reads the caption first and only looks at the pictures and listens to the video when the caption isn't enough

## Showing as media or text

The AI's choice is the default. Open a post and use **Show as Media / Text** to override it; your choice is kept in R2 and survives future syncs. Media is always kept, so switching back costs nothing

## Tags, lists, the bin and telling the AI what to do

- **Tags:** a post shows the AI's tags and yours. Add your own under **Tags** (several at once, separated by commas), take any off with ×, and pick one from **All tags** to see every post with it. Your tags are searchable too
- **Tell the AI what to do with this post:** write it in plain words, such as “add this to the list of places I want to visit, keep the photos, and remove the post”. The AI turns it into a plan you check before anything happens (`functions/api/instruct.js`). It can add the post to one of your lists with its photos, move it to the bin, tag it, hide it, keep it, group it or change how it shows
- **Rules:** with “Do the same to posts like it” ticked, the plan becomes a rule (`data/rules.json`). The AI checks posts against the post the rule came from: when one is the same kind, the rule is done to it; when it isn't, or the AI isn't sure, it's left as it is. New posts are checked a few times a day; older posts once you've been away (30 minutes by default, set in the Rules panel). The next time you open the site it tells you what your rules did. Turn rules off or delete them from the **⋯** menu, under Rules the AI learned
- **On Modal's credits:** planning and rules use Gemma 4 on a Modal GPU (`cloud/brain.py`), not Workers AI's free allowance, which stays for sorting. The GPU starts when it's needed (a minute or two; typing in the box starts it early) and stops 5 minutes after its last job. Each sync ends by starting the rules job on Modal (`pipeline/rules.py`); older posts get a new rule at the first sync after you've been away. **Actions → AI for planning and rules (Modal)** deploys it, by itself whenever that code changes; it needs the same Modal secrets as the backlog job. If Modal can't be reached, Workers AI plans instead
- **Lists:** entries made from posts, with their photos copied to `media/lists/`, so they stay when the post is deleted. Open a list from the **Where** menu
- **Bin:** posts moved there leave the library and wait. Restore them, or empty the bin to delete them for good (the next sync then removes their media)
- Everything done to a post, by you or a rule, goes through one piece of code (`lib/actions.js`) and is logged in `data/activity.json` (**⋯ → What was done**)
- **Theme:** System, Light or Dark, from the **⋯** menu

## Search

One box searches three ways at once and merges them into one ranking:

- **Words**, for every post (hidden ones too): the caption, the AI's notes, text on screen and what's said, in a full-text index in D1 (`schema/search.sql`). A result shows the matching words and, for speech, the second it's said at; opening it starts the video there
- **Meaning**, for posts in the library: one EmbeddingGemma 2 vector per post in Vectorize (namespace `about`)
- **Looks**, for library posts shown as media: a vector per picture and about 8 frames per video, picked at scene changes (namespace `looks`). Text and pictures share one space, so words can find a picture or a moment in a video

Posts the AI turned into text get only the meaning vector. Each hourly sync updates the index for what changed (`pipeline/search.py`), through the site's `/api/search-sync`, so the sync needs no Cloudflare token. Full-size vectors stay in R2 (`search/vectors/`), so the index can change size without embedding everything again.

Setup, once: the D1 database `docsource` and the Vectorize index `docsource-search` (`npx wrangler vectorize create docsource-search --dimensions=256 --metric=cosine`), both bound in `wrangler.toml`. What's said comes with times from Whisper: for a big backlog run **Actions → AI backlog (Modal)** with job `transcribe`; new posts get times from the sync. To tune the ranking, run the sync workflow with `eval` set to a few queries: the results go to the site (`/media/_eval/latest.json`), not the Actions log

## Running it locally

```sh
pip install -r requirements.txt          # plus ffmpeg on your PATH
export LOCAL_STORE=./store               # a folder instead of R2
python -m pipeline add links.txt         # or paste links as arguments
python -m pipeline sync                  # CF_AI_TOKEN or GEMINI_API_KEY optional
python -m pipeline serve                 # preview on http://localhost:8787
node tools/devfunc.mjs ./store           # or the real site Functions on http://localhost:8790 (a stand-in AI, no search)
python -m pipeline smoke                 # check the fetchers still work
```

Settings can also go in a `.env` file (see `pipeline/config.py`), for example `IG_DELAY`, `MAX_ITEMS_PER_RUN`, `CF_VISION_MODEL` or `MAX_AUDIO_MINUTES`

## When things break

- **Instagram stops answering** ("rate-limit" or "login required" in the sync log): Instagram is refusing logged-out requests from GitHub's machines for now. Remaining Instagram posts wait for the next run. If it keeps happening, run `python -m pipeline sync` on your own machine with the R2 settings in `.env`
- **yt-dlp falls behind Instagram changes:** each run installs the newest yt-dlp, and the `check` workflow tests the fetchers on every push
- **Hourly runs stop:** GitHub pauses scheduled workflows in public repos after 60 days without commits. Re-enable it in the Actions tab, or set up the instant syncs above
- **AI limits:** Workers AI's free plan stops for the day at 10,000 neurons, so a large import is sorted over days, or faster on the Sort on this computer page. Posts are saved straight away and show as media until the AI gets to them
- **Sort page says Gemini Nano can't run:** it needs Chrome 148+ on Windows, Mac or Linux, 22 GB free disk, and either a GPU with more than 4 GB of memory or 16 GB of RAM
