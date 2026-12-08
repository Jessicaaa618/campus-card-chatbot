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
| `assets/cardji*.webp` | CardJi sprites: default, calm/dry, sad (missed answer), mobile water version |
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

## Notes

- Chinese text is set in 楷体 (KaiTi), Latin in Calibri.
- The campus model is stylised, not a survey-accurate reconstruction.
- Built with Three.js + GSAP; mascot art generated and matted separately, then optimised to WebP.
