import { z } from "zod";
import { isBundledFont } from "../fonts/bundled-fonts.mjs";

/** Native scene primitives. Every frame is a pure function of time, including backward seeking. */
export type EditorialKind =
  | "manchete"
  | "quiz"
  | "ensaio"
  | "colagem"
  | "traco"
  | "filme"
  | "codigo"
  | "painel"
  | "demo"
  | "minimal"
  | "numero"
  | "diorama"
  | "fintech";
const clean = (value: string) => value.replace(/\s+/g, " ").trim();
const color = z.string().regex(/^#[\da-fA-F]{6}$/);
const short = (max: number) => z.string().transform(clean).pipe(z.string().min(1).max(max));
export const editorialSceneParams = z
  .strictObject({
    texto: short(100),
    apoio: z.string().transform(clean).pipe(z.string().max(150)).default(""),
    rotulo: z.string().transform(clean).pipe(z.string().max(32)).default(""),
    destaque: color.default("#A8D998"),
    fundo: color.default("#101611"),
    tinta: color.default("#FFFFFF"),
    fonteTexto: z
      .string()
      .max(60)
      .refine(
        isBundledFont,
        "Use uma fonte empacotada do Estúdio; não há download durante o render.",
      )
      .default("Montserrat"),
    fonteTitulo: z
      .string()
      .max(60)
      .refine(isBundledFont, "Fonte do título não disponível no pacote do Estúdio.")
      .optional(),
    // Percentages of the actual output. The author selects this area after inspecting the footage.
    topo: z.number().finite().min(4).max(75).default(9),
    altura: z.number().finite().min(12).max(65).default(31),
    largura: z.number().int().min(360).max(2160).default(1080),
    alturaTela: z.number().int().min(360).max(3840).default(1920),
    itens: z.string().transform(clean).pipe(z.string().max(210)).default(""),
    valor: z.number().finite().min(-999999999).max(999999999).optional(),
    valor2: z.number().finite().min(-999999999).max(999999999).optional(),
    unidade: z.string().transform(clean).pipe(z.string().max(12)).default(""),
    fonte: z.string().transform(clean).pipe(z.string().max(100)).default(""),
    correta: z.number().int().min(1).max(3).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.topo + value.altura > 92)
      ctx.addIssue({
        code: "custom",
        path: ["altura"],
        message: "A caixa deve terminar até 92% da altura; reduza topo/altura.",
      });
    if (
      value.itens &&
      (value.itens.split("|").length > 3 ||
        value.itens.split("|").some((item) => !item.trim() || item.trim().length > 64))
    )
      ctx.addIssue({
        code: "custom",
        path: ["itens"],
        message: "Use até 3 itens reais separados por |, cada um com 1–64 caracteres.",
      });
  });
export type EditorialSceneParams = z.infer<typeof editorialSceneParams>;
export const htmlText = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const jsData = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

function requirements(kind: EditorialKind, p: EditorialSceneParams) {
  if ((kind === "numero" || kind === "painel") && (p.valor === undefined || !p.fonte))
    throw new Error(
      "Número/gráfico exige valor real e fonte. Não invente dados para completar o template.",
    );
  if (kind === "painel" && ((p.valor ?? 0) < 0 || (p.valor2 ?? 0) < 0))
    throw new Error(
      "Barras desta cena exigem valores não negativos; use Número em Cena para negativos.",
    );
  if (
    kind === "quiz" &&
    (!p.itens ||
      p.itens.split("|").length < 2 ||
      p.correta === undefined ||
      p.correta > p.itens.split("|").length)
  )
    throw new Error(
      "Quiz exige 2–3 alternativas em itens e correta (1–3) confirmada pelo conteúdo.",
    );
  if (kind === "demo" && !p.apoio)
    throw new Error(
      "Demo exige apoio descrevendo uma ação real visível na gravação; não desenha uma interface fictícia.",
    );
}

function content(kind: EditorialKind, p: EditorialSceneParams) {
  const title =
    kind === "manchete"
      ? `<h1 data-fit>${p.texto
          .split(" ")
          .map(
            (word, i) =>
              `<span style="display:inline-block" data-enter="${Math.min(i * 0.055, 0.5)}">${htmlText(word)}</span>`,
          )
          .join(" ")}</h1>`
      : `<h1 data-fit data-enter="0">${htmlText(p.texto)}</h1>`;
  const label = p.rotulo ? `<div class="eyebrow" data-enter="0">${htmlText(p.rotulo)}</div>` : "";
  const support = p.apoio
    ? `<p class="support" data-fit data-enter=".18">${htmlText(p.apoio)}</p>`
    : "";
  const source = p.fonte ? `<div class="source" data-fit>${htmlText(p.fonte)}</div>` : "";
  const items = p.itens.split("|").filter(Boolean);
  switch (kind) {
    case "manchete":
      return `${label}<div class="news-rule" data-grow></div>${title}${support}<div class="news-index" aria-hidden="true">↗</div>`;
    case "quiz":
      return `${label}${title}<div class="options">${items.map((item, i) => `<div class="option" data-option="${i + 1}" data-enter="${0.16 + i * 0.12}"><b>${String.fromCharCode(65 + i)}</b><span data-fit>${htmlText(item.trim())}</span><i aria-hidden="true">✓</i></div>`).join("")}</div><div class="quiz-progress" data-grow></div>`;
    case "ensaio":
      return `${label}<div class="editorial-line" data-grow></div>${title}${support}${source}<div class="folio" aria-hidden="true">/</div>`;
    case "colagem":
      return `${label}<div class="paper paper-title" data-enter="0">${title}<i class="tape" aria-hidden="true"></i></div>${p.apoio ? `<div class="paper paper-support" data-enter=".22"><p data-fit>${htmlText(p.apoio)}</p></div>` : ""}<svg class="scribble" viewBox="0 0 300 70" aria-hidden="true"><path data-draw d="M8 44 Q138 5 278 30 M34 61 Q172 20 291 44"/></svg>`;
    case "traco":
      return `${label}${title}<svg class="stroke" viewBox="0 0 800 100" aria-hidden="true"><path data-draw d="M12 70 C100 35 170 60 258 44 S500 20 788 38"/><path data-draw d="M670 74 Q720 22 785 38 L750 65"/></svg>${support}`;
    case "filme":
      return `<div class="perforations left" aria-hidden="true"></div><div class="perforations right" aria-hidden="true"></div>${label}${title}${support}<div class="film-grain" aria-hidden="true"></div><div class="film-line" data-grow></div>`;
    case "codigo":
      return `<div class="terminal-bar"><i></i><i></i><i></i>${label}</div><div class="code-line"><span aria-hidden="true">›</span><h1 data-fit data-type>${htmlText(p.texto)}</h1><i class="caret" aria-hidden="true"></i></div>${support}<div class="code-rule" data-grow></div>`;
    case "painel":
      return `${label}${title}<div class="chart">${[p.valor, p.valor2]
        .filter((n) => n !== undefined)
        .map(
          (n, i) =>
            `<div class="bar-row"><span class="bar-label" data-fit>${htmlText(items[i] ?? p.unidade)}</span><div class="bar-track"><div data-bar="${i}" class="bar"></div></div><b data-count="${n}"></b></div>`,
        )
        .join("")}</div>${source}`;
    case "demo":
      return `<div class="demo-label" data-enter=".08">${label}${title}${support}</div><div class="demo-target" aria-hidden="true"><div></div><i></i></div><svg class="demo-arrow" viewBox="0 0 500 100" aria-hidden="true"><path data-draw d="M10 20 Q260 20 480 75 L448 78 M480 75 L466 44"/></svg>`;
    case "minimal":
      return `${label}<div class="minimal-rule" data-grow></div>${title}${support}`;
    case "numero":
      return `${label}<div class="number"><b style="font-size:${Math.min(160, (640 / Math.max(1, String(p.valor).length)) * 1.4)}px" data-count="${p.valor}"></b><span>${htmlText(p.unidade)}</span></div>${title}${source}`;
    case "diorama":
      return `<canvas id="world" aria-label="Diorama geométrico em 3D"></canvas><div class="diorama-caption">${label}${title}${support}</div>`;
    case "fintech":
      return `<div class="orbit-line" aria-hidden="true"></div><div class="notification" data-enter=".08"><span class="notification-dot" aria-hidden="true"></span>${label}${title}${support}</div>${items.map((item, i) => `<div class="finance-chip chip-${i}" data-enter="${0.25 + i * 0.12}"><span aria-hidden="true">↗</span><span data-fit>${htmlText(item.trim())}</span></div>`).join("")}`;
  }
}

const CSS = `*{box-sizing:border-box}html,body{margin:0;padding:0;background:transparent;overflow:hidden}body{font-family:Arial,sans-serif;color:var(--ink)}#stage{position:relative;width:var(--w);height:var(--h)}#panel{position:absolute;left:6%;width:88%;top:var(--top);max-height:var(--area);min-height:200px;padding:3.3%;display:flex;flex-direction:column;gap:18px;overflow:hidden;background:var(--bg);border-radius:16px;isolation:isolate}.quiz,.painel,.numero,.diorama,.demo,.fintech{height:var(--area)}h1,p{margin:0}h1{font-size:74px;line-height:1.08;letter-spacing:-2px;max-width:100%;overflow-wrap:anywhere;position:relative;z-index:2}.eyebrow{font-size:26px;letter-spacing:3px;text-transform:uppercase;color:var(--accent);position:relative;z-index:3}.support{font-size:36px;line-height:1.28;position:relative;z-index:2}.source{font-size:23px;line-height:1.2;margin-top:auto;opacity:.8;z-index:2}.news-rule,.editorial-line,.minimal-rule,.code-rule,.film-line{height:7px;background:var(--accent);transform-origin:left;flex:none}.news-index{position:absolute;right:20px;bottom:-38px;font-size:200px;opacity:.11}.options{display:grid;gap:14px;flex:1;min-height:0}.option{display:flex;align-items:center;gap:20px;border:2px solid color-mix(in srgb,var(--ink) 22%,transparent);border-radius:18px;padding:13px 20px;box-shadow:0 7px 0 #0005;min-height:0}.option b{font-size:30px;color:var(--accent)}.option span{font-size:34px;line-height:1.12;flex:1}.option i{opacity:0;font-size:38px;font-style:normal}.quiz-progress{height:5px;background:var(--accent);transform-origin:left}.ensaio{border-radius:0!important;border-left:9px solid var(--accent)}.ensaio h1{font-family:Georgia,serif;font-size:80px;font-weight:normal;letter-spacing:-3px}.ensaio .editorial-line{height:2px;width:24%}.folio{position:absolute;right:15px;bottom:-60px;font-family:Georgia,serif;font-size:220px;color:var(--accent);opacity:.1}.colagem{background:transparent!important;overflow:visible!important;gap:27px!important}.paper{position:relative;padding:26px 32px;background:var(--bg);box-shadow:10px 14px 0 #0007;z-index:2}.paper-title{transform:rotate(-2deg)}.paper-support{transform:rotate(1.7deg);margin-left:45px;margin-right:20px;border-left:12px solid var(--accent)}.paper-support p{font-family:Georgia,serif;font-size:35px;line-height:1.2}.tape{position:absolute;right:25px;top:-16px;width:120px;height:30px;background:var(--accent);opacity:.72;transform:rotate(7deg)}.scribble{height:65px;width:60%;margin-left:35%;overflow:visible;z-index:3}.scribble path,.stroke path,.demo-arrow path{fill:none;stroke:var(--accent);stroke-width:7;stroke-linecap:round;stroke-linejoin:round}.traco{border:1px solid color-mix(in srgb,var(--ink) 20%,transparent);border-radius:3px!important}.traco h1{font-family:Georgia,serif;font-style:italic;font-weight:normal;font-size:78px}.stroke{width:96%;height:66px;flex:none}.filme{border-radius:4px!important;padding-left:8%!important;padding-right:8%!important}.filme h1{font-family:Georgia,serif;font-size:78px;font-weight:normal}.perforations{position:absolute;top:0;bottom:0;width:16px;background:repeating-linear-gradient(transparent 0 13px,var(--ink) 13px 32px,transparent 32px 46px);opacity:.5}.perforations.left{left:20px}.perforations.right{right:20px}.film-grain{position:absolute;inset:0;pointer-events:none;opacity:.06;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='100'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='2' seed='6'/%3E%3C/filter%3E%3Cpath fill='%23fff' filter='url(%23n)' d='M0 0h100v100H0z'/%3E%3C/svg%3E")}.film-line{height:2px;margin-top:auto}.codigo{font-family:monospace;border:2px solid color-mix(in srgb,var(--accent) 40%,transparent)}.terminal-bar{display:flex;gap:12px;align-items:center;border-bottom:1px solid #ffffff30;padding-bottom:22px}.terminal-bar i{display:block;border-radius:50%;width:13px;height:13px;background:var(--accent);opacity:.5}.terminal-bar .eyebrow{margin-left:auto;font-size:21px}.code-line{display:flex;gap:15px;align-items:flex-start;flex:1;padding-top:22px;min-height:0}.code-line>span{font-size:58px;color:var(--accent)}.code-line h1{font-size:58px;letter-spacing:-2px;font-weight:normal}.caret{display:block;width:4px;height:52px;background:var(--accent);flex:none}.chart{display:grid;gap:24px;flex:1;align-content:center}.bar-row{display:grid;grid-template-columns:22% 1fr 18%;gap:18px;align-items:center}.bar-label{font-size:27px}.bar-track{height:50px;border:1px solid #ffffff30;border-radius:5px;overflow:hidden}.bar{height:100%;background:var(--accent);transform-origin:left}.bar-row b{font-size:32px;font-variant-numeric:tabular-nums;text-align:right}.painel h1{font-size:58px}.demo{background:transparent!important;overflow:visible!important;padding:0!important}.demo-label{background:var(--bg);padding:30px;border-left:8px solid var(--accent);max-width:78%;position:relative;z-index:2}.demo h1{font-size:54px}.demo .support{font-size:31px}.demo-target{position:absolute;right:0;bottom:6px;width:100px;height:100px}.demo-target div,.demo-target i{position:absolute;border:3px solid var(--accent);border-radius:50%;inset:0}.demo-target i{inset:28px;background:var(--accent)}.demo-arrow{position:absolute;left:27%;bottom:0;width:63%;height:90px}.minimal{border-radius:0!important;background:transparent!important;padding:2%!important}.minimal h1{font-size:100px;font-weight:800;letter-spacing:-4px;text-shadow:0 2px 18px #0008}.minimal .support{text-shadow:0 2px 12px #000}.minimal-rule{width:12%;height:8px}.number{display:flex;align-items:baseline;gap:20px;color:var(--accent);flex:1;min-height:0}.number b{font-size:160px;font-weight:800;letter-spacing:-7px;font-variant-numeric:tabular-nums}.number span{font-size:43px}.numero h1{font-size:46px;letter-spacing:-1px}.diorama{padding:0!important;background:transparent!important}#world{position:absolute;inset:0;width:100%;height:100%}.diorama-caption{position:absolute;bottom:0;left:0;right:0;padding:24px;background:linear-gradient(transparent,var(--bg));z-index:2}.diorama h1{font-size:46px;letter-spacing:-1px}.diorama .support{font-size:28px}.fintech{background:transparent!important;overflow:visible!important;justify-content:center}.notification{position:relative;border:1px solid color-mix(in srgb,var(--accent) 55%,transparent);background:var(--bg);padding:30px 35px;border-radius:26px;box-shadow:0 20px 55px #0007;z-index:2}.notification-dot{position:absolute;right:26px;top:28px;width:12px;height:12px;border-radius:50%;background:var(--accent)}.fintech h1{font-size:60px;max-width:94%}.fintech .support{font-size:32px}.finance-chip{display:flex;gap:12px;align-items:center;position:relative;max-width:72%;padding:14px 24px;background:var(--bg);border:1px solid color-mix(in srgb,var(--ink) 30%,transparent);border-radius:14px;z-index:3;box-shadow:0 10px 35px #0005;font-size:29px}.finance-chip>span:first-child{color:var(--accent);font-size:30px}.chip-0{margin-left:20%}.chip-1{margin-left:5%}.chip-2{margin-left:24%}.orbit-line{position:absolute;inset:4% 12%;border:1px solid var(--accent);border-radius:50%;transform:rotate(-16deg);opacity:.25}`;

function animation(p: EditorialSceneParams, kind: EditorialKind, duration: number) {
  return `const cfg=${jsData({ p, kind, duration })};
const panel=document.getElementById('panel');const clamp=v=>Math.max(0,Math.min(1,v));const ease=v=>1-Math.pow(1-clamp(v),3);
const enter=[...document.querySelectorAll('[data-enter]')];const typed=[...document.querySelectorAll('[data-type]')].map(e=>({e,text:e.textContent}));
const paths=[...document.querySelectorAll('[data-draw]')].map(e=>({e,len:e.getTotalLength()}));
const values=[...document.querySelectorAll('[data-count]')];const bars=[...document.querySelectorAll('[data-bar]')];const max=Math.max(1,cfg.p.valor||0,cfg.p.valor2||0);
function fit(){for(const e of document.querySelectorAll('[data-fit]')){const base=parseFloat(getComputedStyle(e).fontSize);let size=base;const maxH=e.tagName==='H1'?Math.min(panel.clientHeight*.44,base*2.5):base*2.6;while(size>24&&(e.scrollWidth>e.clientWidth+1||e.scrollHeight>maxH)){size-=1;e.style.fontSize=size+'px'}if(e.scrollWidth>e.clientWidth+2||e.scrollHeight>maxH+2)throw new Error('Texto não cabe: reduza a copy ou aumente a área da cena.')}}
function verifyFit(){if(getComputedStyle(panel).overflow!=='hidden')return;const b=panel.getBoundingClientRect();for(const e of panel.querySelectorAll('[data-fit]')){const r=e.getBoundingClientRect();if(r.top<b.top-2||r.bottom>b.bottom+2)throw new Error('Texto não cabe na área segura: aumente altura ou reduza a copy.')}}window.__templateLayout={kind:cfg.kind,width:cfg.p.largura,height:cfg.p.alturaTela};
window.renderAt=function(time){const t=Math.max(0,Math.min(cfg.duration,Number(time)||0));const fade=1-clamp((t-(cfg.duration-.22))/.22);panel.style.opacity=String(fade);for(const e of enter){const a=ease((t-Number(e.dataset.enter))/.48);e.style.opacity=String(a);e.style.translate='0 '+((1-a)*24)+'px';if(e.tagName==='H1')e.style.clipPath='inset(-15% -15% '+((1-a)*100-15)+'% -15%)'}for(const e of document.querySelectorAll('[data-grow]'))e.style.transform='scaleX('+ease(t/.8)+')';for(const {e,len} of paths){e.style.strokeDasharray=String(len);e.style.strokeDashoffset=String(len*(1-ease((t-.25)/.8)))}for(const {e,text} of typed)e.textContent=text.slice(0,Math.floor(clamp(t/Math.min(1.3,cfg.duration*.4))*text.length));for(const e of values){const n=Number(e.dataset.count)*ease((t-.12)/.95);e.textContent=new Intl.NumberFormat('pt-BR',{maximumFractionDigits:Number.isInteger(Number(e.dataset.count))?0:2}).format(n)}for(const e of bars){const n=e.dataset.bar==='0'?cfg.p.valor:cfg.p.valor2;e.style.width=(100*n/max)+'%';e.style.transform='scaleX('+ease((t-.15)/.9)+')'}for(const e of document.querySelectorAll('[data-option]')){const yes=Number(e.dataset.option)===cfg.p.correta&&t>=Math.min(cfg.duration*.55,2);e.style.borderColor=yes?cfg.p.destaque:'';e.style.background=yes?'color-mix(in srgb,'+cfg.p.destaque+' 18%,transparent)':'';e.querySelector('i').style.opacity=yes?'1':'0'}const target=document.querySelector('.demo-target');if(target)target.style.transform='scale('+(1+.045*Math.sin(t*4))+')';const grain=document.querySelector('.film-grain');if(grain)grain.style.backgroundPosition=(Math.floor(t*12)%7)+'px '+(Math.floor(t*12)%5)+'px';if(window.renderWorld)window.renderWorld(t);};window.renderAt(0);`;
}

function world(p: EditorialSceneParams) {
  return `<script type="module">import * as THREE from 'three';
const canvas=document.getElementById('world'),parent=canvas.parentElement;const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true,preserveDrawingBuffer:true});renderer.setSize(parent.clientWidth,parent.clientHeight);renderer.setPixelRatio(1);renderer.setClearColor(0,0);const scene=new THREE.Scene();const camera=new THREE.PerspectiveCamera(34,parent.clientWidth/parent.clientHeight,.1,100);camera.position.set(5,4,7);camera.lookAt(0,.6,0);scene.add(new THREE.HemisphereLight(0xffffff,0x324033,2.5));const light=new THREE.DirectionalLight(0xffffff,3);light.position.set(3,7,5);scene.add(light);const group=new THREE.Group();scene.add(group);const base=new THREE.Mesh(new THREE.CylinderGeometry(2.7,2.9,.22,48),new THREE.MeshStandardMaterial({color:${jsData(p.fundo)},roughness:.8}));base.position.y=-.15;group.add(base);const blocks=[];for(let i=0;i<3;i++){const material=new THREE.MeshStandardMaterial({color:i===1?${jsData(p.destaque)}:0xe8ebe7,roughness:.6});const cube=new THREE.Mesh(new THREE.BoxGeometry(.95,1.2+i*.28,.95),material);cube.position.set((i-1)*1.25,(1.2+i*.28)/2,0);group.add(cube);blocks.push(cube)}window.renderWorld=(t)=>{group.rotation.y=-.25+Math.sin(t*.25)*.15;blocks.forEach((b,i)=>{const v=Math.max(.001,Math.min(1,(t-i*.12)/.7));b.scale.y=1-Math.pow(1-v,3);b.position.y=(1.2+i*.28)/2*b.scale.y});renderer.render(scene,camera)};window.renderWorld(0);window.__threeReady=true;</script>`;
}

export function buildEditorialScene(
  kind: EditorialKind,
  params: unknown,
  durationSeconds: number,
): string {
  const duration = z.number().finite().min(1.2).max(60).parse(durationSeconds);
  const p = editorialSceneParams.parse(params);
  requirements(kind, p);
  const area = (p.alturaTela * p.altura) / 100;
  if (area < 220 || p.largura * 0.88 < 320)
    throw new Error("Área insuficiente para leitura. Aumente altura ou use texto simples.");
  // Layout uses a 1080px design width and the real aspect ratio, avoiding fixed vertical coordinates.
  const h = Math.round((1080 * p.alturaTela) / p.largura);
  const fontTitle =
    p.fonteTitulo ??
    (["ensaio", "traco", "filme"].includes(kind) ? "Playfair Display" : p.fonteTexto);
  // Publish renderAt only after the real bundled font metrics and (if needed) WebGL are ready.
  const readiness = `window.__publishEditorial=()=>{if(window.__editorialFontsReady&&(${kind === "diorama" ? "window.__threeReady" : "true"})){window.renderAt=window.__drawEditorial;window.renderAt(0)}};document.fonts.ready.then(()=>{fit();verifyFit();window.__editorialFontsReady=true;window.__publishEditorial()}).catch(error=>{window.renderAt=()=>{throw error}});`;
  const script = animation(p, kind, duration)
    .replace("window.renderAt=function(time)", "window.__drawEditorial=function(time)")
    .replace("window.renderAt(0);", readiness);
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>${CSS}body{font-family:"${p.fonteTexto}",sans-serif}#panel h1{font-family:"${fontTitle}",serif}</style></head><body style="--w:1080px;--h:${h}px;--top:${p.topo}%;--area:${p.altura}%;--bg:${p.fundo};--ink:${p.tinta};--accent:${p.destaque}"><div id="stage"><section id="panel" class="${kind}">${content(kind, p)}</section></div><script>${script}</script>${kind === "diorama" ? world(p).replace("window.__threeReady=true;", "window.__threeReady=true;window.__publishEditorial();") : ""}</body></html>`;
}
