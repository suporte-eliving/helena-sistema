import { z } from "zod";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { requireLocalRequest, readBody } from "@/integrations/server";
import { workspaceError } from "@/operations/http";
import { nativeServerWorkerEnabledForOrg } from "@/operations/native-server-worker.mjs";
import {
	safeWorkspace,
	importLegacySettings,
	vault,
	saveVault,
	repoRoot,
} from "@/operations/store.mjs";
import {
	configureShared,
	saveAccount,
	removeAccount,
	createEditTasks,
	retryEdit,
	retryExport,
	startEdit,
	deleteTask,
	preparePublication,
	preflightPublications,
	preflightPublicationProposal,
	confirmPublication,
	cancelPublication,
	reschedulePublication,
	expirePublicationProposals,
	expireStaleEditsNow,
	claimEdit,
	adoptEdit,
	updateEdit,
	releaseEdit,
	failOrphanEditFromServer,
	cancelEdit,
} from "@/operations/service.mjs";
import { verifyAccount, instagramInsights } from "@/operations/instagram.mjs";
import { startScheduler, schedulerStatus } from "@/operations/scheduler.mjs";
import {
	activateLocalMcpClient,
	dispatchLocalVpsAgent,
	localAgentDiagnostics,
	preferredNodeCommand,
} from "@/operations/local-agent-runner.mjs";
import {
	currentEstudioContext,
	currentOrgId,
} from "@/operations/request-context.mjs";
import {
	completePicsartOauthFlow,
	configureHermesOpenAI,
	diagnoseHermesPicsart,
	pollPicsartDeviceLogin,
	saveEngineSecrets,
	startHermesPicsartRunner,
	startPicsartDeviceLogin,
} from "@/operations/hermes-picsart-runner.mjs";
import {
	createPicsartSocialConnectLink,
	deletePicsartSocialRecord,
	disconnectPicsartSocialAccount,
	getPicsartSocialStatus,
	getPicsartTikTokOptions,
	listWhatsappDestinations,
	publishPicsartSocial,
	refreshPicsartSocialPostStatus,
} from "@/operations/picsart-social.mjs";

const socialPlatformSchema = z.enum([
	"instagram",
	"tiktok",
	"youtube",
	"twitter",
	"threads",
	"bluesky",
	"linkedin",
	"facebook",
	"googlebusiness",
	"pinterest",
	"reddit",
	"telegram",
	"snapchat",
	"discord",
	"slack",
	"whatsapp",
]);

const socialProviderSchema = z.enum([
	"picsart",
	"maton",
	"crm_social",
	"whatsapp",
]);

const socialPublishTargetSchema = z
	.object({
		platform: socialPlatformSchema,
		accountId: z.string().min(3).max(200),
		provider: socialProviderSchema.optional(),
		instagram: z
			.object({
				contentType: z.enum(["reel", "feed", "story"]).optional(),
			})
			.optional(),
		tiktok: z
			.object({
				privacyLevel: z.string().max(80).optional(),
				allowComment: z.boolean().optional(),
				allowDuet: z.boolean().optional(),
				allowStitch: z.boolean().optional(),
				videoMadeWithAi: z.boolean().optional(),
			})
			.optional(),
		youtube: z
			.object({
				title: z.string().trim().min(1).max(100),
				privacyStatus: z.enum(["public", "unlisted", "private"]),
				madeForKids: z.boolean().optional(),
			})
			.optional(),
		telegram: z
			.object({
				chatId: z.string().max(120).optional(),
			})
			.optional(),
	})
	.superRefine((target, ctx) => {
		if (target.platform === "youtube" && !target.youtube?.title?.trim()) {
			ctx.addIssue({
				code: "custom",
				path: ["youtube", "title"],
				message: "Informe o título obrigatório para publicar no YouTube.",
			});
		}
	});

const socialPublishInputSchema = z.object({
	assetId: z.string().min(1).max(160),
	caption: z.string().max(5000).optional(),
	captionsByPlatform: z
		.record(z.string().max(40), z.string().max(5000))
		.optional(),
	scheduledFor: z.string().max(80).optional().nullable(),
	timezone: z.string().max(80).optional(),
	targets: z.array(socialPublishTargetSchema).min(1).max(20),
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
	try {
		requireLocalRequest({ request, browser: true });
		const body = z
			.object({ action: z.string() })
			.passthrough()
			.parse(await readBody(request));
		let result: unknown;
		switch (body.action) {
			case "snapshot": {
				const context = currentEstudioContext();
				if (context.role === "native-editor-worker" && context.viaProxy) {
					const workspace = safeWorkspace();
					result = {
						...workspace,
						tasks: workspace.tasks.filter((task: { id: string }) => task.id === context.userId),
					};
					break;
				}
				expireStaleEditsNow();
				expirePublicationProposals();
				startScheduler();
				startHermesPicsartRunner();
				const [hermesPicsart, picsartSocial] = await Promise.all([
					diagnoseHermesPicsart(),
					getPicsartSocialStatus(),
				]);
				result = {
					...safeWorkspace(),
					nativeServerWorker: nativeServerWorkerEnabledForOrg(currentOrgId()),
					picsartSocial,
					scheduler: schedulerStatus(),
					engines: {
						localVps: localAgentDiagnostics(),
						hermesPicsart,
					},
				};
				break;
			}
			case "social_accounts":
				result = await getPicsartSocialStatus({ force: body.force === true });
				break;
			case "social_connect_link":
				result = await createPicsartSocialConnectLink({
					platform: socialPlatformSchema.parse(body.platform),
					provider:
						body.provider !== undefined
							? socialProviderSchema.parse(body.provider)
							: undefined,
				});
				break;
			case "social_disconnect":
				result = await disconnectPicsartSocialAccount({
					accountId: z.string().min(3).max(200).parse(body.accountId),
					provider:
						body.provider !== undefined
							? socialProviderSchema.parse(body.provider)
							: undefined,
				});
				break;
			case "social_tiktok_options":
				result = await getPicsartTikTokOptions({
					accountId: z.string().min(3).max(200).parse(body.accountId),
					mediaType: body.mediaType === "photo" ? "photo" : "video",
				});
				break;
			case "social_publish": {
				const parsedSocial = socialPublishInputSchema.parse(body.input ?? body);
				result = await publishPicsartSocial({
					assetId: parsedSocial.assetId,
					caption: parsedSocial.caption ?? "",
					captionsByPlatform: parsedSocial.captionsByPlatform ?? {},
					targets: parsedSocial.targets,
					scheduledFor: parsedSocial.scheduledFor ?? "",
					timezone: parsedSocial.timezone ?? "",
				});
				break;
			}
			case "social_post_status":
				result = await refreshPicsartSocialPostStatus({
					publicationId: z.string().min(3).max(160).parse(body.publicationId),
				});
				break;
			case "social_delete_record":
				result = await deletePicsartSocialRecord({
					publicationId: z
						.string()
						.min(3)
						.max(160)
						.parse(body.publicationId ?? body.id),
				});
				break;
			case "whatsapp_destinations":
				result = await listWhatsappDestinations({
					query:
						typeof body.query === "string"
							? z.string().max(120).parse(body.query)
							: "",
				});
				break;
			case "engines_status":
				startHermesPicsartRunner();
				result = {
					localVps: localAgentDiagnostics(),
					hermesPicsart: await diagnoseHermesPicsart({ force: true }),
				};
				break;
			case "hermes_openai_configure":
                result = await configureHermesOpenAI(z.object({mode: z.enum(["api", "subscription"]), model: z.string().regex(/^[a-zA-Z0-9._-]{1,100}$/), apiKey: z.string().max(512).optional()}).strict().parse(body.input));
                break;
            case "save_engine_secrets":
				result = saveEngineSecrets(
					z
						.object({
							picsartAuthToken: z.string().max(4096).optional(),
							hermesApiKey: z.string().max(4096).optional(),
							anthropicApiKey: z.string().max(4096).optional(),
							openaiApiKey: z.string().max(4096).optional(),
						})
						.strict()
						.parse(body.secrets),
				);
				break;
			case "picsart_device_start": {
				const started = await startPicsartDeviceLogin({
					appOrigin:
						typeof body.appOrigin === "string"
							? z.string().url().max(300).parse(body.appOrigin)
							: undefined,
				});
				const { vinculoCookie, secureCookie, ...publicFlow } = started;
				const headers = new Headers({ "Cache-Control": "no-store" });
				if (vinculoCookie) {
					headers.set(
						"Set-Cookie",
						`estudio_picsart_oauth=${vinculoCookie}; Path=/api/v1/estudio/oauth/picsart/callback; Max-Age=600; HttpOnly; SameSite=Lax${secureCookie ? "; Secure" : ""}`,
					);
				}
				return Response.json(publicFlow, { headers });
			}
			case "picsart_oauth_complete":
				result = await completePicsartOauthFlow({
					flowId: z.string().uuid().parse(body.flowId),
					code: z.string().min(4).max(2048).parse(body.code),
				});
				break;
			case "picsart_device_poll":
				result = await pollPicsartDeviceLogin(
					z.string().uuid().parse(body.flowId),
				);
				break;
			case "dispatch_local_agent":
				result = dispatchLocalVpsAgent({
					taskId: z.string().uuid().parse(body.taskId),
					providerOverride: body.providerChoice
						? z.enum(["claude", "openai"]).parse(body.providerChoice)
						: undefined,
				});
				break;
			case "settings":
				result = configureShared(body.settings);
				break;
			case "import_legacy":
				if (Boolean(currentEstudioContext()?.viaProxy)) {
					throw new Error(
						"Esta ação é exclusiva do modo desktop isolado; no CRM multi-empresa use os cartões de conexão acima.",
					);
				}
				result = importLegacySettings();
				break;
			case "account":
				result = await saveAccount(body.account);
				break;
			case "remove_account":
				result = removeAccount({
					accountId: z
						.string()
						.regex(/^ig-\d+$/)
						.parse(body.accountId),
				});
				break;
			case "verify_account":
				result = await verifyAccount(
					z
						.string()
						.regex(/^ig-\d+$/)
						.parse(body.accountId),
				);
				break;
			case "insights":
				result = await instagramInsights(
					z
						.string()
						.regex(/^ig-\d+$/)
						.parse(body.accountId),
					body.force === true,
				);
				break;
			case "edit":
				result = createEditTasks(body.input);
				break;
			case "claim_edit":
				result = claimEdit(z.string().uuid().parse(body.taskId));
				break;
			case "adopt_edit":
				result = adoptEdit(body.input);
				break;
			case "update_edit": {
				result = updateEdit(body.input);
				break;
			}
			case "release_edit":
				result = releaseEdit(body.input);
				break;
			case "fail_orphan_edit":
				result = failOrphanEditFromServer(body.input);
				break;
			case "retry_edit":
				result = retryEdit(z.string().uuid().parse(body.taskId));
				break;
			case "retry_export":
				result = retryExport(z.string().uuid().parse(body.taskId));
				break;
			case "start_edit":
				result = startEdit(z.string().uuid().parse(body.taskId));
				break;
			case "cancel_edit": {
				const taskId = z.string().uuid().parse(body.taskId);
				result = cancelEdit(taskId);
				break;
			}
			case "delete_task":
				result = deleteTask({
					taskId: z.string().uuid().parse(body.taskId),
				});
				break;
			case "preflight_publication":
				result = await preflightPublications(body.items);
				break;
			case "prepare_publication": {
				const preflight = await preflightPublications(body.items);
				result = preparePublication(body.items, preflight);
				break;
			}
			case "confirm_publication": {
				if (body.confirmMediaTransfer !== true)
					throw new Error(
						"Confirme o envio do vídeo à Meta no horário programado.",
					);
				const proposalId = z.string().uuid().parse(body.proposalId);
				const preflight = await preflightPublicationProposal(proposalId);
				result = confirmPublication(proposalId, preflight);
				break;
			}
			case "cancel_publication":
				result = cancelPublication(z.string().uuid().parse(body.jobId));
				break;
			case "reschedule_publication":
				result = reschedulePublication({
					itemId: z.string().uuid().parse(body.itemId ?? body.jobId),
					publishAt: z.string().datetime({ offset: true }).parse(body.publishAt),
				});
				break;
			case "activate_mcp_client": {
				if (Boolean(currentEstudioContext()?.viaProxy)) {
					throw new Error(
						"Esta ação é exclusiva do modo desktop isolado; no CRM multi-empresa use os cartões de conexão acima.",
					);
				}
				result = activateLocalMcpClient({
					target: body.target
						? z.enum(["claude", "codex", "both"]).parse(body.target)
						: "both",
					appOrigin:
						typeof body.appOrigin === "string"
							? z.string().url().max(300).parse(body.appOrigin)
							: undefined,
				});
				break;
			}
			case "mcp_config": {
				const secrets = vault();
				secrets.mcpToken ||= randomBytes(32).toString("hex");
				saveVault(secrets);
				const orgId = currentOrgId();
				result = {
					token: secrets.mcpToken,
					nodePath: preferredNodeCommand(),
					scriptPath: path.join(repoRoot(), "scripts", "opencut-mcp.mjs"),
					...(orgId ? { orgId } : {}),
				};
				break;
			}
			default:
				throw new Error("Ação desconhecida.");
		}
		return Response.json(result, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		return workspaceError(error);
	}
}
