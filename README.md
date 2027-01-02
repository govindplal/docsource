# docsource

One private place for everything you save. Posts from X and Instagram, articles, useful websites, Notion pages, Google Drive files and your own documents all land here by themselves, sorted by an AI, and you can find any of it by describing it

![The library, with sample content](docs/library.png)

## What happens when you save something

| You save | You get |
|---|---|
| An X or Instagram post | The post itself: videos stay videos, pictures stay pictures. When it's only there for the information in it, the AI writes that out as text |
| An article | Just the article, without menus, ads and pop-ups |
| A whole website, like a course or a tool | The link, a short note on what it is, and what's inside |
| A Notion page, Drive file, PDF or Word file | Its full text, ready to read and search |

It takes a minute or two. The AI also picks a category and tags, and hides posts that are only for fun

## Using it

**On your laptop**
- Bookmark a post on X or save one on Instagram as usual. The docsource extension sends it over
- On any web page you like, click the extension and press **Save this page**
- For anything else, press **Add** on the site: paste links, write a note, or choose photos or files. You can also drop files or paste a link anywhere on the page

**On your phone**
- **Android:** open your docsource site in Chrome, then ⋮ → Add to Home screen → Install. From then on, tap **Share** on any page and pick docsource
- **iPhone:** use a small shortcut. The steps are on the site, under ⋯ → Connected apps → Web pages

**Finding things**
- Type what you remember, in your own words: "biriyani place in Kochi", "the video with the brown notebook". It searches what's written, said and shown. Pictures and videos in the bin, and in posts hidden as just for fun, are left out
- In the **Library**, narrow it down by topic, source, type, tag or folder, or to what you haven't opened yet with **Unread**

**Going through what you saved**
- **Home** shows what fits what you're doing right now, what you saved last, and a few things you never opened, different ones each day
- The **Library** is all of it as a wall of pictures, grouped by day. Everything older than the last four days you saved something is under **Earlier**
- Open one, and everything you can do with it is one press away: archive it, add it to a list, tag it, or delete it and go on to the next. Changed your mind? Press **Undo**
- **Archive** what you're done with. It leaves Home and the Library, and search still finds it
- **Related** shows other things you saved about the same idea, and why. Press × on one that's wrong and it won't come back, or link anything else yourself
- **Select** several to archive, list, tag, move or delete them together

**What you're working on**
- docsource works it out every night from what you tell your AI apps, your documents, and what you think about and open here. You never type it in. When something you saved long ago fits, it's at the top of Home with the reason
- It also keeps what you said you'd do, and notices when you did it. Talking about something never counts as doing it
- Wrong? Press **Not interested** and you won't see it again. **⋯ → What you're working on** shows all of it, with the reasons
- There you can also turn on a notification for Monday mornings, with the saves that fit your week. On an iPhone, add docsource to your Home Screen first

**Keeping it tidy**
- On anything you open, press **Do something with it** and say it in your own words, such as "add this to places I want to visit and delete the post". You see the plan first, and the same can be done for similar saves from then on. Those are under **⋯ → Rules**
- Deleted things wait in the **Bin** until you empty it, so nothing disappears by accident
- When the AI has looked at a post and keeps it as text, its photos and videos go to **Folders → Photos and videos in the bin**. Each one opens the post it came from. Take it out, or delete the files forever and keep the text. Pictures you add yourself are never moved there
- **⋯ → Activity** lists what your rules, your AI apps and docsource did, and Home tells you what happened while you were away

**Thinking it through**
- Type a question in the search box and press Enter: "how many of my saves mention pricing?", "which restaurants in Kochi did I save?", "where do these roadmaps disagree?". **Think** opens beside your library and answers from what you saved. Counts are exact, and a button shows you the saves behind them
- It links what it mentions, and can tag, list, connect or note things when you ask. The **Think** tab opens it too, and so does **Think about this** on an open save
- What you read there is written by docsource's own AI, for free. If you connect your Claude plan, Claude answers instead, and the free AI takes over whenever Claude can't, such as when your plan's limit is reached. [How to connect it](#chat-with-claude)

**It remembers you**
- Say in Think, or in an AI app you connected, how you like things, what you're working on or what changed, and every one of them knows it next time. **⋯ → Memory** shows all of it
- It keeps a short summary of you: what's always true, what's going on now, and what it worked out from separate things you said, each with its reasons. New lines wait there until you keep them. You can change or forget anything
- AI apps decide for themselves when to save something. To be sure of it, open **⋯ → Connected apps → Remember what I say in other apps**: Claude Code can send every message you type, and the extension can do the same on claude.ai and chatgpt.com. Only your own words are kept, never the answers

**With Claude or another AI app**
- Let it search your library, save things for you and share one memory of you with your other AI apps. In the app, add your site's address with `/mcp` at the end, such as `https://docsource.pages.dev/mcp`, as a custom connector. Then sign in and choose whether it may make changes. It can never delete anything for good

**Taking it with you**
- **⋯ → Your data** downloads your saves, documents, notes, memory and latest chats as one ZIP. Pictures and videos aren't in it. People you let in can delete everything of theirs there too

## Setting it up

You do this once. You need a free [GitHub](https://github.com) account, a free [Cloudflare](https://dash.cloudflare.com) account, and Chrome on a computer. Cloudflare asks for a payment card to switch storage on, even for the free amount

### 1. Get your own copy
Press **Fork** at the top of this page

### 2. Make the storage
In Cloudflare:
1. Open **R2 Object Storage** and create a bucket named `docsource`
2. There, open **Manage API tokens** and create one with **Object Read & Write** for that bucket. Keep the page open: you need the two keys in step 4
3. Open **D1** and create a database named `docsource`. In its **Console**, paste everything from [`schema/search.sql`](schema/search.sql) and run it
4. On your computer, with [Node.js](https://nodejs.org) installed, run this in a terminal:
   ```sh
   npx wrangler vectorize create docsource-search --dimensions=256 --metric=cosine
   ```

### 3. Put in your own names
In your copy on GitHub, open [`wrangler.toml`](wrangler.toml) and press the pencil. Change `GITHUB_REPO` to your copy's name, and `database_id` to the ID shown on your D1 database's page

### 4. Give GitHub the keys
In your copy: **Settings → Secrets and variables → Actions → New repository secret**. Add these three:

| Name | Value |
|---|---|
| `R2_ACCOUNT_ID` | Your Account ID, on Cloudflare's R2 page |
| `R2_ACCESS_KEY_ID` | The Access Key ID from step 2 |
| `R2_SECRET_ACCESS_KEY` | The Secret Access Key from step 2 |

Then open the **Actions** tab. GitHub switches these jobs off in a new copy, so enable them there, and enable **sync** in the list on the left too

### 5. Open the site
1. In Cloudflare: **Workers & Pages → Create → Pages**, and connect your copy. Leave the build command empty and set the output directory to `site`
2. In the project's **Settings → Variables and secrets**, add a secret named `SITE_PASSWORD` with a long password of your choice
3. Deploy again. Your site opens at the address Cloudflare shows. If it isn't `docsource.pages.dev`, add it on GitHub, next to the secrets, as a **variable** named `SITE_URL`

### 6. Make saving instant
Without this, new things can take a few hours to arrive: GitHub is meant to look every hour, but often skips its turn
1. On GitHub, make a [fine-grained token](https://github.com/settings/personal-access-tokens/new) for your copy only, with **Actions: Read and write**
2. In the Cloudflare project, add it as a secret named `GITHUB_TOKEN`, and deploy again

### 7. Add the extension
1. On your copy's page: **Code → Download ZIP**, and unzip it
2. In Chrome, open `chrome://extensions`, switch on **Developer mode**, press **Load unpacked** and pick the `extension` folder
3. Open your site in the same Chrome and sign in
4. Click the extension. Put in your Instagram username, and your site's address if it's different, then press **All X bookmarks** and **All Instagram saves** to bring in what you have

### 8. Notion, Google Drive and Claude (if you want them)
On your site, open **⋯ → Connected apps**. Each one has its steps there

### 9. Rules and plans (if you want them)
It works as it is. With a GPU as well, the AI watches the saves whose caption doesn't say it all there, a batch at a time, and does your rules, which leaves the free daily AI for search and chat. Make a [Modal](https://modal.com) account (it gives $30 of computing a month for free), add its token to GitHub's secrets as `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET`, then run **Actions → AI for planning and rules (Modal)**. It also makes the hourly sync really start every hour, which GitHub alone often doesn't. Set a budget under Modal's billing settings, so it stops at the free credits instead of charging you

### Chat with Claude
The chat works without this, on docsource's own free AI. With this, Claude answers first, and the free AI steps in when Claude can't. It runs Claude Code, Anthropic's own program, on your Modal account and signed in as you. You need a Claude plan (Pro or above) and the Modal account from step 9
1. On GitHub, run **Actions → Chat with Claude (Modal)**
2. On your site, open **⋯ → Connected apps → Think, with Claude** and follow the steps there

Your token stays in your own Modal account, and is for your own use: don't put someone else's in, or share your copy's password so others can chat on your plan. The chat uses the same limits as Claude itself. The small machine it runs on stops 5 minutes after your last message

### Let other people in

Everyone you let in gets a docsource of their own at your address, with everything except Claude in the chat, which is on your own plan. They sign in with Google, so you set that up once:

1. In [Google Cloud](https://console.cloud.google.com/auth/clients), make a project, and choose **External** when it asks who it's for
2. Create a client of the type **Web application**, with `https://docsource.pages.dev/login` as its authorised redirect URI. Use your own address if yours is another
3. Under **Audience**, press **Publish app**, so other people can sign in
4. Copy the **client ID** (not the secret, it isn't needed) into `GOOGLE_CLIENT_ID` in `wrangler.toml`

Then open **⋯ → People** on the site, add their Google address, and send them the site's address. You can add your own there too, to sign in without the password

On docsource.pages.dev, people who aren't signed in see a page about docsource, where they can join a waitlist. They show up in **⋯ → People**, where you let them in. Nobody is emailed by itself, so tell them yourself. Your own copy doesn't have this page: it opens on the sign-in

**What they do first.** docsource opens for them once they've connected a Cloudflare account of their own. After signing in they get a page that takes them through it: make a free account, switch on storage (Cloudflare asks for a payment card, and the first 10 GB are free), make a token and paste it. Setting up takes about 5 minutes. Their library, search and AI are in that account, on its free plan, and nothing they save is ever kept in yours. They can't see your library, and the site doesn't show you theirs

**Modal, if they like.** From the same page, later under **⋯ → Your accounts**, they can connect their own [Modal](https://modal.com), so the AI watches their saves and does their rules on their own GPU credits. Until they do, their rules wait and everything else works: nothing of theirs ever runs on your Modal. Your GitHub does the syncing, for each person apart, so nobody's sync waits for anyone else's

docsource keeps the tokens they paste in your storage. They open only what docsource needs in their account, but whoever can open your Cloudflare account could use them, so let in people who trust you. They can cancel a token at Cloudflare or Modal at any time

Someone you remove can't get in any more. Their library is still in their own account, and opens again if you let them back in

## If something isn't working

| What you see | What to do |
|---|---|
| Something you saved isn't there yet | Give it a few minutes. The top of the site shows when it last synced |
| "Signed out" in the extension | Open your site in the same Chrome and sign in |
| "Only the link is kept" on a web page | That site doesn't let programs in. Open the page on your laptop and save it with the extension |
| "Today's free answers are used up" | The free AI is shared between the chat and sorting what you save, and starts again each day at midnight UTC (5:30 in the morning in India). Search still works |
| "Waiting for AI" for a long time | The free AI allowance for the day is used up. It carries on tomorrow |
| Nothing has synced for days | On GitHub, open the **Actions** tab. If it says the workflow is paused, switch it on again |
| Edits in Notion stopped arriving | The Notion token has expired. Make a new one and replace the `NOTION_TOKEN` secret, or, if someone let you in, change it in **⋯ → Connected apps** |
| Google signs someone in, but docsource says they aren't on the list | Add the exact address they chose at Google, in **⋯ → People** |
| A new version of the extension is out | Download the ZIP again, replace the folder, and press the reload arrow on its card in `chrome://extensions` |

## Is it private?

Yes. The site opens only with your password, or to people you let in, who each see only their own library. Yours sits in your own Cloudflare storage. Notifications are sent empty, and your phone asks the site what to show, so nothing you saved passes through Google or Apple. This repo holds only the code. To read and sort what you save, it's processed by Cloudflare's AI, and by Modal if you set it up. The chat's own AI runs on Cloudflare too. If you choose Claude there, what it looks up to answer you goes to Anthropic, through your Modal account. AI apps see your library only if you connect them, and you can disconnect them at any time

Curious how it works inside? See [How docsource works](docs/how-it-works.md)

## Licence

[Apache 2.0](LICENSE): use it, change it and share it
