import type { Metadata } from "next";
import { SITE_INFO, DEFAULT_LOGO_URL } from "@/site/brand";

export const baseMetaData: Metadata = {
	title: { default: SITE_INFO.title, template: "%s · Estúdio" },
	description: SITE_INFO.description,
	applicationName: "Estúdio",
	robots: { index: false, follow: false },
	icons: {
		icon: [{ url: DEFAULT_LOGO_URL, type: "image/png" }],
		shortcut: [DEFAULT_LOGO_URL],
	},
	appleWebApp: { capable: true, title: "Estúdio" },
};
