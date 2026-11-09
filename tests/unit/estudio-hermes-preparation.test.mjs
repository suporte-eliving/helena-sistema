import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareHermesBrand, inspectBrandImage } from "../../estudio/apps/web/src/operations/hermes-brand-preparation.mjs";
import { evaluateHermesEditorial } from "../../estudio/apps/web/src/operations/hermes-editorial-review.mjs";
import { hermesBoundEditInvocation } from "../../estudio/apps/web/src/operations/hermes-runtime-diagnostics.mjs";

const temporary = [];
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6D3sAAAAASUVORK5CYII=", "base64");
const org = "11111111-2222-4333-8444-555555555555";
function folder() { const dir=fs.mkdtempSync(path.join(os.tmpdir(), "hermes-brand-test-")); temporary.push(dir); return dir; }
afterEach(() => { for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive:true, force:true }); });

describe("preparação permanente de marca Hermes", () => {
  it("resolve a logo configurada pela rota oficial no armazenamento da organização", async () => {
    const root=folder(); fs.mkdirSync(path.join(root,"branding")); fs.writeFileSync(path.join(root,"branding/logoLight.png"),png);
    const result=await prepareHermesBrand({ settings:{ appearance:{ productName:"Empresa",logoLight:"/api/workspace/branding?kind=logoLight&v=1" } },
      workspace:{assets:[]},context:{orgId:org},dataRoot:root,workDir:root });
    expect(result.available).toBe(true); expect(result.identity.name).toBe("Empresa");
    expect(result.width).toBe(1); expect(result.sha256).toHaveLength(64);
  });
  it("usa um único asset explicitamente marcado como marca, sem inferência por nome", async () => {
    const root=folder(),file=path.join(root,"logo.png"); fs.writeFileSync(file,png);
    const result=await prepareHermesBrand({settings:{},workspace:{assets:[{id:"logo",kind:"brand",file,orgId:org}]},context:{orgId:org,orgName:"Nome real"},dataRoot:root,workDir:root});
    expect(result.assetId).toBe("logo"); expect(result.identity.name).toBe("Nome real");
  });
  it("não escolhe silenciosamente outra empresa, outro arquivo ou entre marcas ambíguas", async () => {
    const root=folder();
    const result=await prepareHermesBrand({settings:{appearance:{productName:"Estúdio de Conteúdo"}},workspace:{assets:[{kind:"brand",id:"a"},{kind:"brand",id:"b"}]},dataRoot:root,workDir:root});
    expect(result.available).toBe(false); expect(result.identity.name).toBe("");
    const other=folder(),file=path.join(other,"x.png"); fs.writeFileSync(file,png);
    await expect(prepareHermesBrand({settings:{},workspace:{assets:[{kind:"brand",file}]},dataRoot:root,workDir:root})).rejects.toThrow(/organização/);
    const foreign=await prepareHermesBrand({settings:{},workspace:{assets:[{kind:"brand",file,orgId:"outra"}]},context:{orgId:org},dataRoot:root,workDir:root});
    expect(foreign.available).toBe(false);
  });
  it("não trata página HTML ou GLB como logo raster", () => {
    expect(() => inspectBrandImage(Buffer.from("<html>Drive login</html>"))).toThrow(/imagem raster/);
    expect(() => inspectBrandImage(Buffer.from("glTFxxx"))).toThrow(/imagem raster/);
  });
  it("leva a declaração de fontes ao executor da mesma organização", () => {
    const media={sourceUrl:"https://gcdn.picsart.com/v.mp4",sourceMetadata:[{url:"https://gcdn.picsart.com/v.mp4",durationSeconds:30,hasAudio:true}],officialLogoUrl:"https://gcdn.picsart.com/logo.png"};
    const call=hermesBoundEditInvocation({status:"bound",orgId:org,args:[]},"pedido",media);
    expect(JSON.parse(call.stdin)).toMatchObject({organizationId:org,sourceMetadata:media.sourceMetadata,officialLogoUrl:media.officialLogoUrl});
  });
});

describe("entrega parcial não recebe conclusão editorial", () => {
  const plan={version:"2026-11-09.1",mode:"professional",preservation:{fullDuration:true,originalFraming:true,originalAudio:true},beats:[
    {id:"opening",purpose:"opening",startSeconds:0,endSeconds:5,features:["scene","effect"],tool:"picsart_scene_export",resourceId:"composition"}]};
  const receipt={plan,evidence:[{beatId:"opening",features:["scene","effect"],elementIds:["opening--panel"],verified:true}],verification:{timeline:true,visual:true},preservation:plan.preservation,agentReportedPartial:false};
  it("exige evidência real e não apenas um plano ou resumo otimista", () => {
    expect(evaluateHermesEditorial({plan,agentReportedPartial:false},{request:"Edição profissional",durationSeconds:5}).complete).toBe(false);
    expect(evaluateHermesEditorial(undefined,{request:"Edição profissional"}).complete).toBe(false);
    expect(evaluateHermesEditorial({...receipt,plan:{beats:["invalid"]}}).complete).toBe(false);
  });
  it("aprova somente requisitos aplicados e verificados e mantém uma declaração parcial", () => {
    expect(evaluateHermesEditorial(receipt,{request:"Edição profissional",durationSeconds:5}).complete).toBe(true);
    expect(evaluateHermesEditorial({...receipt,agentReportedPartial:true},{request:"Edição profissional",durationSeconds:5}).complete).toBe(false);
    expect(evaluateHermesEditorial(receipt,{request:"Edição com cenas, efeitos e ícones",durationSeconds:5}).complete).toBe(false);
  });
});
