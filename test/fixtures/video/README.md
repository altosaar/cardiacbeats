# Video fixture sources

`portrait.jpg` is a 640x480 crop (x 80 to 880 of the 900x600 original,
scaled by 0.8) of
[Headshot Professor Lipkin.jpg](https://commons.wikimedia.org/wiki/File:Headshot_Professor_Lipkin.jpg)
by Katekatechen, released under
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) (original
SHA-1 `0eb3b2d559e31d48253023cfcda9a527ab5aa86f`).

`synthetic-face.js` turns it into the tier-2 video fixtures. The skin
polygon in that file was drawn by hand on this crop.

`strong.y4m` (15 s, loops seamlessly, about 200 MB) is generated, not
committed, by `node test/make-y4m.mjs` for Chrome's fake camera: run it
before `node test/harness.mjs --fixture camera`.
