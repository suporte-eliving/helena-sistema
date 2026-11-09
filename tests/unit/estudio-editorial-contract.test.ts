import { describe, expect, it } from "vitest";
import { NativeEditorialContract, EDITORIAL_POLICY } from "@/lib/estudio/editorial-contract";
import { deriveEditorialRequirements, validateEditorialPlan, evaluateEditorialPlan, type EditorialPlan } from "../../estudio/apps/web/src/operations/editorial-contract.mjs";

const request = "Faça uma edição completa e profissional deste vídeo. Escolha cenas, efeitos e legendas adequados. Preserve enquadramento e áudio originais, do início ao fim.";
const tools = ["add_custom_scene", "generate_styled_captions", "animate_element", "update_element", "apply_motion", "delete_element"];
const source = { id: "source", type: "video", mediaId: "media-source", startSeconds: 0, durationSeconds: 30,
  trimStartSeconds: 0, trimEndSeconds: 0, params: { volume: 0, muted: false, "transform.scaleX": 1, "transform.scaleY": 1 } };
const scene = { id: "scene", type: "video", mediaId: "rendered-scene", startSeconds: 1, durationSeconds: 3, params: {} };
const caption = { id: "caption", type: "text", startSeconds: 3, durationSeconds: 2, params: { "caption.style": "spotlight" } };
const state = (overlays: unknown[] = [], main: unknown = source) => ({ nextOffset: null, durationSeconds: 30,
  project: { canvas: { width: 720, height: 1280 } }, tracks: [{ id: "main", elements: [main] }, { id: "overlays", elements: overlays }] });
const plan = (): EditorialPlan => ({ version: EDITORIAL_POLICY.version, mode: "professional",
  preservation: { fullDuration: true, originalFraming: true, originalAudio: true }, beats: [
    { id: "intro", purpose: "opening", startSeconds: 1, endSeconds: 4, features: ["scene", "effect"], tool: "add_custom_scene", resourceId: "" },
    { id: "speech", purpose: "captions", startSeconds: 0, endSeconds: 30, features: ["animated_caption"], tool: "generate_styled_captions", resourceId: "" },
  ] });
function setup() {
  const contract = new NativeEditorialContract(request, tools);
  contract.markRequestRead();
  expect(contract.submit(plan(), state()).ok).toBe(true);
  return contract;
}
function apply(contract: NativeEditorialContract) {
  // Shapes match get_operation/addCustomScene and generateStyledCaptions:
  // async result is wrapped; captions return their real elementIds directly.
  contract.observe("add_custom_scene", { startSeconds: 1, durationSeconds: 3, html: "window.renderAt = (t) => { tl.time(t); };" },
    { id: "op-scene", operationId: "op-scene", status: "done", kind: "custom_scene", result: { mediaId: "rendered-scene", trackId: "overlays", elementId: "scene", startSeconds: 1, durationSeconds: 3, frames: 90, transparent: true } }, true);
  contract.observe("generate_styled_captions", { style: "spotlight" }, { trackId: "overlays", elementIds: ["caption"], captionCount: 1, style: "spotlight", undoSteps: 1, state: state([scene, caption]) }, true);
}
function check(contract: NativeEditorialContract) {
  contract.observe("verify_timeline", {}, { ok: true, warnings: [] }, false);
  contract.observe("inspect_frames", { timesSeconds: [2, 4] }, { kind: "timeline_frames", projectId: "p", sceneId: "s", frames: [2, 4].map(timeSeconds => ({ timeSeconds, width: 360, height: 640, imageUrl: "data:image/jpeg;base64,AA==" })) }, false);
}

describe("shared editorial policy and native evidence", () => {
  it("requires a public plan with actual available resources before editing", () => {
    const contract = new NativeEditorialContract(request, tools);
    expect(contract.submit(plan(), state()).ok).toBe(false);
    expect(validateEditorialPlan({ ...plan(), beats: [{ ...plan().beats[0], tool: "invented_tool" }] }, { request, availableTools: tools, durationSeconds: 30 }).ok).toBe(false);
    expect(validateEditorialPlan({ ...plan(), beats: [{ ...plan().beats[0], endSeconds: 99 }] }, { request, availableTools: tools, durationSeconds: 30 }).ok).toBe(false);
  });

  it("regresses the real failed approval: clean captions alone cannot complete a rich request", () => {
    const contract = setup();
    contract.observe("list_scene_templates", {}, { templates: [{ id: "known" }] }, false);
    contract.observe("generate_styled_captions", { style: "clean" }, { state: state([{ ...caption, params: { "caption.style": "clean" } }]) }, true);
    check(contract);
    expect(contract.evaluate(state([caption]))).toMatchObject({ ok: false, missingBeatIds: ["intro", "speech"] });
  });

  it("accepts verified retained scenes and animated captions without changing the source", () => {
    const contract = setup(); apply(contract); check(contract);
    expect(contract.evaluate(state([scene, caption]))).toMatchObject({ ok: true,
      preservation: { fullDuration: true, originalFraming: true, originalAudio: true } });
  });

  it("does not treat failed asynchronous rendering or deleted scenes as execution evidence", () => {
    const contract = setup();
    contract.observe("add_custom_scene", {}, { status: "failed", result: { elementId: "scene" } }, true);
    expect(contract.mutationVersion).toBe(0);
    apply(contract); check(contract);
    expect(contract.evaluate(state([caption]))).toMatchObject({ ok: false, missingBeatIds: ["intro"] });
  });

  it("requires visual and technical checks after the final mutation, not stale success", () => {
    const contract = setup(); apply(contract); check(contract);
    contract.observe("update_element", { elementId: "caption", positionY: 300 }, { state: state([scene, caption]) }, true);
    const result = contract.evaluate(state([scene, caption]));
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("Falta verificação técnica posterior à última alteração.");
    expect(result.errors).toContain("Falta inspeção de quadros posterior à última alteração visual.");
  });

  it("blocks source crop, duration loss and muted source even after otherwise successful edits", () => {
    for (const changed of [
      { ...source, durationSeconds: 29 },
      { ...source, params: { ...source.params, "transform.scaleX": 1.2 } },
      { ...source, params: { ...source.params, muted: true } },
      { ...source, isSourceAudioEnabled: false },
      { ...source, hidden: true },
      { ...source, params: { ...source.params, fadeIn: 2 } },
    ]) {
      const contract = setup(); apply(contract); check(contract);
      expect(contract.evaluate(state([scene, caption], changed)).ok).toBe(false);
    }
  });

  it("keeps simple scoped corrections simple and does not impose scenes or effects", () => {
    const simpleRequest = "Apenas corrija a palavra errada na legenda, sem efeitos.";
    expect(deriveEditorialRequirements(simpleRequest).mode).toBe("simple");
    const simple: EditorialPlan = { ...plan(), mode: "simple", preservation: { fullDuration: true, originalFraming: true, originalAudio: true },
      beats: [{ id: "correction", purpose: "requested_change", startSeconds: 3, endSeconds: 5, features: [], tool: "update_element", resourceId: "" }] };
    const contract = new NativeEditorialContract(simpleRequest, tools);
    contract.markRequestRead();
    expect(contract.submit(simple, state([caption])).ok).toBe(true);
    contract.observe("update_element", { elementId: "caption", text: "eLiving" }, { state: state([caption]) }, true);
    contract.observe("verify_timeline", {}, { ok: true, warnings: [] }, false);
    expect(contract.evaluate(state([caption])).ok).toBe(true);
  });

  it("enforces explicit icons and transitions without pretending that an exported MP4 proves them", () => {
    const explicit = "Edite com cenas, ícones, efeitos e transições.";
    expect(deriveEditorialRequirements(explicit).requiredFeatures).toEqual(["scene", "icon", "effect", "transition"]);
    expect(validateEditorialPlan(plan(), { request: explicit }).errors).toContain("O plano omitiu a função pedida: icon.");
    expect(evaluateEditorialPlan(plan(), { request, evidence: [], verification: { timeline: true, visual: true }, preservation: plan().preservation }).ok).toBe(false);
  });

  it("rejects partial timeline reads and retroactive plans", () => {
    const contract = new NativeEditorialContract(request, tools); contract.markRequestRead();
    expect(contract.submit(plan(), { ...state(), nextOffset: 100 }).ok).toBe(false);
    contract.observe("update_element", { elementId: "source" }, { state: state() }, true);
    expect(contract.submit(plan(), state()).ok).toBe(false);
  });

  it("preserves observed natural pauses without waiving face or safe-area warnings", () => {
    const contract = setup(); apply(contract);
    contract.observe("inspect_frames", {}, { frames: [{}] }, false);
    contract.observe("verify_timeline", {}, { status: "completed", result: { ok: false, warnings: ["9 pause(s) of 0.6 s or more"] } }, false);
    expect(contract.evaluate(state([scene, caption])).ok).toBe(true);
    contract.observe("verify_timeline", {}, { status: "completed", result: { ok: false, warnings: ["9 pause(s) of 0.6 s or more", "1 text(s) over the face"] } }, false);
    expect(contract.evaluate(state([scene, caption])).ok).toBe(false);
  });

  it("supports a restricted animated-caption request without imposing additional scenes", () => {
    const text = "Somente legendas animadas neste vídeo.";
    expect(deriveEditorialRequirements(text)).toMatchObject({ mode: "simple", requiredFeatures: ["animated_caption"] });
    const captionsOnly = { ...plan(), mode: "simple", beats: [plan().beats[1]] };
    expect(validateEditorialPlan(captionsOnly, { request: text }).ok).toBe(true);
  });

  it("does not count a static renderAt stub or constant animation keys as motion", () => {
    const contract = setup();
    contract.observe("add_custom_scene", { startSeconds: 1, durationSeconds: 3, html: "window.renderAt = (t) => { label.style.opacity = 1; };" }, { status: "done", result: { elementId: "scene" } }, true);
    contract.observe("generate_styled_captions", { style: "spotlight" }, { elementIds: ["caption"] }, true);
    check(contract);
    expect(contract.evaluate(state([scene, caption])).missingBeatIds).toContain("intro");
  });

  it("recognizes real inline SVG scenes and retained opacity keyframes without cutting footage", () => {
    const request = "Faça edição profissional com cenas, ícones, efeitos e transições.";
    const motion = { ...scene, animations: { opacity: { keys: [{ id: "key-a", time: 0, value: 0, segmentToNext: "linear" }, { id: "key-b", time: 24000, value: 1, segmentToNext: "linear" }] } } };
    const planned: EditorialPlan = { ...plan(), beats: [
      { ...plan().beats[0]!, features: ["scene", "icon", "effect"] },
      { id: "entrance", purpose: "continuity", startSeconds: 1, endSeconds: 4, features: ["transition"], tool: "apply_motion", resourceId: "" },
    ] };
    const contract = new NativeEditorialContract(request, tools); contract.markRequestRead();
    expect(contract.submit(planned, state()).ok).toBe(true);
    contract.observe("add_custom_scene", { startSeconds: 1, durationSeconds: 3, html: '<svg viewBox="0 0 24 24"><path d="M2 2 L20 20"/></svg><script>window.renderAt = (t) => { tl.time(t); };</script>' }, { status: "done", result: { elementId: "scene" } }, true);
    contract.observe("apply_motion", { elements: [{ trackId: "overlays", elementId: "scene" }], preset: "fade" }, { modifiedElements: [{ trackId: "overlays", elementId: "scene" }], preset: "fade", undoSteps: 1, state: state([motion]) }, true);
    check(contract);
    expect(contract.evaluate(state([motion])).ok).toBe(true);
    const constant = { ...motion, animations: { opacity: { keys: [{ time: 0, value: 1 }, { time: 24000, value: 1 }] } } };
    expect(contract.evaluate(state([constant])).ok).toBe(false);
  });

  it("refuses hidden visual tracks and muted source tracks", () => {
    const contract = setup(); apply(contract); check(contract);
    const muted = state([scene, caption]);
    Object.assign(muted.tracks[0]!, { muted: true });
    expect(contract.evaluate(muted).preservation.originalAudio).toBe(false);
    const hidden = state([scene, caption]);
    Object.assign(hidden.tracks[1]!, { hidden: true });
    expect(contract.evaluate(hidden).missingBeatIds).toEqual(["intro", "speech"]);
  });

  it("respects a professional but explicitly static request and local negation", () => {
    const staticRequest = "Edição profissional sem animações nem efeitos, apenas cortes.";
    const requirements = deriveEditorialRequirements(staticRequest);
    expect(requirements.mode).toBe("simple");
    expect(requirements.requiredFeatures).toEqual([]);
    expect(requirements.forbiddenFeatures).toContain("effect");
    const simple = { ...plan(), mode: "simple", beats: [{ ...plan().beats[0], features: [], tool: "update_element" }] };
    expect(validateEditorialPlan(simple, { request: staticRequest }).ok).toBe(true);
    expect(validateEditorialPlan(plan(), { request: staticRequest }).ok).toBe(false);
    expect(deriveEditorialRequirements("Sem música, use cenas e ícones, mas não adicione efeitos.").requiredFeatures).toEqual(["scene", "icon"]);
    expect(deriveEditorialRequirements("Não quero vídeo básico, quero cenas, ícones e efeitos.").requiredFeatures).toEqual(["scene", "icon", "effect"]);
  });

  it("completes a requested deletion from its successful receipt plus final absence", () => {
    const contract = new NativeEditorialContract("Remova apenas este texto.", tools); contract.markRequestRead();
    const removal: EditorialPlan = { ...plan(), mode: "simple", beats: [{ id: "remove", purpose: "requested_change", startSeconds: 3, endSeconds: 5, features: [], tool: "delete_element", resourceId: "" }] };
    expect(contract.submit(removal, state([caption])).ok).toBe(true);
    contract.observe("delete_element", { trackId: "overlays", elementId: "caption" }, state(), true);
    contract.observe("verify_timeline", {}, { ok: true, warnings: [] }, false);
    expect(contract.evaluate(state()).ok).toBe(true);
    expect(contract.evaluate(state([caption])).ok).toBe(false);
  });

  it("requires brand provenance from the tenant's brand asset and records the imported media mapping", () => {
    const brandTools = [...tools, "import_workspace_asset", "insert_media"];
    const logo = { id: "logo", type: "image", mediaId: "logo-media", startSeconds: 1, durationSeconds: 3, params: {} };
    const branded: EditorialPlan = { ...plan(), beats: [...plan().beats, { id: "brand", purpose: "brand", startSeconds: 1, endSeconds: 4, features: ["brand"], tool: "insert_media", resourceId: "" }] };
    for (const assetId of ["official-brand-asset", "unrelated-image"]) {
      const contract = new NativeEditorialContract(request, brandTools, ["official-brand-asset"]); contract.markRequestRead();
      expect(contract.submit(branded, state()).ok).toBe(true); apply(contract);
      contract.observe("import_workspace_asset", { assetId }, { status: "done", result: { mediaId: "logo-media", name: "logo.png" } }, true);
      contract.observe("insert_media", { mediaId: "logo-media", startSeconds: 1, imageDurationSeconds: 3 }, { elementId: "logo", trackId: "overlays", state: state([scene, caption, logo]) }, true);
      check(contract);
      const result = contract.evaluate(state([scene, caption, logo]));
      expect(result.ok).toBe(assetId === "official-brand-asset");
      if (result.ok) expect(result.brandAssets).toEqual([{ assetId, mediaId: "logo-media", elementIds: ["logo"] }]);
    }
  });

  it("cannot omit an explicitly requested official logo and does not add one when prohibited", () => {
    const withBrand = `${request} Use uma única logo oficial da marca.`;
    expect(deriveEditorialRequirements(withBrand).requiredFeatures).toContain("brand");
    expect(validateEditorialPlan(plan(), { request: withBrand }).errors).toContain("O plano omitiu a função pedida: brand.");
    const withoutBrand = `${request} Sem logo.`;
    expect(deriveEditorialRequirements(withoutBrand).requiredFeatures).not.toContain("brand");
    expect(deriveEditorialRequirements(withoutBrand).forbiddenFeatures).toContain("brand");
    expect(deriveEditorialRequirements("Não altere a logo existente.").forbiddenFeatures).not.toContain("brand");
  });
});
