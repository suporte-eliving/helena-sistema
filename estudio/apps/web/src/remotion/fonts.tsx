import { useEffect, useState } from "react";
import { cancelRender, continueRender, delayRender, staticFile } from "remotion";
import { BUNDLED_FONTS } from "@/fonts/bundled-fonts.mjs";

const loaded = new Map<string, Promise<void>>();

export function CompositionFonts({ families }: { families: string[] }) {
	const [handle] = useState(() => delayRender("Carregando as fontes da composição"));
	useEffect(() => {
		Promise.all(BUNDLED_FONTS.filter((font) => families.includes(font.family)).map((font) => {
			let pending = loaded.get(font.file);
			if (!pending) {
				const face = new FontFace(font.family, `url("${staticFile(font.file)}")`, { weight: font.weight, style: font.style });
				pending = face.load().then((ready) => { document.fonts.add(ready); });
				loaded.set(font.file, pending);
			}
			return pending;
		})).then(() => continueRender(handle)).catch((error) => cancelRender(error));
	}, [families, handle]);
	return null;
}
