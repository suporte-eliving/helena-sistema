import { z } from "zod";

const webEnvSchema = z.object({
	// Node
	NODE_ENV: z.enum(["development", "production", "test"]).default("production"),
	ANALYZE: z.string().optional(),
	NEXT_RUNTIME: z.enum(["nodejs", "edge"]).optional(),

	// Public
	NEXT_PUBLIC_SITE_URL: z.url().default("http://localhost:3000"),
	NEXT_PUBLIC_MARBLE_API_URL: z.url().default("https://api.marblecms.com"),

	// Server
	DATABASE_URL: z
		.string()
		.default("postgresql://local:local@127.0.0.1:5432/opencut_local")
		.refine(
			(url) =>
				url.startsWith("postgres://") || url.startsWith("postgresql://"),
			"DATABASE_URL must be a postgres:// or postgresql:// URL",
		),

	BETTER_AUTH_SECRET: z
		.string()
		.default("ai-edita-local-mode-secret-placeholder-32ch"),
	UPSTASH_REDIS_REST_URL: z.url().default("https://local-redis.invalid"),
	UPSTASH_REDIS_REST_TOKEN: z.string().default("local-mode"),
	MARBLE_WORKSPACE_KEY: z.string().default("local-mode"),
	FREESOUND_CLIENT_ID: z.string().default("local-mode"),
	FREESOUND_API_KEY: z.string().default("local-mode"),
});

export type WebEnv = z.infer<typeof webEnvSchema>;

export const webEnv = webEnvSchema.parse(process.env);
