/** Provenance/coverage for migration, NOT another operational catalogue or a list appended to every prompt. */
export type ResourceState = "adapted" | "partial" | "existing" | "not_ported";
export type EditorialResource = {
  id: string;
  state: ResourceState;
  targets: string[];
  scope: string;
};
export const LEGACY_RESOURCE_PROVENANCE = {
  primitives: {
    path: "financeiromaxnutrition/motion-studio/src/lib/studio/motion-presets.ts",
    sha256: "cec2cfc7d660f7ce217bcd1c79ce12ac704978bc46855828479de90910412433",
  },
  styles: {
    path: "financeiromaxnutrition/motion-studio/src/lib/studio/estilos/catalogo.json",
    sha256: "4986caac549291365c899b3100420925e42f0f7a008779ba1d1d1a6837a082be",
  },
  decision:
    "Reimplemented selective behaviours in the existing native scene contract. No legacy server, database, authentication or paid library imported.",
};
export const EDITORIAL_PRIMITIVE_COVERAGE: EditorialResource[] = [
  {
    id: "palavra-por-palavra",
    state: "adapted",
    targets: ["manchete-viva/principal"],
    scope: "Staggered words in a headline; speech captions remain in the subtitle pipeline.",
  },
  {
    id: "revelacao-mascara",
    state: "partial",
    targets: ["minimal-monumental/principal", "ensaio-editorial/principal"],
    scope: "Text reveal and line growth; original variants are not all ported.",
  },
  {
    id: "digitacao",
    state: "adapted",
    targets: ["codigo-vivo/principal"],
    scope: "Deterministic character reveal and cursor; text is escaped and never executed.",
  },
  {
    id: "destaque-palavra",
    state: "partial",
    targets: ["traco-de-atelie/principal", "demo-real/principal"],
    scope: "Trace/callout for the selected short phrase; no automatic semantic keyword detection.",
  },
  {
    id: "contagem",
    state: "adapted",
    targets: ["numero-em-cena/principal", "centro-de-comando/principal"],
    scope: "Animated sourced numeric values, locale formatting and comparable bar scale.",
  },
  {
    id: "titulo-empilhado",
    state: "partial",
    targets: ["manchete-viva/principal", "minimal-monumental/principal"],
    scope: "Measured wrapping and staged title; not every original entrance variant.",
  },
  {
    id: "quebra-cinetica",
    state: "partial",
    targets: ["scene-lettering", "add_music"],
    scope:
      "Reuse timestamped native lettering and the music tool's returned beat grid. No automatic lyric alignment or legacy beat planner imported.",
  },
  {
    id: "saida-elegante",
    state: "partial",
    targets: ["ensaio-editorial/principal", "minimal-monumental/principal"],
    scope: "Deterministic exit fade. Original tracking/blur expansion not ported.",
  },
  {
    id: "lower-third",
    state: "partial",
    targets: ["add_text", "update_element"],
    scope:
      "Existing text placement can label a verified name/role. No dedicated animated lower-third preset imported; never infer credentials.",
  },
  {
    id: "cartao-cta",
    state: "partial",
    targets: ["motion-fintech/principal"],
    scope: "Notification card can show an approved CTA; not a linked button or automatic end-card.",
  },
  {
    id: "selo",
    state: "adapted",
    targets: ["licao-divertida/principal"],
    scope: "Correct-answer badge requires verified answer index; no social verification badge.",
  },
  {
    id: "progresso",
    state: "adapted",
    targets: ["licao-divertida/principal", "centro-de-comando/principal"],
    scope: "Scene progress and sourced bars; not project-wide completion inference.",
  },
  {
    id: "formas",
    state: "adapted",
    targets: ["traco-de-atelie/principal", "demo-real/principal", "manchete-viva/principal"],
    scope: "Lines, SVG traces, target rings and frame geometry.",
  },
  {
    id: "adesivo",
    state: "partial",
    targets: ["colagem-de-revista/principal", "licao-divertida/principal"],
    scope: "Tape, scribble and check drawn as native vectors; not an imported asset library.",
  },
  {
    id: "luz",
    state: "existing",
    targets: ["list_effects", "add_effect/light-leak"],
    scope:
      "Use the existing light-leak effect on footage after checking current renderer support; not another scene builder. Grain is not a substitute for light.",
  },
  {
    id: "tela-dividida",
    state: "partial",
    targets: ["insert_media_batch", "update_element"],
    scope:
      "Compose real media using existing tracks/transforms; no dedicated split-screen builder imported. Requires user approval when full-screen footage is requested.",
  },
  {
    id: "assinatura",
    state: "existing",
    targets: ["timeline/image"],
    scope: "Use one official logo asset in the existing timeline; never render a text imitation.",
  },
  {
    id: "cartao-titulo",
    state: "adapted",
    targets: [
      "colagem-de-revista/principal",
      "grao-analogico/principal",
      "motion-fintech/principal",
    ],
    scope:
      "Typed card variants with independent layers and full-frame footage preserved underneath.",
  },
  {
    id: "titulo-3d",
    state: "not_ported",
    targets: [],
    scope:
      "Extruded brand glyphs need validated font geometry; geometric cubes are not extruded text.",
  },
  {
    id: "cartao-3d",
    state: "existing",
    targets: ["scene-layers-3d", "scene-carousel-3d", "scene-phone-3d"],
    scope:
      "Reuse installed 3D scenes; existing capabilities need individual media/parameter checks.",
  },
  {
    id: "cena-fala",
    state: "partial",
    targets: ["add_template_scene"],
    scope:
      "Agent places selected native scene at final transcript times; no automatic per-phrase planner added.",
  },
  {
    id: "cena-estilo",
    state: "adapted",
    targets: ["templates/agent-templates.ts"],
    scope: "One gallery selects distinct editorial builders; no separate Motion Studio service.",
  },
  {
    id: "diorama-3d",
    state: "partial",
    targets: ["diorama-3d/principal"],
    scope:
      "Real Three.js procedural volume scene. No GLB import or complete legacy world/story engine.",
  },
  {
    id: "neon-ui",
    state: "partial",
    targets: ["motion-fintech/principal", "centro-de-comando/principal"],
    scope: "Structured cards/data language; no multi-scene neon trail or fake UI.",
  },
];
export const EDITORIAL_STYLE_COVERAGE: EditorialResource[] = [
  {
    id: "E01",
    state: "adapted",
    targets: ["manchete-viva"],
    scope: "Headline hierarchy and stagger.",
  },
  {
    id: "E02",
    state: "adapted",
    targets: ["ensaio-editorial"],
    scope: "Editorial type and supporting context.",
  },
  {
    id: "E03",
    state: "adapted",
    targets: ["colagem-de-revista"],
    scope: "Layered paper, tape and drawn marks.",
  },
  {
    id: "E04",
    state: "adapted",
    targets: ["traco-de-atelie"],
    scope: "Progressive SVG trace and expressive text.",
  },
  {
    id: "E05",
    state: "partial",
    targets: ["grao-analogico"],
    scope: "Graphic film frame/grain only; footage grading remains a separate existing operation.",
  },
  {
    id: "E06",
    state: "partial",
    targets: ["codigo-vivo"],
    scope: "Safe terminal animation; no original advanced decoder/transitions imported.",
  },
  {
    id: "E07",
    state: "adapted",
    targets: ["centro-de-comando"],
    scope: "Sourced comparable metrics with explicit scale.",
  },
  {
    id: "E08",
    state: "adapted",
    targets: ["demo-real"],
    scope: "Annotations over real footage, no simulated app screens.",
  },
  {
    id: "E09",
    state: "existing",
    targets: ["scenes/speaker-frame.ts", "scenes/behind-speaker.ts"],
    scope: "Presenter composition remains in existing tools, not a fifteenth editorial template.",
  },
  {
    id: "E10",
    state: "adapted",
    targets: ["minimal-monumental"],
    scope: "Large text, whitespace and restrained motion.",
  },
  {
    id: "E11",
    state: "adapted",
    targets: ["numero-em-cena"],
    scope: "Sourced number, label and unit.",
  },
];

/** Only selected functions are described in an editing context. */
export function describeSelectedPrimitives(ids: string[]) {
  return EDITORIAL_PRIMITIVE_COVERAGE.filter((resource) => ids.includes(resource.id)).map(
    ({ id, state, scope }) => ({ id, state, scope }),
  );
}
