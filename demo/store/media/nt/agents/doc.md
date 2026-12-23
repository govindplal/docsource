## What I want to remember

An agent is a model in a loop with tools. Most failures come from the tools, not the model

- Give each tool one job and a name that says it
- Return errors the model can act on
- Keep a log of every step, it's the only way to debug

## Evals first

Write ten real tasks before building anything. Run them after every change, and read the transcripts instead of only the score