# Bibliotecas das cenas sob medida

Arquivos que o motor de render injeta nas cenas escritas pelo agente
(`add_custom_scene`, `libraries`). Ficam aqui, e não em `node_modules`, para
entrarem no pacote portátil junto com `public/`.

- `gsap.min.js` — GSAP 3.13.0 (https://gsap.com), licença padrão gratuita da
  GSAP. Atualize copiando `node_modules/gsap/dist/gsap.min.js`.
- `three.module.min.js` e `three.core.min.js` — three.js 0.181.0
  (https://threejs.org), licença MIT em `three.LICENSE.txt`. Atualize copiando
  de `node_modules/three/build/`.
