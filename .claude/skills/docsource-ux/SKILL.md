---
name: docsource-ux
description: How docsource should feel to use. Read before changing anything in site/, the extension's popup or a page a person sees, and when reviewing one. A mix of the best parts of Impeccable, Vercel's Web Interface Guidelines and Emil Kowalski's skills, fitted to this site.
---

# docsource UX

docsource is where one person goes back to what they saved. The look is settled; the work is in how it feels.

## Keep the look
- Cool grey table, white paper, ink, and one red: the grease pencil. Red means *picked, matched, connected or careful*, never decoration
- The hand-drawn underline marks what's chosen. Archivo for the interface, Source Serif for reading
- Use the tokens in `site/style.css`. A new colour, font or shadow needs a reason
- No trailing full stops in the interface. Plain words: say what it does for the person, not how it works

## The job
1. Going through saves is the main task. From an open one, everything you'd do next is in reach whatever its length: list, tag, tell the AI, bin, next
2. What a save *says* comes first, what you can change comes last or in **More**
3. Four choices or fewer at a time. More than that goes in a menu, with the current choice shown on its button

## Always
- **Stay where they are.** After any change use `refresh()`, which edits the grid in place. `apply()` lays it out afresh and is only for a new search or filter
- **Undo, don't ask.** If it can be undone, do it and show `toast(…, { undo })`. Only what can't be undone gets `sure(…)`, with the action's own name on the button. Never `alert` or `confirm`
- **The address says what's on screen.** Go through `look({ … })` for filters, so reload, Back and links work. Closing something opened goes back past it
- **Answer at once.** Show the result first and save after; put it back and say why if saving fails. Anything over half a second says what it's doing
- **Errors** say what went wrong and what to do now
- **Keyboard and phone are equals.** Every action has a visible button. Shortcuts are listed under `?`

## On a phone
- Actions sit at the bottom, under the thumb; close and position stay at the top. Targets are 44px or more
- Text fields are 16px, or the phone zooms in. Hover styles go inside `@media (hover: hover)`
- Leave room for the notch and home bar with `env(safe-area-inset-*)`. Panels that scroll use `overscroll-behavior: contain`
- A swipe always has a button that does the same

## Motion
- Only to show what changed. 120 to 250 ms, easing out, on `transform` and `opacity`. Nothing a key press starts is animated
- Inside `@media (prefers-reduced-motion: no-preference)`

## Before it ships
Look at it at 1440, 1024, 390 and 320 px, light and dark, with the longest title, no picture, no results and one result. Then try it with 3,000 posts: scroll far down, change something, and check nothing jumped

## Where this comes from
Principles, in our own words, from [Impeccable](https://github.com/pbakaus/impeccable) (Apache 2.0; its app guidance and cognitive-load checks), Vercel's [Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines) (MIT; state in the address, forms, focus, touch) and [Emil Kowalski's skills](https://github.com/emilkowalski/skill) (MIT; motion, press feedback, phones, worst-case content)
