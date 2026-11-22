import {
  EDITORIAL_POLICY, EDITORIAL_PLAN_SCHEMA, validateEditorialPlan, evaluateEditorialPlan,
  type EditorialPlan, type EditorialFeature, type EditorialEvidence,
} from "../../estudio/apps/web/src/operations/editorial-contract.mjs";

export { EDITORIAL_POLICY, EDITORIAL_PLAN_SCHEMA };
type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const elements = (state: unknown): Obj[] => array(obj(state).tracks).flatMap(track => array(obj(track).elements).map(element => ({
  ...obj(element), trackMuted: obj(track).muted === true, trackHidden: obj(track).hidden === true,
})));
const idOf = (element: Obj) => typeof element.id === "string" ? element.id : "";
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const near = (a: unknown, b: unknown) => Math.abs(number(a) - number(b)) < 0.06;
const success = (output: unknown) => {
  const value = obj(output);
  return output != null && value.ok !== false && !["failed", "cancelled", "running"].includes(String(value.status)) && obj(value.result).ok !== false;
};
const unwrap = (value: unknown) => obj(obj(value).result ?? value);
const sceneTools = new Set(["add_scene", "add_template_scene", "add_custom_scene"]);
const varyingChannels = (animations: unknown) => Object.values(obj(animations)).some(channel => {
  const values = array(obj(channel).keys).map(key => obj(key).value);
  return values.length > 1 && new Set(values.map(value => JSON.stringify(value))).size > 1;
});
// A declared renderAt with an unused parameter is not motion. This only proves
// time-driven authored properties; the rendered look still needs visual review.
const timeDrivenScene = (html: string) => {
  const match = /renderAt\s*=\s*(?:function\s*)?\(?\s*([a-zA-Z_$][\w$]*)\s*\)?\s*(?:=>)?\s*\{?([\s\S]*)/.exec(html);
  if (!match?.[1] || !match[2]) return false;
  const variable = match[1].replace(/[$]/g, "\\$");
  const body = match[2];
  return new RegExp(`\\.(?:time|seek)\\(\\s*${variable}\\b`).test(body) ||
    (new RegExp(`\\b${variable}\\s*(?:[*/+%-]|<|>)|[*/+%-]\\s*${variable}\\b`).test(body) && /\.style\.|setAttribute\(|\.render\(|\.position\.|\.rotation\./.test(body));
};

/** Per-run, tenant-scoped evidence. No model assertion can turn a failed or
 * undone tool call into proof. Original footage is compared to the baseline. */
export class NativeEditorialContract {
  plan: EditorialPlan | null = null;
  initialState: Obj | null = null;
  mutationVersion = 0;
  verifiedVersion = -1;
  inspectedVersion = -1;
  finishFailures = 0;
  private applications: Array<{ tool: string; start: number | null; end: number | null; ids: string[]; features: EditorialFeature[]; targetAssetRef: string }> = [];
  private originalRequestRead = false;
  private mutationBeforePlan = false;
  private importedBrandMedia = new Map<string, string>();

  constructor(readonly request: string, readonly availableTools: string[], readonly brandAssetIds: string[] = []) {}

  markRequestRead() { this.originalRequestRead = true; }

  submit(plan: unknown, state: unknown) {
    const validation = validateEditorialPlan(plan, { request: this.request, durationSeconds: number(obj(state).durationSeconds), availableTools: this.availableTools });
    if (!this.originalRequestRead) validation.errors.push("Leia get_edit_request antes de planejar.");
    if (!array(obj(state).tracks).length || obj(state).nextOffset != null) validation.errors.push("A leitura completa da timeline é obrigatória antes de planejar.");
    if (this.mutationBeforePlan) validation.errors.push("Não é possível registrar retroativamente um plano depois da edição.");
    if (validation.errors.length) return { ok: false, errors: validation.errors };
    if (!this.initialState) this.initialState = obj(state);
    // Revision is allowed, but cannot erase an unfulfilled requirement from the request.
    this.plan = structuredClone(plan) as EditorialPlan;
    return { ok: true, version: EDITORIAL_POLICY.version, plan: this.plan };
  }

  observe(name: string, args: Obj, output: unknown, mutation: boolean) {
    if (name === "verify_timeline") {
      const result = unwrap(output);
      const outer = obj(output);
      const warnings = array(result.warnings);
      // The source is deliberately complete: an energy-detected pause is an
      // observation, not permission to cut the recording to satisfy this gate.
      const preservedPausesOnly = this.plan?.preservation.fullDuration && warnings.length > 0 &&
        warnings.every(warning => typeof warning === "string" && /^\d+ pause\(s\) of /.test(warning));
      const completed = output != null && !["failed", "cancelled", "running"].includes(String(outer.status));
      if (completed && ((!warnings.length && result.ok === true) || preservedPausesOnly)) this.verifiedVersion = this.mutationVersion;
      else this.verifiedVersion = -1;
      return;
    }
    if (!success(output)) return;
    if (name === "get_edit_request") this.markRequestRead();
    if (name === "inspect_frames" && array(obj(output).frames).length) this.inspectedVersion = this.mutationVersion;
    if (!mutation) return;
    this.mutationVersion++;
    if (!this.plan) this.mutationBeforePlan = true;
    const result = unwrap(output);
    if (name === "import_workspace_asset" && typeof args.assetId === "string" && this.brandAssetIds.includes(args.assetId) && typeof result.mediaId === "string") {
      this.importedBrandMedia.set(result.mediaId, args.assetId);
    }
    const referenced = [args.elementId, result.elementId,
      ...array(args.elements).map(item => obj(item).elementId),
      ...array(result.elements).map(item => obj(item).elementId ?? obj(item).id),
      ...array(result.elementIds), ...array(result.createdElements).map(item => obj(item).elementId ?? obj(item).id),
    ].filter((id): id is string => typeof id === "string");
    // Many native bulk tools return a state instead of an ID list.
    const stateElements = elements(result.state ?? result);
    const baselineIds = new Set(elements(this.initialState).map(idOf));
    const ids = [...new Set(referenced.length ? referenced : stateElements.filter(element => !baselineIds.has(idOf(element))).map(idOf))];
    const features: EditorialFeature[] = [];
    if (sceneTools.has(name)) features.push("scene");
    if (name === "add_custom_scene" && /<svg\b[\s\S]*<(?:path|circle|rect|polygon|polyline|line)\b/i.test(String(args.html))) features.push("icon");
    if (["add_effect", "configure_effect", "apply_color_grade", "apply_motion", "animate_element", "add_emphasis_zoom"].includes(name)) features.push("effect");
    if ((name === "apply_motion" && ["fade", "pop"].includes(String(args.preset))) ||
        (name === "animate_element" && args.property === "opacity" && array(args.keyframes).some(frame => number(obj(frame).value) === 0))) features.push("transition");
    if (sceneTools.has(name)) {
      // These tools render timed scene compositions. Their continued presence is
      // checked below; native graphics/custom HTML are still subject to visual QA.
      if (name !== "add_custom_scene" || timeDrivenScene(String(args.html))) features.push("effect");
    }
    if (name === "generate_styled_captions") {
      features.push("caption");
      if (["pulse", "spotlight"].includes(String(args.style))) features.push("animated_caption");
    }
    if (name === "apply_template_to_captions") features.push("caption", "animated_caption");
    if ((name === "insert_media" && this.importedBrandMedia.has(String(args.mediaId))) ||
        (name === "insert_media_batch" && array(args.items).some(item => this.importedBrandMedia.has(String(obj(item).mediaId))))) features.push("brand");
    const start = typeof args.startSeconds === "number" ? args.startSeconds : null;
    this.applications.push({ tool: name, ids, features, start,
      end: start !== null && typeof args.durationSeconds === "number" ? start + args.durationSeconds : null,
      targetAssetRef: String(args.sceneId ?? args.templateId ?? args.mediaId ?? ""),
    });
  }

  evaluate(finalState: unknown) {
    const final = obj(finalState);
    const retained = new Map(elements(final).map(element => [idOf(element), element]));
    const evidence: EditorialEvidence[] = [];
    for (const beat of this.plan?.beats ?? []) {
      for (const applied of this.applications) {
        if (applied.tool !== beat.tool || (beat.resourceId && applied.targetAssetRef !== beat.resourceId)) continue;
        const ids = applied.ids.filter(id => {
          const element = retained.get(id);
          if (applied.tool === "delete_element" && this.plan?.mode === "simple" && beat.features.length === 0) {
            return !element && elements(this.initialState).some(before => idOf(before) === id);
          }
          if (!element) return false;
          const params = obj(element.params);
          if (params.opacity === 0 || element.hidden || element.trackHidden) return false;
          const start = number(element.startSeconds), end = start + number(element.durationSeconds);
          return end > beat.startSeconds && start < beat.endSeconds;
        });
        const features = applied.features.filter(feature => {
          if (feature === "brand") return ids.some(id => retained.get(id)?.type === "image" && this.importedBrandMedia.has(String(retained.get(id)?.mediaId)));
          if (feature === "caption") return ids.some(id => retained.get(id)?.type === "text");
          if (feature === "animated_caption") return ids.some(id => {
            const item = retained.get(id)!;
            return item.type === "text" && (["pulse", "spotlight"].includes(String(obj(item.params)["caption.style"])) || varyingChannels(item.animations));
          });
          if (["effect", "transition"].includes(feature) && !sceneTools.has(applied.tool)) return ids.some(id => {
            const item = retained.get(id)!;
            if (feature === "transition" && this.plan?.preservation.originalFraming && elements(this.initialState).some(before => idOf(before) === id && before.type === "video")) return false;
            return array(item.effects).some(effect => obj(effect).enabled !== false) || varyingChannels(item.animations);
          });
          return true;
        });
        evidence.push({ beatId: beat.id, elementIds: ids, features, verified: ids.length > 0 });
      }
    }
    const initial = this.initialState;
    const original = elements(initial).filter(element => ["video", "audio"].includes(String(element.type)));
    const unchanged = (check: (before: Obj, after: Obj) => boolean) => Boolean(initial && original.length && original.every(before => {
      const after = retained.get(idOf(before));
      return after && before.mediaId === after.mediaId && check(before, after);
    }));
    const fullDuration = near(obj(initial).durationSeconds, final.durationSeconds) && unchanged((before, after) =>
      ["startSeconds", "durationSeconds", "trimStartSeconds", "trimEndSeconds"].every(key => near(before[key], after[key])) && same(before.retime, after.retime));
    const originalFraming = same(obj(obj(initial).project).canvas, obj(final.project).canvas) && unchanged((before, after) => {
      const keys = ["transform.positionX", "transform.positionY", "transform.scaleX", "transform.scaleY", "transform.rotate", "opacity"];
      return !after.hidden && !after.trackHidden && same(before.cutout, after.cutout) && same(before.masks, after.masks) &&
        keys.every(key => same(obj(before.params)[key], obj(after.params)[key]) && same(obj(before.animations)[key], obj(after.animations)[key]));
    });
    const originalAudio = unchanged((before, after) => before.trackMuted === after.trackMuted &&
      (before.isSourceAudioEnabled === false) === (after.isSourceAudioEnabled === false) &&
      (obj(before.params).muted === true) === (obj(after.params).muted === true) &&
      (number(obj(after.params).volume) > -60 || same(obj(before.params).volume, obj(after.params).volume)) &&
      ["startSeconds", "durationSeconds", "trimStartSeconds", "trimEndSeconds"].every(key => near(before[key], after[key])) && same(before.retime, after.retime) &&
      ["fadeIn", "fadeOut"].every(key => near(obj(before.params)[key], obj(after.params)[key])) && same(obj(before.animations).volume, obj(after.animations).volume));
    const result = evaluateEditorialPlan(this.plan, {
      request: this.request, durationSeconds: number(final.durationSeconds), availableTools: this.availableTools, evidence,
      preservation: { fullDuration, originalFraming, originalAudio },
      verification: { timeline: this.verifiedVersion === this.mutationVersion, visual: this.inspectedVersion === this.mutationVersion },
    });
    if (final.nextOffset != null || !array(final.tracks).length) result.errors.push("Não foi possível conferir todos os elementos da timeline.");
    const brandAssets = [...this.importedBrandMedia].map(([mediaId, assetId]) => ({ assetId, mediaId,
      elementIds: [...retained.values()].filter(element => element.mediaId === mediaId && !element.hidden && !element.trackHidden).map(idOf),
    })).filter(asset => asset.elementIds.length);
    if (this.plan?.beats.some(beat => beat.features.includes("brand")) && brandAssets.length > 1) result.errors.push("Mais de uma versão da marca foi aplicada; preserve uma única logo oficial.");
    return { ...result, ok: result.errors.length === 0, evidence, brandAssets, preservation: { fullDuration, originalFraming, originalAudio } };
  }
}
