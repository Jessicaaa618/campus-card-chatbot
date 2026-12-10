# Campus Card Chatbot — CardJi 咔叽

A single-page, fully client-side demo of a campus-card help desk for Tongji University.
CardJi (咔叽), a doll-like guide, sits in a rowing boat on the campus canal beside a stylised
3D model of the Siping Road campus; the chat panel is the interface.

No build step, no backend, no external CDN — everything is served from this folder.

## Run locally

```bash
python -m http.server 8080
# open http://localhost:8080
```

Opening `index.html` straight from disk also works, but a local server is recommended
(the 3D scene loads its script as a module-free script, and HTTP avoids odd file:// behaviour).

## What is in here

| Path | Purpose |
|---|---|
| `index.html` | Markup, all styles, chat logic, panel animation, boat placement |
| `assets/scene.js` | Three.js campus: procedural buildings, canal, bridge, camera, projection helpers |
| `assets/three.min.js` | Three.js r152 (vendored) |
| `assets/gsap.min.js` | GSAP 3.12.5 (vendored) |
| `assets/cardji3d*.webp` | CardJi sprites, restyled as a stylised 3D character: default, sad (missed answer), mobile water version, avatar crop |
| `assets/fonts/*.woff2` | Self-hosted variable fonts: Source Serif 4 (display), Inter (UI) |
| `assets/scene-fallback.jpg` | Static render shown if WebGL is unavailable |

## Behaviour

- **Sample questions** drive the demo: daily spending limit, transaction history, recovering a
  found card, getting a replacement. The knowledge base is keyword-matched in `KB`; anything else
  falls through to a "not connected yet" answer and CardJi looks dejected.
- **Expand** (top-right) grows the panel leftwards on one GSAP timeline while CardJi drifts
  downstream; the headline never moves — the panel yields to it.
- **Reset** restores the conversation and parks the boat again.
- Speech bubble copy follows state: greeting → thinking → answer found → no answer found.

The knowledge base and the language model are **not** wired up in this build; answers are a
hand-written sample set used to demonstrate the interaction.

## How the campus is modelled

`assets/scene.js` builds the whole diorama procedurally — no model files, no image textures.

- **Bays, not boxes.** Every opening is generated in a bay frame (local X across the facade,
  Y up, +Z out), with a reveal, a projecting sill and a pane set back behind the wall face, so a
  window casts its own shadow line. Bay spacing derives from the face width with a fixed end
  margin, so wide and narrow elevations both stop cleanly at the corner.
- **One physical texture scale.** Surfaces are drawn to 512² canvases (lime plaster, coursed
  ashlar, barrel roof tiles, slate, paving, grass, timber) and UVs are re-derived from world
  position after the merge, divided by the material's tile size. A 4 m wall and a 10 m wall
  therefore show the same brick size. Roof UVs are authored along the slope instead, so tile
  courses keep their pitch on a shallow roof and a steep one alike.
- **Silhouette before polygons.** Roofs carry a rolled ridge, a fascia and verge boards; plinths
  are two-stepped; parapets get stone coping; the library gains a parapet and roof plant, the
  teaching block a stair head and a water tank. Canals get a dressed-stone coping course.
- **Budget.** Everything static is merged per material into 19 draw calls, ~43 k triangles,
  with instanced tree canopies (three lobes each) and a single 2048² shadow map.

**Sun shafts** are a three-pass screen-space effect (sky mask → mask march → additive composite)
at half resolution. Two honest caveats: the "sky" here is the page's paper gradient, so the shafts
read as a soft glow rather than hard beams; and the visible sun is nudged slightly from the key
light's direction to bring it into frame. The composite stops at the chat card's left edge, since
the card is translucent and would otherwise show the bands through the UI. Disabled on small
screens and for `prefers-reduced-motion`; append `?rays=0` to turn it off.

## Typography

Two families, both self-hosted, both variable — 194 KB total, no CDN:

| Role | Face | File |
|---|---|---|
| Display (the H1 only) | Source Serif 4 | `assets/fonts/source-serif-4.woff2` |
| UI, body, every label | Inter | `assets/fonts/inter.woff2` |

Both carry an optical-size axis, so the 40 px headline gets its true display cut and the 10 px
labels get the small cut, from one file each. Everything else is a CSS variable in `:root`:

```
display  40 / 1.13 / 400 / -.019em      mobile 27 -> 22
body     16 / 1.60 / 400 / -.004em      measure capped at 34em
ui       14 / 1.35 / 500 / -.006em
small    13 / 1.50 / 400
label    11 / 1.20 / 500 / .12em
micro    10 / 1.20 / 500 / .14em        the floor — nothing is smaller
```

Display runs on a 1.2 ladder, UI on a 1.143 ladder: from 10 px to 16 px there are only five
steps, and a 1.2 step would separate a label from its body text by more than the whole range.
Note `--measure` is in `em`, not `ch`: a `ch` is the width of the zero (0.63 em in this face), so
`66ch` would hold 85 lowercase characters instead.

Chinese is deliberately **not** downloaded — the only Chinese on the page is the two glyphs of
"咔叽", so both stacks name a humanist CJK fallback (PingFang / YaHei) rather than shipping a
multi-megabyte Song family. A serif display face plus a grotesque UI face is also the pairing that
survives translation: Source Serif 4 has a true Song sibling in Source Han Serif.

Three fixes came out of the audit and are not decorative: form controls do not inherit
`font-family`, so `button,input{font-family:inherit}` was needed (the whole sample-question list
had been rendering in Arial); bubbles stop at 34em instead of 93% of the card, which took the line
from ~90 characters to ~68; and on ≤560 px the copy column was re-fitted so the headline no longer
runs under the speech bubble.

## Notes

- The campus model is stylised, not a survey-accurate reconstruction.
- Built with Three.js + GSAP; mascot art generated and matted separately, then optimised to WebP.

## Opening cost and breakpoints

The page is one file plus a handful of assets, so the cost is in compositing, not transfers.
Two things dominated it and both are now conditional:

- **The poster layout was fixed.** `.copy` and the chat panel were pinned to the top and bottom of
  the viewport, so any window shorter than the sum of the two put the panel straight over the
  headline, and the mascot's water disc — anchored to the panel — landed on the paragraph. Below
  820 px the page is now a normal flex column: nothing can collide at any width or height, the
  page just scrolls. Heights use `dvh` so a collapsing mobile toolbar does not shift the layout
  mid-scroll.
- **Layer count.** Six full-viewport decoration layers (wash, pool, bokeh, sweep, grain, vignette)
  and a `backdrop-filter` on the panel were re-blended on every frame that anything moved. They
  exist to melt the 3D scene into the paper; a phone never loads the scene, so they are dropped
  there, and the panel's blur drops from 30 px to 14 px on desktop (the backdrop is re-blurred per
  frame, and 14 px still reads as glass). The entrance no longer runs on phones either — it was
  ~3 s of animated opacity over those blurred layers, i.e. exactly what "slow to open" looks like.
- `#trail` had `inset:0` but no width/height. `inset` does not stretch a replaced element, so the
  particle canvas stayed at its intrinsic 300×150 and every click outside that corner drew nothing.
- The 3D scene boots on `requestIdleCallback`, and `preserveDrawingBuffer` is off unless the URL
  carries `?shot=1`, so the renderer no longer keeps a second copy of every frame for a
  `toDataURL` nobody calls.
