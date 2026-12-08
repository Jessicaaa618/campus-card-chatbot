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

## Notes

- Chinese text is set in 楷体 (KaiTi), Latin in Calibri.
- The campus model is stylised, not a survey-accurate reconstruction.
- Built with Three.js + GSAP; mascot art generated and matted separately, then optimised to WebP.
