# Ambient Café

A one-page player for working to: ambient music on one side, café, restaurant and
university-canteen chatter on the other, with a crossfader between them.

- One big play button starts both sides.
- The slider is an equal-power crossfade from all music, through an even mix, to all chatter.
- Every track loops endlessly. A second copy starts 12 seconds before the end and the two
  are crossfaded, so the loop point is never heard. Changing tracks crossfades over 5 seconds.
- Your last track choices, mix and volume are remembered in the browser.
- Space bar toggles play/pause.

It is plain static HTML/CSS/JS (no build step), served by GitHub Pages from `main`.

## Audio

All recordings come from [Freesound](https://freesound.org) under CC0 (public domain),
except the brown noise, which was synthesized for this project. They were trimmed,
loudness-matched (about -20 LUFS) and encoded as 128 kbps MP3. The chatter recordings were
checked with an AudioSet classifier to make sure no background music is present, and the
music tracks were checked the same way for vocals. Per-track credits are in `tracks.json`
and on the page under "Credits & licenses".
