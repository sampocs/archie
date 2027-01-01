# The review video

A video replaces reading the diff for everything except the few lines that need the reader's own eyes. It covers what only
they can judge: whether this is the right thing to build, whether the design is right, and whether the risk is worth it.
Correctness line by line belongs to code review by Claude and to the tests.

`SKILL.md` says which PRs get one and how long it runs. `recipes/` says what goes in it for each type of change.

## Who makes it

A fresh agent that didn't write the code, given the diff and the repository and not the author's summary. Everything the
video says comes from code it read or something it ran. Run the parts the decisions depend on, against a throwaway
database or with stand-ins, before writing the talk.

## The talk

One presenter, one continuous talk. Write all of it before placing any visual, and read it through for flow.

- Paragraphs lead into each other. Ask the audience a question only at a real turn ("So what could go wrong?").
- Short sentences, everyday words. Say what a thing does before its name, and leave out names the reader doesn't need.
- For each decision: what was chosen, what it was chosen over, the price, and what you'd do.
- Lines to read are the ones that are hard to undo or that other code builds on. Aim for under 50, even in a huge PR.
- End with what you checked, what you aren't sure about, and one question. A one-way door is always that question, with the
  alternatives that were rejected.

## Making it

The kit in `video-kit/` turns a talk into an MP4. It runs on this machine, with a local voice and no account.

1. **Set up:** `video-kit/setup.sh <folder>`, once per container. Use a scratch folder outside the repository; it needs
   about 550 MB.
2. **Write the script** in that folder. Copy `video-kit/example.py` and replace its content. `talk.at(key, phrase)`
   gives the moment a phrase is said, so visuals follow the words when the talk changes.
3. **Build:** `venv/bin/python <script>.py <repository>`. It prints the length and the end time of every sentence.
4. **Look at every sentence's frame:** `node frames.js <name> <those times>` (needs Playwright). Check for cut-off text,
   an empty screen, and a picture that doesn't match what's being said.
5. **Render:** `./render.sh <name>`. It returns at once and renders in the background, for about as long as the video plus
   a minute. Wait until `<name>.log` ends with `@hf-result`. If it stops growing without that line, the render failed and
   the log says why. Then check the video is whole with `ffmpeg -v error -i <name>.mp4 -f null -`, which prints nothing
   when it is.
6. **Share it** where the reader can open it, and link that place under Proof. Don't commit the video.

You can't hear the result, so say so when you hand over a talk with unusual names. Respell them for the voice with
`Say.spoken`.

When a later push changes something the video says, make it again.
