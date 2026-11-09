// Shared by the editor and the renderer. A render must use the same files,
// rather than silently substituting a web font in the headless browser.
export const BUNDLED_FONTS = [
	{ family: "Montserrat", file: "editing-templates/fonts/Montserrat.ttf", weight: "100 900", style: "normal" },
	{ family: "Playfair Display", file: "editing-templates/fonts/PlayfairDisplay.ttf", weight: "400 900", style: "normal" },
	{ family: "Playfair Display", file: "editing-templates/fonts/PlayfairDisplay-Italic.ttf", weight: "400 900", style: "italic" },
	{ family: "Lora", file: "editing-templates/fonts/Lora.ttf", weight: "400 700", style: "normal" },
	{ family: "Lora", file: "editing-templates/fonts/Lora-Italic.ttf", weight: "400 700", style: "italic" },
	{ family: "Anton", file: "editing-templates/fonts/Anton.ttf", weight: "400", style: "normal" },
	{ family: "Archivo Black", file: "editing-templates/fonts/ArchivoBlack.ttf", weight: "400", style: "normal" },
	{ family: "Space Grotesk", file: "editing-templates/fonts/SpaceGrotesk.ttf", weight: "300 700", style: "normal" },
	{ family: "Creato Display", file: "fonts/creato/CreatoDisplay-Regular.otf", weight: "400", style: "normal" },
	{ family: "Creato Display", file: "fonts/creato/CreatoDisplay-Bold.otf", weight: "700", style: "normal" },
];

export function isBundledFont(family) {
	return BUNDLED_FONTS.some((font) => font.family === family);
}

export function bundledFontCss(basePath) {
	return BUNDLED_FONTS.map((font) => `@font-face{font-family:"${font.family}";src:url("${basePath}/${font.file}");font-style:${font.style};font-weight:${font.weight};font-display:swap;}`).join("\n");
}

export function isRenderFontSupported(family) { return isBundledFont(family) || ["sans-serif", "serif", "monospace"].includes(family); }
