import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { withContentCollections } from "@content-collections/next";

const estudioRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../..",
);

const basePath = (process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || "")
	.trim()
	.replace(/\/+$/, "");

const nextConfig = {
	// Lets an isolated test server run beside the main dev server (separate lock/cache).
	distDir: process.env.AI_EDITA_NEXT_DIST_DIR || ".next",
	...(basePath ? { basePath } : {}),
	turbopack: {
		root: estudioRoot,
	},
	outputFileTracingRoot: estudioRoot,
	devIndicators: false,
	compiler: {
		removeConsole: process.env.NODE_ENV === "production",
	},
	reactStrictMode: true,
	productionBrowserSourceMaps:
		process.env.NEXT_PUBLIC_AI_EDITA_LOCAL_MODE !== "1",
	// Remotion's renderer and bundler load platform-specific binaries at runtime.
	// Keeping them external prevents Turbopack from trying to resolve binaries for
	// every OS while still allowing Next's standalone tracer to copy the package.
	serverExternalPackages: ["@remotion/bundler", "@remotion/renderer"],
	output: process.env.ESTUDIO_STANDALONE === "1" ? "standalone" : undefined,
	images: {
		unoptimized: true,
		remotePatterns: [
			{
				protocol: "https",
				hostname: "plus.unsplash.com",
			},
			{
				protocol: "https",
				hostname: "images.unsplash.com",
			},
			{
				protocol: "https",
				hostname: "images.marblecms.com",
			},
			{
				protocol: "https",
				hostname: "lh3.googleusercontent.com",
			},
			{
				protocol: "https",
				hostname: "avatars.githubusercontent.com",
			},
			{
				protocol: "https",
				hostname: "api.iconify.design",
			},
			{
				protocol: "https",
				hostname: "api.simplesvg.com",
			},
			{
				protocol: "https",
				hostname: "api.unisvg.com",
			},
			{
				protocol: "https",
				hostname: "cdn.brandfetch.io",
			},
		],
	},
} satisfies NextConfig;

export default withContentCollections(nextConfig);
