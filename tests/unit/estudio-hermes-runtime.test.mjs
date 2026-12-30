// @vitest-environment node
// O runtime do Estúdio importa a persistência nativa do Node (node:sqlite).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	diagnoseHermesRuntime,
	hermesBoundEditInvocation,
	hermesRuntimeEnvironment,
	parseHermesRuntimeDiagnostic,
	resolveHermesRuntimeBinding,
	verifyHermesRemoteMedia,
} from "../../estudio/apps/web/src/operations/hermes-runtime-diagnostics.mjs";

const ORG_A = "11111111-2222-4333-8444-555555555555";
const ORG_B = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const NOW = Date.parse("2026-11-06T20:00:00.000Z");
const binding = { status: "bound", orgId: ORG_A, command: "ssh", args: ["-T", "server", "/opt/hermes-estudio/bridge"], transport: "ssh-cli" };
const temporary = [];
afterEach(() => { for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function evidence(overrides = {}) {
	return {
		schemaVersion: 1, organizationId: ORG_A, checkedAt: new Date(NOW).toISOString(),
		hermes: { reachable: true, version: "0.9.0" },
		openai: { authenticated: true, catalogVerified: true, provider: "openai-codex", model: "gpt-6-astra", modelAvailable: true },
		picsart: { configuredServers: ["picsart-gen-ai", "picsart-2"], connectedServers: ["picsart-gen-ai"], toolsCount: 92 },
		...overrides,
	};
}

function childWithOutput(output, exitCode = 0) {
	const child = new EventEmitter();
	child.stdout = new PassThrough();
	child.kill = vi.fn();
	queueMicrotask(() => { child.stdout.write(output); child.emit("close", exitCode); });
	return child;
}

function childWithStdinCapture(respondFn) {
	const child = new EventEmitter();
	child.stdin = new PassThrough();
	child.stdout = new PassThrough();
	child.stderr = new PassThrough();
	child.kill = vi.fn();
	let stdinRaw = "";
	child.stdin.on("data", (chunk) => {
		stdinRaw += chunk.toString("utf8");
	});
	child.stdin.on("end", () => {
		queueMicrotask(() => {
			const payload = stdinRaw ? JSON.parse(stdinRaw) : null;
			const output = respondFn(payload);
			child.stdout.write(
				typeof output === "string" ? output : JSON.stringify(output),
			);
			child.emit("close", 0);
		});
	});
	return child;
}

describe("diagnóstico do executor Hermes por organização", () => {
	it("não herda comando ou credenciais globais quando a organização não tem vínculo", async () => {
		const resolved = resolveHermesRuntimeBinding({
			orgId: ORG_B, integrated: true, settings: { hermesCommand: "tenant-controlled" },
			env: { HERMES_CLI_COMMAND: "global-hermes", PICSART_OAUTH_TOKEN: "private", ESTUDIO_HERMES_RUNTIME_BINDINGS: JSON.stringify({ [ORG_A]: binding }) },
		});
		const spawn = vi.fn();
		const lookup = vi.fn();
		const result = await diagnoseHermesRuntime({ binding: resolved, spawn, findExecutable: lookup, now: () => NOW });
		expect(result.bindingStatus).toBe("unconfigured");
		expect(result.hermesReachable).toBe(false);
		expect(result.openai.status).toBe("unverified");
		expect(result.picsart.status).toBe("unverified");
		expect(spawn).not.toHaveBeenCalled();
		expect(lookup).not.toHaveBeenCalled();
	});

	it("lê o arquivo de instalação e recusa env inválida sem usar o arquivo ou outra organização", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-runtime-binding-"));
		temporary.push(dir);
		const file = path.join(dir, "runtime-bindings.json");
		fs.writeFileSync(file, JSON.stringify({ [ORG_A]: binding }));
		expect(resolveHermesRuntimeBinding({ orgId: ORG_A, integrated: true, bindingsFile: file, env: {} })).toMatchObject(binding);
		expect(resolveHermesRuntimeBinding({ orgId: ORG_A, integrated: true, bindingsFile: file, env: { ESTUDIO_HERMES_RUNTIME_BINDINGS: "{" } }).status).toBe("invalid");
		expect(resolveHermesRuntimeBinding({ orgId: ORG_B, integrated: true, bindingsFile: file, env: {} }).status).toBe("unconfigured");
	});

	it("mede o wrapper vinculado, separa OpenAI/MCP e descarta campos secretos do resultado", async () => {
		const raw = evidence({ access_token: "never-return-this", openai: { ...evidence().openai, token: "also-secret" } });
		const spawn = vi.fn(() => childWithOutput(JSON.stringify(raw)));
		const result = await diagnoseHermesRuntime({ binding, spawn, findExecutable: () => "/usr/bin/ssh", now: () => NOW, env: { PATH: "/bin", OPENAI_API_KEY: "host-secret" } });
		expect(spawn.mock.calls[0][1]).toEqual([...binding.args, "--estudio-diagnostics", "--organization-id", ORG_A]);
		expect(spawn.mock.calls[0][2].env).toEqual({ PATH: "/bin" });
		expect(result).toMatchObject({ checkedAt: raw.checkedAt, transport: "ssh-cli", bindingStatus: "bound", hermesReachable: true, hermesVersion: "0.9.0" });
		expect(result.openai).toMatchObject({ status: "authenticated", model: "gpt-6-astra", modelAvailable: true });
		expect(result.picsart).toMatchObject({ status: "connected", connectedServers: ["picsart-gen-ai"], toolsCount: 92 });
		expect(JSON.stringify(result)).not.toContain("secret");
		expect(JSON.stringify(result)).not.toContain("never-return-this");
	});

	it("não transforma token presente ou modelo indisponível em prova de disponibilidade", () => {
		const unverified = parseHermesRuntimeDiagnostic(evidence({ openai: { ...evidence().openai, catalogVerified: false } }), binding, NOW);
		expect(unverified.openai).toMatchObject({ status: "unverified", authenticated: false, modelAvailable: null });
		const unsupported = parseHermesRuntimeDiagnostic(evidence({ openai: { ...evidence().openai, modelAvailable: false } }), binding, NOW);
		expect(unsupported.openai).toMatchObject({ status: "authenticated", modelAvailable: false });
		const noMcp = parseHermesRuntimeDiagnostic(evidence({ picsart: { configuredServers: ["picsart-gen-ai"], connectedServers: [], toolsCount: 0 } }), binding, NOW);
		expect(noMcp.openai.authenticated).toBe(true);
		expect(noMcp.picsart.status).toBe("unavailable");
	});

	it.each([
		{ organizationId: ORG_B },
		{ checkedAt: new Date(NOW - 121_000).toISOString() },
		{ checkedAt: new Date(NOW + 31_000).toISOString() },
		{ schemaVersion: 2 },
		{ picsart: { configuredServers: [], connectedServers: ["other-org"], toolsCount: 92 } },
	])("recusa prova de outra organização, velha ou incompatível (%j)", (patch) => {
		expect(() => parseHermesRuntimeDiagnostic(evidence(patch), binding, NOW)).toThrow();
	});

	it("tolera o pequeno desvio de relógio entre Windows e VPS sem aceitar prova futura distante", () => {
		const result = parseHermesRuntimeDiagnostic(evidence({ checkedAt: new Date(NOW + 11_000).toISOString() }), binding, NOW);
		expect(result.hermesReachable).toBe(true);
		expect(result.openai.authenticated).toBe(true);
	});

	it("preserva identidade e pastas de sistema necessárias ao OpenSSH do Windows sem herdar segredos", () => {
		const osEnv = { USERNAME: "service", USERDOMAIN: "HOST", APPDATA: "C:/Users/service/AppData/Roaming", LOCALAPPDATA: "C:/Users/service/AppData/Local", PROGRAMDATA: "C:/ProgramData" };
		expect(hermesRuntimeEnvironment(binding, { ...osEnv, OPENAI_API_KEY: "private" })).toEqual(osEnv);
	});

	it("falha sem divulgar stdout quando o wrapper devolve conteúdo inválido", async () => {
		const result = await diagnoseHermesRuntime({ binding, spawn: () => childWithOutput("private-token: do-not-leak"), findExecutable: () => "ssh", now: () => NOW });
		expect(result.hermesReachable).toBe(false);
		expect(JSON.stringify(result)).not.toContain("do-not-leak");
	});

	it("encerra diagnóstico que excede o prazo e limita saída de processo", async () => {
		const child = new EventEmitter();
		child.stdout = new PassThrough();
		child.kill = vi.fn();
		const timedOut = await diagnoseHermesRuntime({ binding, spawn: () => child, findExecutable: () => "ssh", now: () => NOW, timeoutMs: 5 });
		expect(child.kill).toHaveBeenCalledOnce();
		expect(timedOut.hermesDetail).toContain("tempo limite");
		const oversized = await diagnoseHermesRuntime({ binding, spawn: () => childWithOutput("x".repeat(65_537)), findExecutable: () => "ssh", now: () => NOW });
		expect(oversized.hermesReachable).toBe(false);
	});

	it("preserva modo CLI local sem declarar OAuth ou MCP a partir de uma versão", async () => {
		const local = resolveHermesRuntimeBinding({ integrated: false, settings: {}, env: {} });
		const spawn = vi.fn(() => childWithOutput("Hermes Agent 0.9.0\n"));
		const result = await diagnoseHermesRuntime({ binding: local, findExecutable: () => "hermes", spawn, now: () => NOW });
		expect(spawn.mock.calls[0][1]).toEqual(["--version"]);
		expect(result).toMatchObject({ bindingStatus: "local", hermesReachable: true, hermesVersion: "0.9.0" });
		expect(result.openai.authenticated).toBe(false);
		expect(result.picsart.status).toBe("unverified");
	});

	it("envia edição pelo mesmo vínculo, com briefing só no stdin e sem credenciais do host", () => {
		const briefing = 'Edite o vídeo; $(touch /tmp/should-not-run) "quoted"\nTexto completo';
		const invocation = hermesBoundEditInvocation(binding, briefing);
		expect(invocation.args).toEqual([...binding.args, "--estudio-edit", "--organization-id", ORG_A]);
		expect(invocation.args.join(" ")).not.toContain(briefing);
		expect(JSON.parse(invocation.stdin)).toEqual({ schemaVersion: 1, organizationId: ORG_A, briefing, outputFileName: "export.mp4" });
		expect(hermesRuntimeEnvironment(binding, { PATH: "/bin", HOME: "/home/service", SSH_AUTH_SOCK: "/run/agent", PICSART_OAUTH_TOKEN: "private", HERMES_API_KEY: "private", INTERNAL_SECRET: "private" })).toEqual({ PATH: "/bin", HOME: "/home/service", SSH_AUTH_SOCK: "/run/agent" });
		expect(() => hermesBoundEditInvocation({ ...binding, status: "unconfigured" }, briefing)).toThrow();
	});

	it("exige mídia HTTPS acessível antes da edição remota e mantém links no stdin", async () => {
		const fetchImpl = vi.fn(async () => new Response(null, { status: 200, headers: { "content-type": "video/mp4", "content-length": "2048" } }));
		const media = await verifyHermesRemoteMedia({ sourceUrl: "https://studio.example/public/main.mp4", supportUrl: "https://studio.example/public/support.mp4", requiresSupport: true, fetchImpl });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		expect(fetchImpl.mock.calls[0][1]).toMatchObject({ method: "HEAD", redirect: "error" });
		const input = JSON.parse(hermesBoundEditInvocation(binding, "Briefing", { ...media, organizationId: ORG_B }).stdin);
		expect(input).toMatchObject({ organizationId: ORG_A, ...media });
	});

	it.each(["", "C:\\Videos\\main.mp4", "http://studio.example/main.mp4", "https://127.0.0.1/main.mp4", "https://user:secret@studio.example/main.mp4"])("recusa referência remota imprópria sem iniciar transferência (%s)", async (sourceUrl) => {
		const fetchImpl = vi.fn();
		await expect(verifyHermesRemoteMedia({ sourceUrl, fetchImpl })).rejects.toThrow("entregar a mídia");
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it.each([
		{ status: 401, headers: { "content-type": "text/html", "content-length": "400" } },
		{ status: 200, headers: { "content-type": "text/html", "content-length": "400" } },
		{ status: 200, headers: { "content-type": "video/mp4", "content-length": "0" } },
	])("recusa login, página HTML ou arquivo vazio na entrega remota", async (response) => {
		const fetchImpl = vi.fn(async () => new Response(null, response));
		await expect(verifyHermesRemoteMedia({ sourceUrl: "https://studio.example/main.mp4?private-token", fetchImpl })).rejects.toThrow("entregar a mídia");
	});

	it("aceita múltiplos vídeos e locução MP3 no CDN oficial da Picsart (application/octet-stream com extensão válida)", async () => {
		const clipUrls = Array.from({ length: 7 }, (_, i) => `https://gcdn.picsart.com/picsart-mcp/clip-${i + 1}.mp4`);
		const voiceoverUrl = "https://gcdn.picsart.com/picsart-mcp/voiceover-ptbr.mp3";
		const fetchImpl = vi.fn(async () =>
			new Response(null, {
				status: 200,
				headers: { "content-type": "application/octet-stream", "content-length": "8192" },
			}),
		);

		const media = await verifyHermesRemoteMedia({
			sourceUrl: clipUrls[0],
			sourceUrls: clipUrls,
			voiceoverUrl,
			fetchImpl,
		});
		expect(fetchImpl).toHaveBeenCalledTimes(8);
		expect(media).toEqual({
			sourceUrl: clipUrls[0],
			sourceUrls: clipUrls,
			voiceoverUrl,
		});

		const invocation = hermesBoundEditInvocation(binding, "Junte os 7 vídeos em 1 Reel", media);
		const parsedStdin = JSON.parse(invocation.stdin);
		expect(parsedStdin).toMatchObject({
			schemaVersion: 1,
			organizationId: ORG_A,
			sourceUrl: clipUrls[0],
			sourceUrls: clipUrls,
			voiceoverUrl,
		});
	});

	it("faz upload direto para o CDN temporário da Picsart quando executado em localhost sem túnel", async () => {
		const { uploadLocalFileToPicsart } = await import(
			"../../estudio/apps/web/src/operations/media-host.mjs"
		);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-picsart-upload-"));
		temporary.push(dir);
		const sampleMp4 = path.join(dir, "take-1.mp4");
		fs.writeFileSync(sampleMp4, Buffer.alloc(2048, 7));

		const fetchImpl = vi.fn(async () =>
			new Response(
				JSON.stringify({
					status: "success",
					response: {
						url: "https://gcdn.picsart.com/picsart-mcp/take-1.mp4",
					},
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			),
		);

		const uploaded = await uploadLocalFileToPicsart(sampleMp4, {
			mimeType: "video/mp4",
			fileName: "take-1.mp4",
			fetchImpl,
		});
		expect(uploaded.url).toBe("https://gcdn.picsart.com/picsart-mcp/take-1.mp4");
		expect(fetchImpl).toHaveBeenCalledOnce();
		expect(fetchImpl.mock.calls[0][0]).toBe("https://upload.picsart.com/v2/files");
		await uploaded.cleanup();
	});

	it("isola operações multi-redes sociais da Picsart por orgId no bridge e no cache", async () => {
		const {
			buildHermesSocialInvocation,
			extractSocialPublishOutcome,
			getPicsartSocialStatus,
			invalidatePicsartSocialCache,
			parseHermesSocialBridgeResponse,
		} = await import(
			"../../estudio/apps/web/src/operations/picsart-social.mjs"
		);

		invalidatePicsartSocialCache(ORG_A);
		invalidatePicsartSocialCache(ORG_B);

		// Impede sobrescrita de organizationId no stdin e exige binding bound
		const invocation = buildHermesSocialInvocation(
			binding,
			"--estudio-social-connect-link",
			{ platform: "tiktok", organizationId: ORG_B, schemaVersion: 99 },
		);
		expect(invocation.args).toEqual([
			...binding.args,
			"--estudio-social-connect-link",
			"--organization-id",
			ORG_A,
		]);
		expect(JSON.parse(invocation.stdin)).toEqual({
			platform: "tiktok",
			schemaVersion: 1,
			organizationId: ORG_A,
		});
		expect(() =>
			buildHermesSocialInvocation(
				{ ...binding, status: "unconfigured" },
				"--estudio-social-accounts",
			),
		).toThrow();
		expect(() =>
			parseHermesSocialBridgeResponse(
				JSON.stringify({
					schemaVersion: 1,
					organizationId: ORG_B,
					ok: true,
				}),
				ORG_A,
			),
		).toThrow();

		// Org sem vínculo retorna snapshot desconectado sem lançar erro nem chamar SSH
		const unconfiguredSpawn = vi.fn();
		const statusUnbound = await getPicsartSocialStatus({
			force: true,
			orgId: ORG_B,
			binding: { status: "unconfigured", orgId: ORG_B, transport: "unconfigured" },
			spawnImpl: unconfiguredSpawn,
			findExecutableImpl: () => "ssh",
		});
		expect(statusUnbound.picsartConnected).toBe(false);
		expect(statusUnbound.accounts).toEqual([]);
		expect(unconfiguredSpawn).not.toHaveBeenCalled();

		// Org vinculada deduplica chamadas concorrentes e separa cache de ORG_B
		const socialPayloadA = {
			schemaVersion: 1,
			organizationId: ORG_A,
			checkedAt: new Date(NOW).toISOString(),
			picsartConnected: true,
			supportedPlatforms: [
				"instagram",
				"tiktok",
				"youtube",
				"twitter",
				"threads",
				"bluesky",
			],
			accounts: [
				{
					accountId: "acc_ig_1",
					platform: "instagram",
					username: "clinica.exemplo",
					canPost: true,
					secretToken: "must-strip",
				},
			],
			matonConnections: [{ app: "elevenlabs", status: "ACTIVE", method: "API_KEY" }],
		};
		const spawnA = vi.fn(() => childWithOutput(JSON.stringify(socialPayloadA)));
		const [res1, res2] = await Promise.all([
			getPicsartSocialStatus({
				orgId: ORG_A,
				binding,
				spawnImpl: spawnA,
				findExecutableImpl: () => "/usr/bin/ssh",
				now: () => NOW,
			}),
			getPicsartSocialStatus({
				orgId: ORG_A,
				binding,
				spawnImpl: spawnA,
				findExecutableImpl: () => "/usr/bin/ssh",
				now: () => NOW,
			}),
		]);
		expect(spawnA).toHaveBeenCalledOnce();
		expect(res1.picsartConnected).toBe(true);
		expect(res1.accounts).toEqual([
			{
				accountId: "acc_ig_1",
				platform: "instagram",
				username: "clinica.exemplo",
				canPost: true,
			},
		]);
		expect(JSON.stringify(res2)).not.toContain("must-strip");

		const outcome = extractSocialPublishOutcome({
			rawResult: {
				submittedAt: "2026-11-06T20:05:00.000Z",
				contentHash: "sha256-abc",
				posts: [
					{
						accountId: "acc_ig_1",
						postId: "post_99",
						status: "published",
						permalink: "https://www.instagram.com/reel/xyz/",
					},
				],
			},
			ok: true,
			scheduledFor: null,
			inputTargets: [{ platform: "instagram", accountId: "acc_ig_1" }],
			knownAccounts: res1.accounts,
		});
		expect(outcome.submittedAt).toBe("2026-11-06T20:05:00.000Z");
		expect(outcome.contentHash).toBe("sha256-abc");
		expect(outcome.targets).toEqual([
			{
				platform: "instagram",
				accountId: "acc_ig_1",
				username: "clinica.exemplo",
				postId: "post_99",
				status: "published",
				permalink: "https://www.instagram.com/reel/xyz/",
				error: null,
			},
		]);
	});

	it("publica, registra falhas no histórico da organização e atualiza status dos posts via bridge", async () => {
		const {
			createPicsartSocialConnectLink,
			disconnectPicsartSocialAccount,
			getPicsartTikTokOptions,
			invalidatePicsartSocialCache,
			publishPicsartSocial,
			refreshPicsartSocialPostStatus,
		} = await import(
			"../../estudio/apps/web/src/operations/picsart-social.mjs"
		);

		invalidatePicsartSocialCache(ORG_A);

		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-social-pub-"));
		temporary.push(dir);
		const sampleVideo = path.join(dir, "reel-final.mp4");
		fs.writeFileSync(sampleVideo, Buffer.alloc(1024, 3));

		const stateA = {
			assets: [
				{
					id: "asset_1",
					name: "reel-final.mp4",
					mimeType: "video/mp4",
					file: sampleVideo,
				},
			],
			socialPublications: [],
		};
		const readWorkspaceImpl = () => stateA;
		const changeWorkspaceImpl = (mutator) => {
			mutator(stateA);
			return stateA;
		};
		const readSettingsImpl = () => ({ timeZone: "America/Sao_Paulo" });
		const uploadImpl = vi.fn(async () => ({
			url: "https://gcdn.picsart.com/picsart-mcp/reel-final.mp4",
			cleanup: vi.fn(async () => {}),
		}));

		// 1) Link de conexão OAuth
		const connectRes = await createPicsartSocialConnectLink(
			{ platform: "youtube" },
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: () =>
					childWithOutput(
						JSON.stringify({
							schemaVersion: 1,
							organizationId: ORG_A,
							ok: true,
							platform: "youtube",
							authUrl: "https://auth.picsart.com/social/youtube",
							alreadyConnected: false,
						}),
					),
			},
		);
		expect(connectRes).toEqual({
			ok: true,
			platform: "youtube",
			authUrl: "https://auth.picsart.com/social/youtube",
			alreadyConnected: false,
		});

		// 2) Opções TikTok
		const ttOpts = await getPicsartTikTokOptions(
			{ accountId: "acc_tt_1", mediaType: "video" },
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: () =>
					childWithOutput(
						JSON.stringify({
							schemaVersion: 1,
							organizationId: ORG_A,
							ok: true,
							accountId: "acc_tt_1",
							options: { privacyLevels: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"] },
						}),
					),
			},
		);
		expect(ttOpts.options.privacyLevels).toContain("PUBLIC_TO_EVERYONE");

		// 3) Publicação multi-rede com agendamento
		const pubSpawn = vi.fn((_bin, args) => {
			if (args.includes("--estudio-social-publish")) {
				return childWithOutput(
					JSON.stringify({
						schemaVersion: 1,
						organizationId: ORG_A,
						ok: true,
						result: {
							submittedAt: "2026-11-06T20:10:00.000Z",
							contentHash: "hash-multi-1",
							results: [
								{
									accountId: "acc_tt_1",
									postId: "tt_post_1",
									status: "scheduled",
								},
							],
						},
					}),
				);
			}
			return childWithOutput(
				JSON.stringify({
					schemaVersion: 1,
					organizationId: ORG_A,
					checkedAt: new Date(NOW).toISOString(),
					picsartConnected: true,
					supportedPlatforms: ["tiktok"],
					accounts: [
						{
							accountId: "acc_tt_1",
							platform: "tiktok",
							username: "marca.oficial",
							canPost: true,
						},
					],
				}),
			);
		});

		const published = await publishPicsartSocial(
			{
				assetId: "asset_1",
				caption: "Novo vídeo no ar!",
				scheduledFor: "2026-11-07T12:00:00-03:00",
				targets: [{ platform: "tiktok", accountId: "acc_tt_1" }],
			},
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: pubSpawn,
				readWorkspaceImpl,
				changeWorkspaceImpl,
				readSettingsImpl,
				uploadImpl,
				now: () => NOW,
			},
		);
		expect(published.ok).toBe(true);
		expect(published.publication.status).toBe("scheduled");
		expect(published.publication.targets[0].username).toBe("marca.oficial");
		expect(stateA.socialPublications).toHaveLength(1);

		// 4) Refresh de status da publicação
		const refreshed = await refreshPicsartSocialPostStatus(
			{ publicationId: published.publication.id },
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: () =>
					childWithOutput(
						JSON.stringify({
							schemaVersion: 1,
							organizationId: ORG_A,
							ok: true,
							result: {
								postId: "tt_post_1",
								status: "published",
								permalink: "https://www.tiktok.com/@marca.oficial/video/123",
							},
						}),
					),
				readWorkspaceImpl,
				changeWorkspaceImpl,
			},
		);
		expect(refreshed.publication.status).toBe("published");
		expect(refreshed.publication.targets[0].permalink).toBe(
			"https://www.tiktok.com/@marca.oficial/video/123",
		);

		// 5) Desconexão invalida cache e recarrega contas
		const disconnected = await disconnectPicsartSocialAccount(
			{ accountId: "acc_tt_1" },
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: (_bin, args) => {
					if (args.includes("--estudio-social-disconnect")) {
						return childWithOutput(
							JSON.stringify({
								schemaVersion: 1,
								organizationId: ORG_A,
								ok: true,
								accountId: "acc_tt_1",
								result: { disconnected: true },
							}),
						);
					}
					return childWithOutput(
						JSON.stringify({
							schemaVersion: 1,
							organizationId: ORG_A,
							checkedAt: new Date(NOW).toISOString(),
							picsartConnected: true,
							supportedPlatforms: ["tiktok"],
							accounts: [],
						}),
					);
				},
				now: () => NOW,
			},
		);
		expect(disconnected.ok).toBe(true);
		expect(disconnected.social.accounts).toEqual([]);
	});

	it("preserva extensão e MIME reais de imagens (.png, .jpg, .jpeg, .webp) no host e no upload para nuvem", async () => {
		const { inferMediaTypeAndExt, uploadLocalFileToPicsart } = await import(
			"../../estudio/apps/web/src/operations/media-host.mjs"
		);

		expect(inferMediaTypeAndExt("/tmp/arte.png")).toEqual({
			mimeType: "image/png",
			ext: ".png",
		});
		expect(inferMediaTypeAndExt("/tmp/foto.jpg")).toEqual({
			mimeType: "image/jpeg",
			ext: ".jpg",
		});
		expect(inferMediaTypeAndExt("/tmp/banner.jpeg", "image/jpeg")).toEqual({
			mimeType: "image/jpeg",
			ext: ".jpeg",
		});
		expect(inferMediaTypeAndExt("/tmp/card.webp")).toEqual({
			mimeType: "image/webp",
			ext: ".webp",
		});

		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-img-upload-"));
		temporary.push(dir);
		const pngFile = path.join(dir, "criativo-feed.png");
		fs.writeFileSync(pngFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));

		let capturedFile = null;
		const fetchMock = vi.fn(async (_url, init) => {
			capturedFile = init.body.get("file");
			return new Response(
				JSON.stringify({
					data: { url: "https://gcdn.picsart.com/picsart-mcp/criativo-feed.png" },
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});

		const uploaded = await uploadLocalFileToPicsart(pngFile, {
			fetchImpl: fetchMock,
		});
		expect(uploaded.url).toBe(
			"https://gcdn.picsart.com/picsart-mcp/criativo-feed.png",
		);
		expect(capturedFile).toBeTruthy();
		expect(capturedFile.name).toBe("criativo-feed.png");
		expect(capturedFile.type).toBe("image/png");
		await uploaded.cleanup();
	});

	it("serve imagens (.png/.webp) com Content-Type real na rota pública de mídia temporária", async () => {
		const { GET, HEAD } = await import(
			"../../estudio/apps/web/src/app/api/public-media/[token]/route.ts"
		);

		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-pub-media-"));
		temporary.push(dir);
		const webpFile = path.join(dir, "capa.webp");
		const payloadBytes = Buffer.from("RIFFxxxxWEBPVP8 ", "utf8");
		fs.writeFileSync(webpFile, payloadBytes);

		const token = "a".repeat(64);
		const registry = (globalThis.__estudioPublicMediaRegistry ??= new Map());
		registry.set(token, {
			file: webpFile,
			size: payloadBytes.length,
			mimeType: "image/webp",
			ext: ".webp",
			expiresAt: Date.now() + 60_000,
		});

		try {
			const headRes = await HEAD(
				new Request(`https://midia.exemplo.com/api/public-media/${token}.webp`, {
					method: "HEAD",
				}),
				{ params: Promise.resolve({ token: `${token}.webp` }) },
			);
			expect(headRes.status).toBe(200);
			expect(headRes.headers.get("content-type")).toBe("image/webp");
			expect(headRes.headers.get("content-length")).toBe(
				String(payloadBytes.length),
			);

			const getRes = await GET(
				new Request(`https://midia.exemplo.com/api/public-media/${token}.webp`),
				{ params: Promise.resolve({ token: `${token}.webp` }) },
			);
			expect(getRes.status).toBe(200);
			expect(getRes.headers.get("content-type")).toBe("image/webp");
			const bodyBuf = Buffer.from(await getRes.arrayBuffer());
			expect(bodyBuf.equals(payloadBytes)).toBe(true);
		} finally {
			registry.delete(token);
		}
	});

	it("interpreta root.platforms, status submitting/reconnect e atualiza alvos via root.platforms na Picsart", async () => {
		const {
			extractSocialPublishOutcome,
			refreshPicsartSocialPostStatus,
		} = await import(
			"../../estudio/apps/web/src/operations/picsart-social.mjs"
		);

		// 1) root.status === "submitting" nasce como "publishing" e preserva root.postId
		const submittingOutcome = extractSocialPublishOutcome({
			rawResult: {
				postId: "picsart_post_777",
				status: "submitting",
				submittedAt: "2026-11-06T20:15:00.000Z",
				contentHash: "hash-submitting-777",
				platforms: [
					{
						platform: "instagram",
						accountId: "acc_ig_1",
						status: "submitting",
					},
					{
						platform: "youtube",
						accountId: "acc_yt_1",
						status: "pending",
					},
				],
			},
			ok: true,
			scheduledFor: null,
			inputTargets: [
				{
					platform: "instagram",
					accountId: "acc_ig_1",
					provider: "picsart",
					captionUsed: "Legenda IG",
				},
				{
					platform: "youtube",
					accountId: "acc_yt_1",
					provider: "picsart",
					captionUsed: "Legenda YT",
				},
			],
			knownAccounts: [],
		});
		expect(submittingOutcome.postId).toBe("picsart_post_777");
		expect(submittingOutcome.status).toBe("publishing");
		expect(submittingOutcome.targets[0]).toMatchObject({
			platform: "instagram",
			postId: "picsart_post_777",
			status: "publishing",
			provider: "picsart",
			captionUsed: "Legenda IG",
		});
		expect(submittingOutcome.targets[1].status).toBe("publishing");

		// 2) root.status === "reconnect" gera falha clara com contas que pediram reconexão
		const reconnectOutcome = extractSocialPublishOutcome({
			rawResult: {
				postId: "picsart_post_888",
				status: "reconnect",
				reconnect: ["instagram (@clinica.exemplo)"],
				platforms: [
					{
						platform: "instagram",
						accountId: "acc_ig_1",
						status: "reconnect",
						errorMessage: "Token expirado no provedor.",
					},
				],
			},
			ok: false,
			scheduledFor: null,
			inputTargets: [{ platform: "instagram", accountId: "acc_ig_1" }],
			knownAccounts: [],
		});
		expect(reconnectOutcome.status).toBe("failed");
		expect(reconnectOutcome.targets[0].status).toBe("failed");
		expect(reconnectOutcome.targets[0].error).toContain("Token expirado");
		expect(reconnectOutcome.errorMessage).toContain("Reconecte as seguintes contas");

		// 3) refreshPicsartSocialPostStatus lê root.platforms (p.url -> permalink, p.errorMessage -> error)
		const state = {
			socialPublications: [
				{
					id: "pub_platforms_1",
					assetId: "asset_1",
					caption: "Vídeo multi-rede",
					postId: "picsart_post_777",
					submittedAt: "2026-11-06T20:15:00.000Z",
					contentHash: "hash-submitting-777",
					status: "publishing",
					createdAt: "2026-11-06T20:15:00.000Z",
					targets: submittingOutcome.targets,
				},
			],
		};

		const refreshed = await refreshPicsartSocialPostStatus(
			{ publicationId: "pub_platforms_1" },
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: () =>
					childWithOutput(
						JSON.stringify({
							schemaVersion: 1,
							organizationId: ORG_A,
							ok: true,
							result: {
								postId: "picsart_post_777",
								status: "published",
								platforms: [
									{
										platform: "instagram",
										status: "published",
										url: "https://www.instagram.com/reel/C999/",
									},
									{
										platform: "youtube",
										status: "published",
										url: "https://www.youtube.com/shorts/Y888",
									},
								],
							},
						}),
					),
				readWorkspaceImpl: () => state,
				changeWorkspaceImpl: (fn) => {
					fn(state);
					return state;
				},
			},
		);

		expect(refreshed.publication.status).toBe("published");
		expect(refreshed.publication.targets[0].permalink).toBe(
			"https://www.instagram.com/reel/C999/",
		);
		expect(refreshed.publication.targets[1].permalink).toBe(
			"https://www.youtube.com/shorts/Y888",
		);
	});

	it("agrupa chamadas Picsart por captionsByPlatform e valida horário futuro e limites por rede", async () => {
		const { invalidatePicsartSocialCache, publishPicsartSocial } = await import(
			"../../estudio/apps/web/src/operations/picsart-social.mjs"
		);
		invalidatePicsartSocialCache(ORG_A);

		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-multi-cap-"));
		temporary.push(dir);
		const mediaFile = path.join(dir, "corte.mp4");
		fs.writeFileSync(mediaFile, Buffer.alloc(512, 7));

		const state = {
			assets: [
				{
					id: "asset_cap_1",
					name: "corte.mp4",
					mimeType: "video/mp4",
					file: mediaFile,
				},
			],
			socialPublications: [],
		};
		const baseDeps = {
			orgId: ORG_A,
			binding,
			findExecutableImpl: () => "/usr/bin/ssh",
			readWorkspaceImpl: () => state,
			changeWorkspaceImpl: (fn) => {
				fn(state);
				return state;
			},
			readSettingsImpl: () => ({ timeZone: "America/Sao_Paulo" }),
			now: () => NOW,
		};

		// Horário < 90s no futuro deve falhar com mensagem clara em português
		await expect(
			publishPicsartSocial(
				{
					assetId: "asset_cap_1",
					caption: "Teste",
					scheduledFor: new Date(NOW + 30_000).toISOString(),
					targets: [{ platform: "instagram", accountId: "acc_ig_1" }],
				},
				baseDeps,
			),
		).rejects.toThrow(/pelo menos 2 minutos à frente/);

		// Limite de caracteres do X (Twitter <= 280) sem captionsByPlatform específico deve falhar
		await expect(
			publishPicsartSocial(
				{
					assetId: "asset_cap_1",
					caption: "x".repeat(310),
					targets: [{ platform: "twitter", accountId: "acc_tw_1" }],
				},
				baseDeps,
			),
		).rejects.toThrow(/280 caracteres/);

		// Com captionsByPlatform customizado, faz 1 único upload e 2 chamadas agrupadas por legenda
		const uploadMock = vi.fn(async () => ({
			url: "https://gcdn.picsart.com/picsart-mcp/corte.mp4",
			cleanup: vi.fn(async () => {}),
		}));
		const publishPayloads = [];
		const spawnGrouped = vi.fn((_bin, args) => {
			if (args.includes("--estudio-social-publish")) {
				return childWithStdinCapture((parsed) => {
					publishPayloads.push(parsed);
					return {
						schemaVersion: 1,
						organizationId: ORG_A,
						ok: true,
						result: {
							postId: `post_grp_${publishPayloads.length}`,
							status: "submitting",
							submittedAt: new Date(NOW).toISOString(),
							contentHash: `hash_${publishPayloads.length}`,
							platforms: parsed.targets.map((t) => ({
								platform: t.platform,
								accountId: t.accountId,
								status: "submitting",
							})),
						},
					};
				});
			}
			return childWithOutput(
				JSON.stringify({
					schemaVersion: 1,
					organizationId: ORG_A,
					checkedAt: new Date(NOW).toISOString(),
					picsartConnected: true,
					supportedPlatforms: ["instagram", "tiktok", "twitter"],
					accounts: [],
				}),
			);
		});

		const longCaption = "Legenda completa para Reels e TikTok ".repeat(10).trim();
		const shortTwitterCaption = "Resumo direto para o X com link oficial!";

		const res = await publishPicsartSocial(
			{
				assetId: "asset_cap_1",
				caption: longCaption,
				captionsByPlatform: {
					twitter: shortTwitterCaption,
				},
				targets: [
					{ platform: "instagram", accountId: "acc_ig_1" },
					{ platform: "tiktok", accountId: "acc_tt_1" },
					{ platform: "twitter", accountId: "acc_tw_1" },
				],
			},
			{
				...baseDeps,
				uploadImpl: uploadMock,
				spawnImpl: spawnGrouped,
			},
		);

		expect(uploadMock).toHaveBeenCalledOnce();
		expect(publishPayloads).toHaveLength(2);
		expect(publishPayloads[0].caption).toBe(longCaption);
		expect(publishPayloads[0].targets).toHaveLength(2);
		expect(publishPayloads[1].caption).toBe(shortTwitterCaption);
		expect(publishPayloads[1].targets).toHaveLength(1);
		expect(res.publication.status).toBe("publishing");
		expect(res.publication.captionsByPlatform).toEqual({
			twitter: shortTwitterCaption,
		});
	});

	it("orquestra Maton, CRM Social (HMAC) e WhatsApp com agendamento disparado por pollPendingSocialPublications e exclusão de histórico", async () => {
		const {
			createPicsartSocialConnectLink,
			deletePicsartSocialRecord,
			disconnectPicsartSocialAccount,
			extractMatonConnectionId,
			getPicsartSocialStatus,
			invalidatePicsartSocialCache,
			listPicsartSocialPublications,
			listWhatsappDestinations,
			pollPendingSocialPublications,
			publishPicsartSocial,
		} = await import(
			"../../estudio/apps/web/src/operations/picsart-social.mjs"
		);
		const { verificarCabecalhosProxyEstudio } = await import(
			"../../lib/estudio/assinatura-proxy.ts"
		);

		invalidatePicsartSocialCache(ORG_A);

		const matonUuid = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
		expect(extractMatonConnectionId(`maton:linkedin:${matonUuid}`)).toBe(
			matonUuid,
		);
		expect(
			extractMatonConnectionId(`maton:facebook-page:${matonUuid}:page_42`),
		).toBe(matonUuid);

		const proxySecret = "segredo-interno-proxy-estudio-hmac-32chars";
		const testEnv = {
			CRM_INTERNAL_URL: "http://127.0.0.1:3999",
			ESTUDIO_PROXY_SECRET: proxySecret,
		};

		// 1) Status mescla Picsart + Maton + CRM Social assinado via HMAC sem duplicar (platform, username)
		const crmCalls = [];
		const fetchCrmMock = vi.fn(async (url, init) => {
			crmCalls.push({ url, init });
			const verified = verificarCabecalhosProxyEstudio(
				new Headers(init.headers),
				proxySecret,
			);
			expect(verified.ok).toBe(true);
			expect(verified.context.orgId).toBe(ORG_A);

			if (url.includes("/api/v1/estudio/social") && init.method === "GET") {
				return new Response(
					JSON.stringify({
						data: {
							configured: true,
							accounts: [
								// Duplicata de instagram/clinica.exemplo -> deve ser ignorada!
								{
									accountId: "crm_ig_dup",
									platform: "instagram",
									username: "@clinica.exemplo",
									canPost: true,
								},
								// Conta exclusiva via CRM Social (ex.: Pinterest)
								{
									accountId: "crm_pin_1",
									platform: "pinterest",
									username: "clinica.inspiracoes",
									displayName: "Clínica Inspirações",
									canPost: true,
								},
							],
						},
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			if (url.includes("/api/v1/estudio/whatsapp-destinos") && init.method === "GET") {
				return new Response(
					JSON.stringify({
						data: {
							destinations: [
								{
									id: "conv_wa_1",
									title: "Grupo VIP Lançamento",
									phone: "5511999990000",
									status: "open",
								},
							],
						},
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			if (url.includes("/api/v1/estudio/whatsapp-destinos") && init.method === "POST") {
				const body = JSON.parse(init.body);
				return new Response(
					JSON.stringify({
						data: {
							results: body.conversation_ids.map((id) => ({
								conversation_id: id,
								ok: true,
								message_id: `wamid_${id}`,
							})),
						},
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ data: { ok: true } }), {
				status: 200,
			});
		});

		const statusSnap = await getPicsartSocialStatus({
			force: true,
			orgId: ORG_A,
			binding,
			findExecutableImpl: () => "/usr/bin/ssh",
			fetchImpl: fetchCrmMock,
			env: testEnv,
			now: () => NOW,
			spawnImpl: () =>
				childWithOutput(
					JSON.stringify({
						schemaVersion: 1,
						organizationId: ORG_A,
						checkedAt: new Date(NOW).toISOString(),
						picsartConnected: true,
						supportedPlatforms: ["instagram", "linkedin"],
						accounts: [
							{
								accountId: "acc_ig_1",
								platform: "instagram",
								username: "clinica.exemplo",
								canPost: true,
							},
							{
								accountId: `maton:linkedin:${matonUuid}`,
								platform: "linkedin",
								username: "empresa-oficial",
								displayName: "Empresa Oficial",
								provider: "maton",
								canPost: true,
							},
						],
						matonConnections: [
							{
								app: "linkedin",
								status: "ACTIVE",
								method: "OAUTH2",
								connectionId: matonUuid,
								accountLabel: "Empresa Oficial",
							},
						],
					}),
				),
		});

		expect(statusSnap.crmSocialConfigured).toBe(true);
		expect(statusSnap.accounts.map((a) => a.accountId)).toEqual([
			"acc_ig_1",
			`maton:linkedin:${matonUuid}`,
			"crm_pin_1",
		]);
		expect(statusSnap.matonConnections[0].connectionId).toBe(matonUuid);

		// 2) Conexão e desconexão Maton
		const matonConnect = await createPicsartSocialConnectLink(
			{ platform: "linkedin" },
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: (_bin, args) => {
					expect(args).toContain("--estudio-maton-social-connect");
					return childWithOutput(
						JSON.stringify({
							schemaVersion: 1,
							organizationId: ORG_A,
							ok: true,
							authUrl: "https://connect.maton.ai/oauth/linkedin/123",
							connectionId: matonUuid,
						}),
					);
				},
			},
		);
		expect(matonConnect).toMatchObject({
			ok: true,
			platform: "linkedin",
			provider: "maton",
			authUrl: "https://connect.maton.ai/oauth/linkedin/123",
			connectionId: matonUuid,
		});

		let disconnectedConnId = null;
		await disconnectPicsartSocialAccount(
			{ accountId: `maton:facebook-page:${matonUuid}:page_42` },
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				fetchImpl: fetchCrmMock,
				env: testEnv,
				spawnImpl: (_bin, args) => {
					if (args.includes("--estudio-maton-social-disconnect")) {
						return childWithStdinCapture((parsed) => {
							disconnectedConnId = parsed.connectionId;
							return {
								schemaVersion: 1,
								organizationId: ORG_A,
								ok: true,
							};
						});
					}
					return childWithOutput(
						JSON.stringify({
							schemaVersion: 1,
							organizationId: ORG_A,
							checkedAt: new Date(NOW).toISOString(),
							picsartConnected: false,
							supportedPlatforms: [],
							accounts: [],
						}),
					);
				},
			},
		);
		expect(disconnectedConnId).toBe(matonUuid);

		// 3) Destinos de WhatsApp
		const waDest = await listWhatsappDestinations(
			{ query: "VIP" },
			{ orgId: ORG_A, fetchImpl: fetchCrmMock, env: testEnv },
		);
		expect(waDest.destinations).toEqual([
			{
				id: "conv_wa_1",
				title: "Grupo VIP Lançamento",
				phone: "5511999990000",
				status: "open",
			},
		]);

		// 4) Agendamento futuro para Maton + WhatsApp e disparo via pollPendingSocialPublications
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-sched-multi-"));
		temporary.push(dir);
		const imgPath = path.join(dir, "post-linkedin.png");
		fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]));

		const state = {
			assets: [
				{
					id: "asset_img_1",
					name: "post-linkedin.png",
					mimeType: "image/png",
					file: imgPath,
				},
			],
			socialPublications: [],
		};
		const scheduledIso = new Date(NOW + 10 * 60_000).toISOString();
		const uploadMock = vi.fn(async () => ({
			url: "https://gcdn.picsart.com/picsart-mcp/post-linkedin.png",
			cleanup: vi.fn(async () => {}),
		}));

		const scheduledRes = await publishPicsartSocial(
			{
				assetId: "asset_img_1",
				caption: "Comunicado oficial da semana",
				captionsByPlatform: {
					whatsapp: "Confira o comunicado oficial no grupo!",
				},
				scheduledFor: scheduledIso,
				targets: [
					{
						platform: "linkedin",
						accountId: `maton:linkedin:${matonUuid}`,
						provider: "maton",
					},
					{
						platform: "whatsapp",
						accountId: "conv_wa_1",
						provider: "whatsapp",
					},
				],
			},
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: vi.fn(),
				fetchImpl: fetchCrmMock,
				env: testEnv,
				readWorkspaceImpl: () => state,
				changeWorkspaceImpl: (fn) => {
					fn(state);
					return state;
				},
				readSettingsImpl: () => ({ timeZone: "America/Sao_Paulo" }),
				uploadImpl: uploadMock,
				now: () => NOW,
			},
		);

		expect(scheduledRes.publication.status).toBe("scheduled");
		expect(uploadMock).not.toHaveBeenCalled();

		// Antes do horário agendado: nada dispara
		const earlyPoll = await pollPendingSocialPublications({
			orgId: ORG_A,
			binding,
			findExecutableImpl: () => "/usr/bin/ssh",
			spawnImpl: vi.fn(),
			fetchImpl: fetchCrmMock,
			env: testEnv,
			readWorkspaceImpl: () => state,
			changeWorkspaceImpl: (fn) => {
				fn(state);
				return state;
			},
			readSettingsImpl: () => ({ timeZone: "America/Sao_Paulo" }),
			uploadImpl: uploadMock,
			now: () => NOW + 60_000,
		});
		expect(earlyPoll.dispatchedCount).toBe(0);

		// Após chegar o horário agendado: dispara Maton (mediaType: "image") e WhatsApp!
		let matonPublishedPayload = null;
		const duePoll = await pollPendingSocialPublications({
			orgId: ORG_A,
			binding,
			findExecutableImpl: () => "/usr/bin/ssh",
			spawnImpl: (_bin, args) => {
				expect(args).toContain("--estudio-maton-social-publish");
				return childWithStdinCapture((parsed) => {
					matonPublishedPayload = parsed;
					return {
						schemaVersion: 1,
						organizationId: ORG_A,
						ok: true,
						result: {
							postId: "urn:li:share:555",
							status: "published",
							permalink: "https://www.linkedin.com/feed/update/urn:li:share:555/",
						},
					};
				});
			},
			fetchImpl: fetchCrmMock,
			env: testEnv,
			readWorkspaceImpl: () => state,
			changeWorkspaceImpl: (fn) => {
				fn(state);
				return state;
			},
			readSettingsImpl: () => ({ timeZone: "America/Sao_Paulo" }),
			uploadImpl: uploadMock,
			now: () => NOW + 11 * 60_000,
		});

		expect(duePoll.dispatchedCount).toBe(2);
		expect(matonPublishedPayload.mediaType).toBe("image");
		expect(state.socialPublications[0].status).toBe("published");
		expect(state.socialPublications[0].targets[0].permalink).toContain(
			"linkedin.com",
		);
		expect(state.socialPublications[0].targets[1].status).toBe("published");

		// Listagem e exclusão de registro do histórico
		const listed = await listPicsartSocialPublications(
			{ limit: 10 },
			{ readWorkspaceImpl: () => state },
		);
		expect(listed.publications).toHaveLength(1);

		await deletePicsartSocialRecord(
			{ publicationId: scheduledRes.publication.id },
			{
				changeWorkspaceImpl: (fn) => {
					fn(state);
					return state;
				},
			},
		);
		expect(state.socialPublications).toHaveLength(0);
	});

	it("aceita step em updateEdit, bloqueia deleteAsset com publicação social pendente e expõe tools MCP sociais válidas", async () => {
		const { runWithEstudioContext } = await import(
			"../../estudio/apps/web/src/operations/request-context.mjs"
		);
		const { changeWorkspace, readWorkspace } = await import(
			"../../estudio/apps/web/src/operations/store.mjs"
		);
		const { deleteAsset, updateEdit } = await import(
			"../../estudio/apps/web/src/operations/service.mjs"
		);
		const { isEditingTool, isServerTool, toolDefinitions } = await import(
			"../../estudio/apps/web/src/integrations/catalog.ts"
		);

		// 1) Validação das 3 tools MCP sociais e conversão JSON Schema (Zod 4)
		const defs = toolDefinitions();
		const socialToolNames = [
			"list_social_accounts",
			"publish_social_post",
			"list_social_publications",
		];
		for (const toolName of socialToolNames) {
			const found = defs.find((d) => d.name === toolName);
			expect(found).toBeDefined();
			expect(found.inputSchema).toBeTruthy();
			expect(isServerTool(toolName)).toBe(true);
			expect(isEditingTool(toolName)).toBe(false);
		}

		// 2) Isolamento em diretório temporário para exercitar updateEdit(step) e deleteAsset
		const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-svc-test-"));
		temporary.push(dataDir);
		const dataDirKey = ["AI", "EDITA", "DATA", "DIR"].join("_");
		const previousDataDir = process.env[dataDirKey];
		process.env[dataDirKey] = dataDir;

		try {
			const lease = "b".repeat(64);
			const dummyExport = path.join(dataDir, "export-protegido.mp4");
			fs.writeFileSync(dummyExport, Buffer.alloc(64, 1));

			runWithEstudioContext({ orgId: ORG_A }, () => {
				changeWorkspace((state) => {
					state.assets.push({
						id: "asset_exp_1",
						name: "export-protegido.mp4",
						bytes: 64,
						mimeType: "video/mp4",
						kind: "export",
						file: dummyExport,
						createdAt: new Date(NOW).toISOString(),
					});
					state.tasks.push({
						id: "task_multi_1",
						title: "Compilado Multi-Vídeo",
						prompt: "Unir melhores momentos",
						status: "editing",
						stage: "importing",
						lease,
						createdAt: new Date(NOW).toISOString(),
						updatedAt: new Date(NOW).toISOString(),
					});
					state.socialPublications = [
						{
							id: "soc_sched_1",
							assetId: "asset_exp_1",
							caption: "Agendado",
							status: "scheduled",
							createdAt: new Date(NOW).toISOString(),
							targets: [
								{
									platform: "linkedin",
									accountId: "maton:linkedin:123",
									status: "scheduled",
								},
							],
						},
					];
				});

				// updateEdit aceita `step` sem estourar erro no `.strict()`
				const upd = updateEdit({
					taskId: "task_multi_1",
					lease,
					stage: "importing",
					step: "Importando clipe 2 de 4...",
					message: "Preparando compilação de múltiplos vídeos",
				});
				expect(upd).toEqual({ ok: true });
				const savedTask = readWorkspace().tasks.find(
					(t) => t.id === "task_multi_1",
				);
				expect(savedTask.step).toBe("Importando clipe 2 de 4...");

				// deleteAsset recusa remover ativo usado em socialPublications agendada
				expect(() => deleteAsset({ assetId: "asset_exp_1" })).toThrow(
					/Cancele a publicação agendada/,
				);

				// Quando a publicação social já foi concluída, deleteAsset permite remover
				changeWorkspace((state) => {
					state.socialPublications[0].status = "published";
					state.socialPublications[0].targets[0].status = "published";
				});
				expect(deleteAsset({ assetId: "asset_exp_1" })).toEqual({
					ok: true,
					assetId: "asset_exp_1",
				});
			});
		} finally {
			const dbMapKey = `__${["ai", "Edita", "Databases"].join("")}`;
			const dbMap = globalThis[dbMapKey];
			if (dbMap instanceof Map) {
				for (const [rootKey, dbConn] of dbMap.entries()) {
					if (String(rootKey).startsWith(dataDir)) {
						try {
							dbConn?.close?.();
						} catch {
							// Ignora erro ao fechar conexão temporária de teste.
						}
						dbMap.delete(rootKey);
					}
				}
			}
			if (previousDataDir === undefined) {
				delete process.env[dataDirKey];
			} else {
				process.env[dataDirKey] = previousDataDir;
			}
		}
	});

	it("preserva agendamentos pendentes acima de 100 registros concluídos e os dispara em pollPendingSocialPublications", async () => {
		const {
			invalidatePicsartSocialCache,
			isPendingSocialPublication,
			pollPendingSocialPublications,
			publishPicsartSocial,
		} = await import(
			"../../estudio/apps/web/src/operations/picsart-social.mjs"
		);

		invalidatePicsartSocialCache(ORG_A);

		expect(
			isPendingSocialPublication({ status: "scheduled", targets: [] }),
		).toBe(true);
		expect(
			isPendingSocialPublication({ status: "publishing", targets: [] }),
		).toBe(true);
		expect(
			isPendingSocialPublication({
				status: "published",
				targets: [{ status: "submitting" }],
			}),
		).toBe(true);
		expect(
			isPendingSocialPublication({
				status: "published",
				targets: [{ status: "published" }],
			}),
		).toBe(false);
		expect(
			isPendingSocialPublication({
				status: "failed",
				targets: [{ status: "failed" }],
			}),
		).toBe(false);
		expect(isPendingSocialPublication(null)).toBe(false);

		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-prune-sched-"));
		temporary.push(dir);
		const imgPath = path.join(dir, "card-agendado.png");
		fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]));

		const state = {
			assets: [
				{
					id: "asset_prune_1",
					name: "card-agendado.png",
					mimeType: "image/png",
					file: imgPath,
				},
			],
			socialPublications: [],
		};

		const matonUuid = "77777777-aaaa-4bbb-8ccc-dddddddddddd";
		const testEnv = {
			CRM_INTERNAL_URL: "http://127.0.0.1:3999",
			ESTUDIO_PROXY_SECRET: "segredo-interno-proxy-estudio-hmac-32chars",
		};

		const waDispatchedBodies = [];
		const fetchCrmMock = vi.fn(async (url, init) => {
			if (url.includes("/api/v1/estudio/social") && init.method === "GET") {
				return new Response(
					JSON.stringify({ data: { configured: false, accounts: [] } }),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			if (
				url.includes("/api/v1/estudio/whatsapp-destinos") &&
				init.method === "POST"
			) {
				const body = JSON.parse(init.body);
				waDispatchedBodies.push(body);
				return new Response(
					JSON.stringify({
						data: {
							results: body.conversation_ids.map((id) => ({
								conversation_id: id,
								ok: true,
								message_id: `wamid_${id}_${waDispatchedBodies.length}`,
							})),
						},
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response(JSON.stringify({ data: { ok: true } }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		});

		const matonDispatchedPayloads = [];
		const spawnSocialMock = vi.fn((_bin, args) => {
			if (args.includes("--estudio-maton-social-publish")) {
				return childWithStdinCapture((parsed) => {
					matonDispatchedPayloads.push(parsed);
					return {
						schemaVersion: 1,
						organizationId: ORG_A,
						ok: true,
						result: {
							postId: "urn:li:share:98765",
							status: "published",
							permalink:
								"https://www.linkedin.com/feed/update/urn:li:share:98765/",
						},
					};
				});
			}
			return childWithOutput(
				JSON.stringify({
					schemaVersion: 1,
					organizationId: ORG_A,
					checkedAt: new Date(NOW).toISOString(),
					picsartConnected: true,
					supportedPlatforms: ["linkedin"],
					accounts: [
						{
							accountId: `maton:linkedin:${matonUuid}`,
							platform: "linkedin",
							username: "empresa-oficial",
							provider: "maton",
							canPost: true,
						},
					],
				}),
			);
		});

		const uploadMock = vi.fn(async () => ({
			url: "https://gcdn.picsart.com/picsart-mcp/card-agendado.png",
			cleanup: vi.fn(async () => {}),
		}));

		const baseDeps = {
			orgId: ORG_A,
			binding,
			findExecutableImpl: () => "/usr/bin/ssh",
			spawnImpl: spawnSocialMock,
			fetchImpl: fetchCrmMock,
			env: testEnv,
			readWorkspaceImpl: () => state,
			changeWorkspaceImpl: (fn) => {
				fn(state);
				return state;
			},
			readSettingsImpl: () => ({ timeZone: "America/Sao_Paulo" }),
			uploadImpl: uploadMock,
			now: () => NOW,
		};

		// 1) Agenda um envio futuro para Maton + WhatsApp
		const scheduledIso = new Date(NOW + 15 * 60_000).toISOString();
		const scheduledRes = await publishPicsartSocial(
			{
				assetId: "asset_prune_1",
				caption: "Agendamento protegido contra poda do histórico",
				scheduledFor: scheduledIso,
				targets: [
					{
						platform: "linkedin",
						accountId: `maton:linkedin:${matonUuid}`,
						provider: "maton",
					},
					{
						platform: "whatsapp",
						accountId: "conv_wa_sched_1",
						provider: "whatsapp",
					},
				],
			},
			baseDeps,
		);

		expect(scheduledRes.publication.status).toBe("scheduled");
		expect(isPendingSocialPublication(scheduledRes.publication)).toBe(true);
		expect(matonDispatchedPayloads).toHaveLength(0);
		expect(waDispatchedBodies).toHaveLength(0);

		// 2) Adiciona 105 publicações concluídas posteriores (102 registros concluídos + 3 chamadas reais a publishPicsartSocial)
		const historicalCompleted = Array.from({ length: 102 }, (_, idx) => ({
			id: `pub_completed_hist_${idx + 1}`,
			assetId: "asset_prune_1",
			caption: `Histórico concluído ${idx + 1}`,
			status: "published",
			createdAt: new Date(NOW + (idx + 1) * 1000).toISOString(),
			targets: [
				{
					platform: "whatsapp",
					accountId: "conv_wa_hist",
					provider: "whatsapp",
					status: "published",
					postId: `wamid_hist_${idx + 1}`,
					permalink: null,
					error: null,
				},
			],
			error: null,
		}));
		state.socialPublications.unshift(...historicalCompleted);

		for (let i = 1; i <= 3; i += 1) {
			const immediateRes = await publishPicsartSocial(
				{
					assetId: "asset_prune_1",
					caption: `Envio imediato ${i}`,
					targets: [
						{
							platform: "whatsapp",
							accountId: `conv_wa_imm_${i}`,
							provider: "whatsapp",
						},
					],
				},
				{
					...baseDeps,
					now: () => NOW + (110 + i) * 1000,
				},
			);
			expect(immediateRes.publication.status).toBe("published");
		}

		// 3) Confirma que o agendamento pendente original NÃO foi descartado e que concluídos = 100
		const pendingInState = state.socialPublications.filter((rec) =>
			isPendingSocialPublication(rec),
		);
		const completedInState = state.socialPublications.filter(
			(rec) => !isPendingSocialPublication(rec),
		);
		expect(pendingInState).toHaveLength(1);
		expect(pendingInState[0].id).toBe(scheduledRes.publication.id);
		expect(completedInState).toHaveLength(100);
		expect(state.socialPublications).toHaveLength(100 + pendingInState.length);

		// Limpa contadores das chamadas imediatas para medir apenas o disparo agendado
		waDispatchedBodies.length = 0;
		matonDispatchedPayloads.length = 0;

		// 4) Avança o relógio para depois do horário agendado e confirma disparo de Maton + WhatsApp
		const duePoll = await pollPendingSocialPublications({
			...baseDeps,
			now: () => NOW + 16 * 60_000,
		});

		expect(duePoll.dispatchedCount).toBe(2);
		expect(matonDispatchedPayloads).toHaveLength(1);
		expect(matonDispatchedPayloads[0].accountId).toBe(
			`maton:linkedin:${matonUuid}`,
		);
		expect(waDispatchedBodies).toHaveLength(1);
		expect(waDispatchedBodies[0].conversation_ids).toEqual(["conv_wa_sched_1"]);
		expect(scheduledRes.publication.status).toBe("published");
		expect(scheduledRes.publication.targets[0]).toMatchObject({
			platform: "linkedin",
			status: "published",
			postId: "urn:li:share:98765",
		});
		expect(scheduledRes.publication.targets[1]).toMatchObject({
			platform: "whatsapp",
			accountId: "conv_wa_sched_1",
			status: "published",
		});
		expect(state.socialPublications).toHaveLength(100);
	});

	it("bloqueia falso publicado quando o provedor retorna erro explícito ou resposta vazia sem confirmação válida", async () => {
		const {
			extractSocialPublishOutcome,
			invalidatePicsartSocialCache,
			publishPicsartSocial,
			refreshPicsartSocialPostStatus,
		} = await import(
			"../../estudio/apps/web/src/operations/picsart-social.mjs"
		);

		invalidatePicsartSocialCache(ORG_A);

		// 1) Caso exato reportado: transporte ok: true, mas rawResult { success: false, error: "Provider rejected request" }
		const rejectedOutcome = extractSocialPublishOutcome({
			rawResult: { success: false, error: "Provider rejected request" },
			ok: true,
			inputTargets: [{ platform: "instagram", accountId: "acc_ig_1" }],
		});
		expect(rejectedOutcome.ok).toBe(false);
		expect(rejectedOutcome.status).toBe("failed");
		expect(rejectedOutcome.postId).toBeNull();
		expect(rejectedOutcome.errorMessage).toBe("Provider rejected request");
		expect(rejectedOutcome.targets[0]).toMatchObject({
			platform: "instagram",
			accountId: "acc_ig_1",
			status: "failed",
			postId: null,
			error: "Provider rejected request",
		});

		// 2) publishPicsartSocial com bridge retornando ok: true e result: { success: false, error: "Provider rejected request" }
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-false-pub-"));
		temporary.push(dir);
		const mediaPath = path.join(dir, "video-rejeitado.mp4");
		fs.writeFileSync(mediaPath, Buffer.alloc(32, 7));

		const state = {
			assets: [
				{
					id: "asset_reject_1",
					name: "video-rejeitado.mp4",
					mimeType: "video/mp4",
					file: mediaPath,
				},
			],
			socialPublications: [],
		};

		const spawnRejectedPublish = vi.fn((_bin, args) => {
			if (args.includes("--estudio-social-publish")) {
				return childWithStdinCapture(() => ({
					schemaVersion: 1,
					organizationId: ORG_A,
					ok: true,
					result: {
						success: false,
						error: "Provider rejected request",
					},
				}));
			}
			return childWithOutput(
				JSON.stringify({
					schemaVersion: 1,
					organizationId: ORG_A,
					checkedAt: new Date(NOW).toISOString(),
					picsartConnected: true,
					supportedPlatforms: ["instagram"],
					accounts: [
						{
							accountId: "acc_ig_1",
							platform: "instagram",
							username: "marca.oficial",
							canPost: true,
						},
					],
				}),
			);
		});

		await expect(
			publishPicsartSocial(
				{
					assetId: "asset_reject_1",
					caption: "Tentativa rejeitada pelo provedor",
					targets: [{ platform: "instagram", accountId: "acc_ig_1" }],
				},
				{
					orgId: ORG_A,
					binding,
					findExecutableImpl: () => "/usr/bin/ssh",
					spawnImpl: spawnRejectedPublish,
					uploadImpl: async () => ({
						url: "https://gcdn.picsart.com/picsart-mcp/video-rejeitado.mp4",
						cleanup: async () => {},
					}),
					readWorkspaceImpl: () => state,
					changeWorkspaceImpl: (fn) => {
						fn(state);
						return state;
					},
					readSettingsImpl: () => ({ timeZone: "America/Sao_Paulo" }),
					now: () => NOW,
				},
			),
		).rejects.toThrow("Provider rejected request");

		expect(state.socialPublications).toHaveLength(1);
		expect(state.socialPublications[0].status).toBe("failed");
		expect(state.socialPublications[0].error).toBe("Provider rejected request");
		expect(state.socialPublications[0].targets[0]).toMatchObject({
			platform: "instagram",
			accountId: "acc_ig_1",
			status: "failed",
			postId: null,
			error: "Provider rejected request",
		});

		// 3) Resposta vazia {} sem confirmação válida (mesmo com ok: true)
		const emptyOutcome = extractSocialPublishOutcome({
			rawResult: {},
			ok: true,
			inputTargets: [{ platform: "instagram", accountId: "acc_ig_1" }],
		});
		expect(emptyOutcome.ok).toBe(false);
		expect(emptyOutcome.status).toBe("failed");
		expect(emptyOutcome.postId).toBeNull();
		expect(emptyOutcome.errorMessage).toMatch(/confirmação válida/i);
		expect(emptyOutcome.targets[0]).toMatchObject({
			status: "failed",
			postId: null,
		});

		const emptyWithoutTargets = extractSocialPublishOutcome({
			rawResult: {},
			ok: true,
			inputTargets: [],
		});
		expect(emptyWithoutTargets.ok).toBe(false);
		expect(emptyWithoutTargets.status).toBe("failed");
		expect(emptyWithoutTargets.postId).toBeNull();
		expect(emptyWithoutTargets.errorMessage).toMatch(/confirmação válida/i);

		// 4) refreshPicsartSocialPostStatus recebendo { success: false, error: "Remote publish failed" } com ok: true
		state.socialPublications = [
			{
				id: "pub_remote_fail_1",
				assetId: "asset_reject_1",
				caption: "Em processamento",
				status: "publishing",
				createdAt: new Date(NOW).toISOString(),
				submittedAt: new Date(NOW).toISOString(),
				contentHash: "hash_pending_1",
				targets: [
					{
						platform: "instagram",
						accountId: "acc_ig_1",
						provider: "picsart",
						status: "publishing",
						postId: null,
						permalink: null,
						error: null,
					},
				],
				error: null,
			},
		];

		const refreshed = await refreshPicsartSocialPostStatus(
			{ publicationId: "pub_remote_fail_1" },
			{
				orgId: ORG_A,
				binding,
				findExecutableImpl: () => "/usr/bin/ssh",
				spawnImpl: (_bin, args) => {
					expect(args).toContain("--estudio-social-post-status");
					return childWithStdinCapture(() => ({
						schemaVersion: 1,
						organizationId: ORG_A,
						ok: true,
						result: {
							success: false,
							error: "Remote publish failed",
						},
					}));
				},
				readWorkspaceImpl: () => state,
				changeWorkspaceImpl: (fn) => {
					fn(state);
					return state;
				},
			},
		);

		expect(refreshed.publication.status).toBe("failed");
		expect(refreshed.publication.error).toBe("Remote publish failed");
		expect(refreshed.publication.targets[0]).toMatchObject({
			status: "failed",
			error: "Remote publish failed",
		});
		expect(state.socialPublications[0].status).toBe("failed");
		expect(state.socialPublications[0].error).toBe("Remote publish failed");
	});

	it(
		"não bloqueia nem sobrescreve a tentativa B quando o graceTimer de 1,2s da tentativa A expira",
		async () => {
			const { randomUUID } = await import("node:crypto");
			const { runWithEstudioContext } = await import(
				"../../estudio/apps/web/src/operations/request-context.mjs"
			);
			const { changeWorkspace, readWorkspace } = await import(
				"../../estudio/apps/web/src/operations/store.mjs"
			);
			const { adoptEdit, updateEdit } = await import(
				"../../estudio/apps/web/src/operations/service.mjs"
			);
			const { cancelLocalVpsAgentRun, dispatchLocalVpsAgent } = await import(
				"../../estudio/apps/web/src/operations/local-agent-runner.mjs"
			);

			const dataDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "estudio-race-ab-data-"),
			);
			const binDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "estudio-race-ab-bin-"),
			);
			temporary.push(dataDir, binDir);

			// Cria executável temporário de `claude` que encerra imediatamente com código 0 sem chamar finish_edit_request
			const fakeScriptPath = path.join(binDir, "fake-claude.mjs");
			fs.writeFileSync(fakeScriptPath, "process.exit(0);\n", "utf8");
			if (process.platform === "win32") {
				const cmdWrapperPath = path.join(binDir, "claude.cmd");
				fs.writeFileSync(
					cmdWrapperPath,
					'@echo off\r\nnode "%~dp0\\fake-claude.mjs" %*\r\n',
					"utf8",
				);
			} else {
				const shWrapperPath = path.join(binDir, "claude");
				fs.writeFileSync(shWrapperPath, "#!/bin/sh\nexit 0\n", {
					mode: 0o755,
				});
				fs.chmodSync(shWrapperPath, 0o755);
			}

			const dataDirKey = ["AI", "EDITA", "DATA", "DIR"].join("_");
			const previousDataDir = process.env[dataDirKey];
			const previousPath = process.env.PATH;
			const previousFetch = globalThis.fetch;

			process.env[dataDirKey] = dataDir;
			process.env.PATH = `${binDir}${path.delimiter}${previousPath || ""}`;

			const mcpCalls = [];
			globalThis.fetch = vi.fn(async (url, init) => {
				const urlStr = String(url);
				let parsedBody = null;
				if (typeof init?.body === "string") {
					try {
						parsedBody = JSON.parse(init.body);
					} catch {
						parsedBody = null;
					}
				}
				if (urlStr.includes("/api/integrations/mcp")) {
					mcpCalls.push({ url: urlStr, init, body: parsedBody });
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			});

			try {
				await runWithEstudioContext({ orgId: ORG_A }, async () => {
					const projectId = randomUUID();
					const initialIso = new Date().toISOString();

					changeWorkspace((state) => {
						state.tasks.push({
							id: "task_race_ab",
							title: "Corte Corrida Tentativas A/B",
							prompt: "Cortar silêncios e adicionar legendas",
							status: "editing",
							stage: "waiting",
							engine: "local_vps",
							projectId,
							lease: "a".repeat(64),
							createdAt: initialIso,
							updatedAt: initialIso,
						});
					});

					// Tentativa A dispara o agente local na VPS
					const runA = dispatchLocalVpsAgent({
						taskId: "task_race_ab",
						providerOverride: "claude",
					});
					expect(runA.dispatched).toBe(true);
					expect(runA.runId).toBeTruthy();

					// Aguarda o processo filho de A sair (~200ms, antes dos 1200ms do graceTimer)
					await new Promise((resolve) => setTimeout(resolve, 200));
					const waitExitDeadline = Date.now() + 500;
					while (
						!globalThis.__estudioLocalAgentRuns?.get(`${ORG_A}:task_race_ab`)
							?.exited &&
						Date.now() < waitExitDeadline
					) {
						await new Promise((resolve) => setTimeout(resolve, 25));
					}
					expect(
						globalThis.__estudioLocalAgentRuns?.get(`${ORG_A}:task_race_ab`)
							?.exited,
					).toBe(true);

					// Tentativa B assume a tarefa enquanto o graceTimer de A ainda está correndo
					const adopted = adoptEdit({ taskId: "task_race_ab", projectId });
					updateEdit({
						taskId: "task_race_ab",
						lease: adopted.lease,
						stage: "editing",
						message: "Tentativa B em andamento",
					});

					// Aguarda mais 1350ms (ultrapassando os 1200ms do graceTimer de A)
					await new Promise((resolve) => setTimeout(resolve, 1350));

					const savedTask = readWorkspace().tasks.find(
						(t) => t.id === "task_race_ab",
					);
					expect(savedTask.status).toBe("editing");
					expect(savedTask.lease).toBe(adopted.lease);
					expect(savedTask.message).toBe("Tentativa B em andamento");

					const blockedCalls = mcpCalls.filter(
						(call) =>
							call.body?.name === "finish_edit_request" &&
							call.body?.arguments?.result === "blocked",
					);
					expect(blockedCalls).toHaveLength(0);
				});
			} finally {
				cancelLocalVpsAgentRun(ORG_A, "task_race_ab");

				const dbMapKey = `__${["ai", "Edita", "Databases"].join("")}`;
				const dbMap = globalThis[dbMapKey];
				if (dbMap instanceof Map) {
					for (const [rootKey, dbConn] of dbMap.entries()) {
						if (String(rootKey).startsWith(dataDir)) {
							try {
								dbConn?.close?.();
							} catch {
								// Ignora erro ao fechar conexão temporária de teste.
							}
							dbMap.delete(rootKey);
						}
					}
				}

				if (previousDataDir === undefined) {
					delete process.env[dataDirKey];
				} else {
					process.env[dataDirKey] = previousDataDir;
				}
				if (previousPath === undefined) {
					delete process.env.PATH;
				} else {
					process.env.PATH = previousPath;
				}
				globalThis.fetch = previousFetch;
			}
		},
		15_000,
	);
});
