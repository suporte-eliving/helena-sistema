export type InstagramAccount = {
	id: string;
	username: string;
	igUserId: string;
	loginType: "instagram" | "facebook";
	status: "unverified" | "connected" | "error";
	error?: string;
	verifiedAt?: string;
	followers?: number;
	mediaCount?: number;
	hasToken: boolean;
};
export type AppearanceSettings = {
	productName: string;
	logoLight: string;
	logoDark: string;
	appIcon: string;
	primaryColor: string;
	accentColor: string;
	gradientStyle: "solid" | "soft" | "rich" | "custom";
	customGradientColors: [string, string, string];
	borderRadius: number;
	defaultTheme: "light" | "dark" | "system";
	fontFamily: string;
	customFontUrl: string;
	baseFontSize: number;
};
export type EditEngine = "local_vps" | "hermes_picsart";
export type LocalAgentProvider = "claude" | "openai";
export type NoVoiceMode = "auto" | "music_sync" | "sound_bed";
export type SoundtrackMood =
	"auto" | "energia" | "synth" | "sobria" | "lofi" | "ambient";

export interface StatusElevenLabsEstudio {
	connected: boolean;
	source?: "crm_vault" | "hermes_maton" | "none";
	credentialId: string | null;
	accountLabel: string | null;
	last4: string | null;
	validatedAt: string | null;
	voicesCount: number;
	defaultVoiceId: string | null;
	defaultVoiceName: string | null;
	defaultModelId: string;
	stability: number;
	similarityBoost: number;
	tier?: string | null;
	subscriptionStatus?: string | null;
	characterCount?: number | null;
	characterLimit?: number | null;
	billingWarning?: string | null;
	lastError: string | null;
}

export type PicsartSocialPlatform =
	| "instagram"
	| "tiktok"
	| "youtube"
	| "twitter"
	| "threads"
	| "bluesky"
	| "linkedin"
	| "facebook"
	| "googlebusiness"
	| "pinterest"
	| "reddit"
	| "telegram"
	| "snapchat"
	| "discord"
	| "slack"
	| "whatsapp";

export type SocialPlatformId = PicsartSocialPlatform;

export type SocialProviderKind =
	"picsart" | "maton" | "crm_social" | "whatsapp";

export interface PicsartSocialAccount {
	accountId: string;
	platform: PicsartSocialPlatform;
	username: string;
	canPost: boolean;
	displayName?: string;
	provider?: SocialProviderKind;
}

export interface PicsartSocialStatusSnapshot {
	checkedAt: string;
	picsartConnected: boolean;
	supportedPlatforms: PicsartSocialPlatform[];
	accounts: PicsartSocialAccount[];
	crmSocialConfigured?: boolean;
	matonConnections?: Array<{
		app: string;
		status: string;
		method: string;
		connectionId?: string;
		accountLabel?: string;
		diagnostic?: string;
	}>;
}

export interface PicsartSocialPublishTarget {
	platform: PicsartSocialPlatform;
	accountId: string;
	provider?: SocialProviderKind;
	instagram?: {
		contentType?: "reel" | "feed" | "story";
	};
	tiktok?: {
		privacyLevel?: string;
		allowComment?: boolean;
		allowDuet?: boolean;
		allowStitch?: boolean;
		videoMadeWithAi?: boolean;
	};
	youtube?: {
		title: string;
		privacyStatus: "public" | "unlisted" | "private";
		madeForKids?: boolean;
	};
	telegram?: {
		chatId?: string;
	};
}

export interface PicsartSocialPublishRecord {
	id: string;
	assetId: string;
	caption: string;
	captionsByPlatform?: Record<string, string>;
	postId?: string | null;
	marketingPostId?: string;
	mediaUrl?: string;
	scheduledFor?: string | null;
	timezone?: string | null;
	status: "scheduled" | "publishing" | "published" | "failed" | "review" | "draft" | "unconfirmed";
	createdAt: string;
	submittedAt?: string | null;
	contentHash?: string | null;
	targets: Array<{
		platform: PicsartSocialPlatform;
		accountId: string;
		provider?: SocialProviderKind;
		captionUsed?: string;
		username?: string;
		postId?: string | null;
		status?: string | null;
		permalink?: string | null;
		error?: string | null;
	}>;
	error?: string | null;
}

export interface WhatsappDestinationSummary {
	id: string;
	title: string;
	phone: string;
	status?: string;
	updatedAt?: string;
}

export interface ElevenLabsVoiceOption {
	voiceId: string;
	name: string;
	category: string | null;
	previewUrl: string | null;
	labels?: Record<string, string>;
}

export interface ElevenLabsTaskConfig {
	enabled: boolean;
	voiceId?: string;
	voiceName?: string;
	modelId?: string;
	mode?: "auto" | "script";
	scriptText?: string;
	withMusic?: boolean;
}

export type SharedSettings = {
	revision: number;
	allowEdits: boolean;
	shareFramesWithAgents: boolean;
	autoConnect: boolean;
	schedulerEnabled: boolean;
	timeZone: string;
	dailyLimit: number;
	postingSlots: string[];
	exportFolder: string;
	apiVersion: string;
	hasMediaHost: boolean;
	legacyImported: boolean;
	defaultEditEngine?: EditEngine;
	localVpsAutoDispatch?: boolean;
	localVpsProvider?: LocalAgentProvider;
	hermesEnabled?: boolean;
	hermesEndpointUrl?: string;
	hermesCommand?: string;
	hermesModel?: string;
	picsartMcpUrl?: string;
	picsartMaxCreditsPerVideo?: number;
	hasPicsartAuth?: boolean;
	hasHermesApiKey?: boolean;
	appearance: AppearanceSettings;
};
export type ExportQualityReport = {
	version: number; status: "technical_pass"; checkedAt: string; sha256: string; bytes: number;
	decodedEntireFile: boolean; visualReview: "pending"; warnings: string[];
	facts: { width?: number; height?: number; duration: number | null; fps: number | null; hasAudio: boolean };
};
export type ContentAsset = {
	qualityReport?: ExportQualityReport;
	id: string;
	name: string;
	bytes: number;
	mimeType: string;
	kind: "source" | "export" | "brand";
	projectId?: string;
	createdAt: string;
	media?: {
		duration: number;
		width: number;
		height: number;
		codec: string | null;
		hasAudio?: boolean;
		reelProfile?: {
			compatible: true;
			fps: number;
			videoBitrate: number;
			codecString: string | null;
			audioSampleRate: number | null;
			audioChannels: number | null;
			audioBitrate: number | null;
			fastStart: boolean;
			noEditLists: boolean;
		};
	};
};
export type EditTask = {
	hermesRunPhase?: "preparing" | "submitted" | "result";
	exportOnlyRequested?: boolean;
	id: string;
	assetId?: string;
	sourceAssetIds?: string[];
	multiClipMode?: "merge" | "separate";
	elevenLabs?: ElevenLabsTaskConfig;
	projectId?: string;
	title: string;
	prompt: string;
	briefReceipt?: { version: number; characters: number; bytes: number; sha256: string };
	status: "queued" | "editing" | "review" | "failed" | "cancelled";
	createdAt: string;
	updatedAt: string;
	message?: string;
	exportAssetId?: string;
	// Guided batch intake (absent on older tasks).
	mode?: "template" | "presets" | "prompt";
	templateId?: string;
	templateName?: string;
	direction?: string;
	/** Split screen: the support source and every choice made in the wizard. */
	layout?: {
		id: string;
		assetId: string;
		canvas?: "9:16" | "4:5" | "1:1";
		swapped?: boolean;
		audio?: "main" | "main-support" | "both" | "none";
		divider?: "none" | "line" | "shadow";
		repeatSupport?: boolean;
	};
	autoRender?: boolean;
	batchId?: string;
	batchTitle?: string;
	stage?:
		| "queued"
		| "importing"
		| "waiting"
		| "transcribing"
		| "editing"
		| "rendering"
		| "done";
	step?: string;
	retriedBy?: string;
	openInEditor?: boolean;
	/** Explicit approval to run this task while automatic dispatch remains paused. */
	manualStartRequested?: boolean;
	engine?: EditEngine;
	providerChoice?: LocalAgentProvider;
	maxCredits?: number;
	noVoiceMode?: NoVoiceMode;
	soundtrackMood?: SoundtrackMood;
	engineRunId?: string;
};
export type Publication = {
	id: string;
	assetId: string;
	accountId: string;
	caption: string;
	publishAt: string;
	status:
		| "scheduled"
		| "uploading"
		| "processing"
		| "publishing"
		| "published"
		| "failed"
		| "needs_review"
		| "cancelled";
	createdAt: string;
	mediaId?: string;
	permalink?: string;
	error?: string;
	containerId?: string;
	deliveryStage?:
		| "hosting_media"
		| "creating_container"
		| "uploading_media"
		| "processing"
		| "processing_wait"
		| "publishing"
		| "published"
		| "interrupted";
	providerStatus?: string;
	statusChecks?: number;
	lastCheckedAt?: string;
	lastProviderError?: string;
	deliveryAttempts?: number;
	nextDeliveryAttemptAt?: string | null;
};
export type PublicationProposal = {
	id: string;
	items: Array<{
		assetId: string;
		accountId: string;
		caption: string;
		publishAt: string;
	}>;
	status: "pending" | "confirmed" | "expired" | "superseded";
	createdAt: string;
	preflight?: {
		status: "passed";
		checkedAt: string;
		items: Array<{
			assetId: string;
			accountId: string;
			transport: "hosted_url" | "resumable";
			checks: string[];
		}>;
	};
};
export type CrmAiProviderStatus = {
	provider: LocalAgentProvider;
	connected: boolean;
	authKind: "subscription" | "api_key" | "none";
	credentialId: string | null;
	accountLabel: string | null;
	last4: string | null;
	validatedAt: string | null;
	modelsCount: number;
	preferredModel: string | null;
	lastError: string | null;
};

export type OpenAiEditorAuthKind = "subscription" | "api_key";

export type CrmOpenAiConnectionStatus = {
	authKind: OpenAiEditorAuthKind;
	connected: boolean;
	credentialId: string | null;
	accountLabel: string | null;
	last4: string | null;
	validatedAt: string | null;
	models: string[];
	preferredModel: string | null;
	lastError: string | null;
};

export type CrmOpenAiEditorSelection = {
	authKind: OpenAiEditorAuthKind;
	model: string | null;
	explicit: boolean;
	modelAvailable: boolean;
};

export type CrmOpenAiProviderStatus = CrmAiProviderStatus & {
	connections?: CrmOpenAiConnectionStatus[];
	selection?: CrmOpenAiEditorSelection;
};

export type CrmAiAccountsDiagnostics = {
	loginCodexModuleEnabled: boolean;
	canManageCredentials?: boolean;
	openai: CrmOpenAiProviderStatus;
	claude: CrmAiProviderStatus;
	elevenlabs?: StatusElevenLabsEstudio;
	activeEditorRuns: number;
	flow?: {
		status: "pending" | "authorized" | "failed" | "expired";
		email?: string;
		error?: string;
	};
};

export type EnginesDiagnostics = {
	localVps: {
		claudeInstalled: boolean;
		codexInstalled: boolean;
		claudeCliAuthenticated?: boolean;
		codexCliAuthenticated?: boolean;
		claudeMcpConfigured?: boolean;
		codexMcpConfigured?: boolean;
		connectedEditors?: number;
		autoDispatch: boolean;
		preferredProvider: LocalAgentProvider;
		activeRuns: number;
		lastCancelError?: string | null;
	};
	hermesPicsart: {
		enabled: boolean;
		checkedAt: string;
		transport: "ssh-cli" | "cli" | "http" | "unconfigured";
		bindingStatus: "bound" | "local" | "unconfigured" | "invalid";
		hermesReachable: boolean;
		hermesMode: "http" | "cli" | "unconfigured";
		hermesVersion: string | null;
		hermesDetail: string;
		openai: {
			status:
				"authenticated" | "unauthenticated" | "unverified" | "unconfigured";
			authenticated: boolean;
			catalogVerified: boolean;
			provider: string | null;
			model: string | null;
			modelAvailable: boolean | null;
			detail: string;
		};
		picsart: {
			status: "connected" | "unavailable" | "unverified" | "unconfigured";
			configuredServers: string[];
			connectedServers: string[];
			toolsCount: number;
			detail: string;
		};
		picsartSkillsCount: number;
		picsartScriptsCount: number;
		picsartAuthenticated: boolean;
		picsartAuthSource:
			"vault" | "cli_credentials" | "env" | "hermes_mcp" | "none";
		picsartMcpUrl: string;
		maxCreditsPerVideo: number;
		runnerActive: boolean;
	};
};

export type WorkspaceSnapshot = {
	nativeServerWorker?: boolean;
	settings: SharedSettings;
	editorProjectCount: number;
	accounts: InstagramAccount[];
	assets: ContentAsset[];
	tasks: EditTask[];
	publications: Publication[];
	proposals: PublicationProposal[];
	socialPublications?: PicsartSocialPublishRecord[];
	picsartSocial?: PicsartSocialStatusSnapshot;
	scheduler: {
		active: boolean;
		lastTick?: string | null;
		error?: string | null;
	};
	engines?: EnginesDiagnostics;
};
export type InstagramInsights = {
	accountId: string;
	fetchedAt: string;
	cached: boolean;
	profile: { username: string; followers_count?: number; media_count?: number };
	media: Array<{
		id: string;
		caption?: string;
		permalink?: string;
		timestamp?: string;
		media_type?: string;
		like_count?: number;
		comments_count?: number;
		insights: Record<string, number | null>;
		insightsError?: string;
	}>;
	totals: Record<string, number | null>;
};
