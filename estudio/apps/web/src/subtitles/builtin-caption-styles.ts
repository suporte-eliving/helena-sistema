import type { SubtitleStyleOverrides } from "./types";

export type CaptionStyleId = "clean" | "boxed" | "pulse" | "spotlight";

export const BUILTIN_CAPTION_STYLES: Array<{
	id: CaptionStyleId;
	name: readonly [string, string];
	preview: string;
}> = [
	{ id: "clean", name: ["Limpa", "Clean"], preview: "FALA NATURAL" },
	{ id: "boxed", name: ["Caixa", "Boxed"], preview: "TEXTO NA CAIXA" },
	{ id: "pulse", name: ["Pulso", "Pulse"], preview: "RITMO E ÊNFASE" },
	{
		id: "spotlight",
		name: ["Palavra em destaque", "Word spotlight"],
		preview: "PALAVRA FORTE",
	},
];

/**
 * Distance from the edge, as a share of the height. On a vertical canvas the
 * platforms cover the bottom fifth with the caption and the buttons, so the
 * subtitle sits just above it: the area `verify_timeline` checks.
 */
const EDGE_MARGIN = 0.13;
const VERTICAL_EDGE_MARGIN = 0.22;

export function getBuiltinCaptionStyle({
	style,
	placement = "bottom",
	canvasSize,
}: {
	style: CaptionStyleId;
	placement?: NonNullable<SubtitleStyleOverrides["placement"]>["verticalAlign"];
	canvasSize?: { width: number; height: number };
}): SubtitleStyleOverrides {
	const vertical =
		canvasSize !== undefined && canvasSize.height > canvasSize.width * 1.3;
	const isSpotlight = style === "spotlight";
	return {
		fontFamily: "Montserrat",
		fontSizeRatioOfPlayHeight: isSpotlight ? 0.03125 : 0.04,
		color: isSpotlight ? "#FFFFFF" : "#ffffff",
		highlightColor: isSpotlight ? "#FFD60A" : "#B9F443",
		fontWeight: "bold",
		lineHeight: 1.15,
		...(isSpotlight
			? {
					outlineColor: "#000000",
					outlineWidth: 0.140625,
					shadowColor: "#000000",
					shadowBlur: 0.2,
					shadowOffsetY: 0.08,
					shadowOpacity: 0.85,
					textTransform: "uppercase" as const,
				}
			: {}),
		background: {
			enabled: style === "boxed",
			color: "#101712",
			paddingX: 10,
			paddingY: 6,
			cornerRadius: 6,
		},
		placement: {
			verticalAlign: placement,
			marginLeftRatio: 0.1,
			marginRightRatio: 0.1,
			marginVerticalRatio:
				vertical && placement !== "middle" ? VERTICAL_EDGE_MARGIN : EDGE_MARGIN,
		},
	};
}

export function builtinCaptionStyleUsesMotion({
	style,
}: {
	style: CaptionStyleId;
}): boolean {
	return style === "pulse" || style === "spotlight";
}
