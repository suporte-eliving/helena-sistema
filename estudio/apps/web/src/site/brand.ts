import { estudioPath } from "@/lib/estudio-path";

// Preserve the origin: existing projects belong to this browser origin.
export const SITE_URL = "http://localhost:3000";

export const SITE_INFO = {
	title: "AI Edita",
	description:
		"Seu estúdio de edição com IA. Crie, refine e mantenha o controle de cada detalhe.",
	url: SITE_URL,
	openGraphImage: estudioPath("/ai-edita-app-icon.png"),
	twitterImage: estudioPath("/ai-edita-app-icon.png"),
	favicon: estudioPath("/ai-edita-app-icon.png"),
};

export const DEFAULT_LOGO_URL = estudioPath("/ai-edita-app-icon.png");
