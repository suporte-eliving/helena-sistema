import { ThemeProvider } from "next-themes";
import "./globals.css";
import { Toaster } from "../components/ui/sonner";
import { TooltipProvider } from "../components/ui/tooltip";
import { baseMetaData } from "./metadata";
import { I18nProvider } from "@/i18n";
import { AppearanceProvider } from "@/operations/appearance";
import { GlobalEditQueueHost } from "@/operations/queue-runner";

export const metadata = baseMetaData;

export default function RootLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	const localServerStorage =
		process.env.NEXT_PUBLIC_AI_EDITA_LOCAL_MODE !== "0";
	const estudioBasePath = (
		process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || ""
	).replace(/\/+$/, "");
	const fontFacesCss = `
@font-face {
	font-family: "Montserrat";
	src: url("${estudioBasePath}/editing-templates/fonts/Montserrat.ttf") format("truetype");
	font-style: normal;
	font-weight: 100 900;
	font-display: swap;
}
@font-face {
	font-family: "Playfair Display";
	src: url("${estudioBasePath}/editing-templates/fonts/PlayfairDisplay.ttf") format("truetype");
	font-style: normal;
	font-weight: 400 900;
	font-display: swap;
}
@font-face {
	font-family: "Playfair Display";
	src: url("${estudioBasePath}/editing-templates/fonts/PlayfairDisplay-Italic.ttf") format("truetype");
	font-style: italic;
	font-weight: 400 900;
	font-display: swap;
}
@font-face {
	font-family: "Lora";
	src: url("${estudioBasePath}/editing-templates/fonts/Lora.ttf") format("truetype");
	font-style: normal;
	font-weight: 400 700;
	font-display: swap;
}
@font-face {
	font-family: "Lora";
	src: url("${estudioBasePath}/editing-templates/fonts/Lora-Italic.ttf") format("truetype");
	font-style: italic;
	font-weight: 400 700;
	font-display: swap;
}
@font-face {
	font-family: "Anton";
	src: url("${estudioBasePath}/editing-templates/fonts/Anton.ttf") format("truetype");
	font-style: normal;
	font-weight: 400;
	font-display: swap;
}
@font-face {
	font-family: "Archivo Black";
	src: url("${estudioBasePath}/editing-templates/fonts/ArchivoBlack.ttf") format("truetype");
	font-style: normal;
	font-weight: 400;
	font-display: swap;
}
@font-face {
	font-family: "Space Grotesk";
	src: url("${estudioBasePath}/editing-templates/fonts/SpaceGrotesk.ttf") format("truetype");
	font-style: normal;
	font-weight: 300 700;
	font-display: swap;
}
@font-face {
	font-family: "Creato Display";
	src: url("${estudioBasePath}/fonts/creato/CreatoDisplay-Regular.otf") format("opentype");
	font-weight: 400;
	font-display: swap;
}
@font-face {
	font-family: "Creato Display";
	src: url("${estudioBasePath}/fonts/creato/CreatoDisplay-Bold.otf") format("opentype");
	font-weight: 700;
	font-display: swap;
}
`;
	const basePathBootstrap = estudioBasePath
		? `(()=>{const B=${JSON.stringify(estudioBasePath)};window.__ESTUDIO_BASE_PATH__=B;const P=/^\\/(api\\/(workspace|integrations|remotion|local-storage|element-library|sounds|feedback|health|auth|public-media)|wasm\\/|mediapipe\\/|editing-templates\\/|effects\\/|flags\\/|fonts\\/|icons\\/|logos\\/|open-graph\\/|platform-guides\\/|shapes\\/|sound-library\\/|subtitles\\/|vendor\\/|manifest\\.json|browserconfig\\.xml|landing-page-dark\\.png|ai-edita)/;const rw=(u)=>{if(typeof u!=="string")return u;if(u.startsWith(B+"/")||u===B)return u;if(P.test(u))return B+u;try{const p=new URL(u,window.location.origin);if(p.origin===window.location.origin&&!p.pathname.startsWith(B+"/")&&P.test(p.pathname)){p.pathname=B+p.pathname;return p.toString();}}catch{}return u;};const oF=window.fetch.bind(window);window.fetch=(i,init)=>{if(typeof i==="string")return oF(rw(i),init);if(i instanceof URL)return oF(rw(i.toString()),init);if(i instanceof Request){const nu=rw(i.url);if(nu!==i.url)return oF(new Request(nu,i),init);}return oF(i,init);};const oX=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u,...r){return oX.call(this,m,typeof u==="string"?rw(u):u,...r);};if(typeof window.Audio==="function"){const oA=window.Audio;const wA=function(u,...r){return arguments.length===0?new oA():new oA(typeof u==="string"?rw(u):u,...r);};wA.prototype=oA.prototype;Object.setPrototypeOf(wA,oA);window.Audio=wA;}const fixAttr=(el,attr)=>{const v=el.getAttribute&&el.getAttribute(attr);if(v&&P.test(v)&&!v.startsWith(B+"/"))el.setAttribute(attr,B+v);};for(const el of document.documentElement.querySelectorAll("[src],[href]")){fixAttr(el,"src");fixAttr(el,"href");}const obs=new MutationObserver((list)=>{for(const m of list){if(m.type==="attributes"&&m.target)fixAttr(m.target,m.attributeName);for(const n of m.addedNodes||[]){if(n.nodeType===1){fixAttr(n,"src");fixAttr(n,"href");if(n.querySelectorAll){for(const c of n.querySelectorAll("[src],[href]")){fixAttr(c,"src");fixAttr(c,"href");}}}}}});obs.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["src","href"]});})();`
		: "";

	return (
		<html
			lang="pt-BR"
			data-ai-edita-local-server={localServerStorage ? "true" : "false"}
			suppressHydrationWarning
		>
			<head>
				{basePathBootstrap ? (
					<script dangerouslySetInnerHTML={{ __html: basePathBootstrap }} />
				) : null}
				<link
					rel="manifest"
					href={`${estudioBasePath}/manifest.json`}
					crossOrigin="use-credentials"
				/>
				<style dangerouslySetInnerHTML={{ __html: fontFacesCss }} />
			</head>
			<body className="font-sans antialiased">
				<I18nProvider>
					<ThemeProvider
						attribute="class"
						defaultTheme="dark"
						storageKey="ai-edita-theme"
						disableTransitionOnChange
					>
						<AppearanceProvider>
							<TooltipProvider>
								<Toaster />
								{children}
								<GlobalEditQueueHost />
							</TooltipProvider>
						</AppearanceProvider>
					</ThemeProvider>
				</I18nProvider>
			</body>
		</html>
	);
}
