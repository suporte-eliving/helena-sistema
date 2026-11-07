"use client";
import {
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";
import { create } from "zustand";
import {
	AlertTriangle,
	Check,
	CheckCircle2,
	Copy,
	ExternalLink,
	Globe,
	HelpCircle,
	LoaderCircle,
	Pause,
	Play,
	Sparkles,
	Plug,
	RefreshCw,
	Search,
	Send,
	ShieldCheck,
	Trash2,
	Volume2,
	Zap,
} from "lucide-react";
import {
	Dialog,
	DialogContent,
	DialogTitle,
	DialogDescription,
} from "@/components/ui/dialog";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { LanguageToggle } from "@/i18n";
import {
	crmAiGet,
	crmAiPost,
	estudioPath,
	useCrmAiAccounts,
	useWorkspace,
	workspaceRequest,
	statusLabel,
} from "./client";
import { buildMcpConfig } from "@/integrations/mcp-config";
import type {
	CrmAiAccountsDiagnostics,
	CrmOpenAiConnectionStatus,
	CrmOpenAiProviderStatus,
	OpenAiEditorAuthKind,
	ElevenLabsVoiceOption,
	EnginesDiagnostics,
	PicsartSocialPlatform,
	PicsartSocialStatusSnapshot,
	SharedSettings,
} from "./types";
import { AppearanceSettingsPanel } from "./appearance-settings";
import {
	MATON_CONNECT_PLATFORMS,
	PICSART_CONNECT_PLATFORMS,
	formatFriendlySocialDiagnostic,
	formatSocialHandleUniversal,
	getProviderBadgeLabel,
	getUniversalPlatformMeta,
	matchMatonConnectionsForPlatform,
	normalizeSocialSnapshot,
	openCrmSocialConnections,
	readWorkspaceSocialSnapshot,
	useSocialOAuthWatcher,
	type SocialProviderKind,
	type UniversalSocialSnapshot,
} from "./social-publish-composer";
import "./workspace.css";

export const useSettingsDialog = create<{
	open: boolean;
	show: () => void;
	close: () => void;
}>((set) => ({
	open: false,
	show: () => set({ open: true }),
	close: () => set({ open: false }),
}));
export function SettingsDialog() {
	const { open, close } = useSettingsDialog();
	return (
		<Dialog
			open={open}
			onOpenChange={(value) => {
				if (!value) close();
			}}
		>
			<DialogContent className="operations ops-settings-modal">
				<DialogTitle>Configurações do Estúdio</DialogTitle>
				<DialogDescription>
					Compartilhadas por todos os projetos neste servidor.
				</DialogDescription>
				{open && <SettingsPanel />}
			</DialogContent>
		</Dialog>
	);
}
export function SettingsEntry() {
	return (
		<div className="space-y-3 p-5">
			<h2>Configurações → Integrações</h2>
			<p className="text-sm text-muted-foreground">
				A conexão com o agente (MCP) é configurada uma vez para todo o Estúdio.
			</p>
			<button
				type="button"
				className="ops-button primary"
				onClick={() => useSettingsDialog.getState().show()}
			>
				Abrir configurações
			</button>
		</div>
	);
}

function InstagramSetupGuide() {
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="ops-help-trigger"
					aria-label="Como preparar a conta do Instagram"
					title="Como preparar a conta do Instagram"
				>
					<HelpCircle size={17} aria-hidden="true" />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				sideOffset={10}
				className="operations ops-instagram-guide"
			>
				<div className="ops-guide-header">
					<h3>Conectar com Instagram Login</h3>
					<p>O caminho simples: sem Página do Facebook vinculada.</p>
				</div>
				<ol className="ops-guide-steps">
					<li>
						<h4>Mudar para uma conta profissional</h4>
						<p>No aplicativo do Instagram:</p>
						<ol>
							<li>Abra seu perfil e toque no menu ☰.</li>
							<li>
								Entre em Configurações e atividade → Tipo e ferramentas da
								conta.
							</li>
							<li>Toque em Mudar para conta profissional.</li>
							<li>Escolha Empresa ou Criador e conclua.</li>
						</ol>
						<p className="ops-guide-note">
							As duas opções funcionam com a API. Os nomes dos menus podem
							variar conforme a versão do Instagram.
						</p>
						<div className="ops-guide-links">
							<a
								href="https://www.instagram.com/accounts/edit/"
								target="_blank"
								rel="noreferrer"
							>
								Abrir Instagram
								<ExternalLink size={13} aria-hidden="true" />
							</a>
							<a
								href="https://help.instagram.com/502981923235522/"
								target="_blank"
								rel="noreferrer"
							>
								Ver guia oficial
								<ExternalLink size={13} aria-hidden="true" />
							</a>
						</div>
					</li>
					<li>
						<h4>Criar o App na Meta</h4>
						<ol>
							<li>Abra Meta for Developers → Meus apps.</li>
							<li>Clique em Criar aplicativo.</li>
							<li>
								Escolha o caso de uso da API do Instagram e, se a Meta pedir o
								tipo, selecione Business/Empresa.
							</li>
							<li>
								No painel, abra Instagram e escolha API setup with Instagram
								login.
							</li>
						</ol>
						<div className="ops-guide-links">
							<a
								href="https://developers.facebook.com/apps/"
								target="_blank"
								rel="noreferrer"
							>
								Criar ou abrir App da Meta
								<ExternalLink size={13} aria-hidden="true" />
							</a>
							<a
								href="https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login"
								target="_blank"
								rel="noreferrer"
							>
								Documentação da API
								<ExternalLink size={13} aria-hidden="true" />
							</a>
						</div>
					</li>
					<li>
						<h4>Adicionar a conta de teste e gerar o token</h4>
						<ol>
							<li>
								Na configuração da Instagram API, localize Generate access
								tokens.
							</li>
							<li>Clique em Add account.</li>
							<li>
								Entre na conta profissional do Instagram e autorize o App.
							</li>
							<li>Clique em Generate token e copie o token.</li>
							<li>
								Copie também o Instagram Account ID exibido junto da conta.
							</li>
						</ol>
						<p className="ops-guide-note">
							Permissões necessárias: instagram_business_basic,
							instagram_business_content_publish e
							instagram_business_manage_insights. Guarde o token como senha.
						</p>
					</li>
					<li>
						<h4>Conectar no Estúdio</h4>
						<ol>
							<li>Em Tipo de autorização, mantenha Instagram Login.</li>
							<li>Cole o Instagram Account ID no campo de ID profissional.</li>
							<li>Cole o token e clique em Conectar e validar.</li>
						</ol>
						<p className="ops-guide-note">
							Não use Facebook Login com esse token. Uma Página do Facebook não
							é necessária neste fluxo.
						</p>
					</li>
				</ol>
			</PopoverContent>
		</Popover>
	);
}

const permissions: Array<{
	key: keyof SharedSettings;
	title: string;
	note: string;
}> = [
	{
		key: "autoConnect",
		title: "Conectar o editor automaticamente",
		note: "Usa a configuração global ao abrir qualquer projeto.",
	},
	{
		key: "allowEdits",
		title: "Permitir que o agente edite",
		note: "Autoriza alterações na timeline. Os arquivos originais são preservados.",
	},
	{
		key: "shareFramesWithAgents",
		title: "Permitir análise visual",
		note: "Envia quadros do vídeo ao agente conectado por MCP para ele conferir o resultado. Podem conter pessoas e informações privadas.",
	},
];

function HermesConnectionCards({
	diagnostics,
	checking,
	error,
}: {
	diagnostics?: EnginesDiagnostics["hermesPicsart"];
	checking: boolean;
	error: string;
}) {
	const checkedAt = diagnostics?.checkedAt;
	const checkedDate = checkedAt ? new Date(checkedAt) : null;
	const hasCheckedAt = checkedDate && !Number.isNaN(checkedDate.getTime());
	const hasBinding =
		diagnostics?.bindingStatus === "bound" ||
		diagnostics?.bindingStatus === "local";
	const runtimeVerified = Boolean(
		hasCheckedAt &&
		diagnostics?.bindingStatus === "bound" &&
		diagnostics.hermesReachable,
	);
	const openai = diagnostics?.openai;
	const picsart = diagnostics?.picsart;
	const commonState = checking
		? { label: "Verificando…", tone: "queued" }
		: error
			? { label: "Falha ao verificar", tone: "failed" }
			: !hasCheckedAt
				? { label: "Não verificado", tone: "queued" }
				: diagnostics?.bindingStatus === "invalid"
					? { label: "Vínculo indisponível", tone: "failed" }
					: !hasBinding
						? { label: "Vínculo não verificado", tone: "queued" }
						: null;
	const cards = [
		{
			name: "OpenAI do Hermes",
			role: "Modelo que atende aos pedidos do Hermes",
			state:
				commonState ??
				(openai?.modelAvailable === false
					? { label: "Modelo indisponível", tone: "failed" }
					: runtimeVerified &&
						  openai?.status === "authenticated" &&
						  openai.authenticated
						? { label: "Autenticada", tone: "connected" }
						: openai?.status === "unauthenticated"
							? { label: "Autenticação pendente", tone: "failed" }
							: { label: "Não verificado", tone: "queued" }),
			detail:
				openai?.detail ||
				"A conta será conferida no Hermes vinculado a este Estúdio.",
			facts: [
				(openai?.provider === "openai" ? "API paga · saldo separado" : openai?.provider === "openai-codex" ? "Assinatura ChatGPT" : "Modalidade não verificada"),
				`Modelo: ${openai?.model || "não informado"}`,
				openai?.modelAvailable === true
					? "Modelo disponível no catálogo"
					: openai?.modelAvailable === false
						? "O modelo configurado não está disponível"
						: "Disponibilidade do modelo ainda não verificada",
			],
		},
		{
			name: "Hermes na VPS",
			role: "Agente que coordena a criação do conteúdo",
			state:
				commonState ??
				(runtimeVerified
					? { label: "Disponível", tone: "connected" }
					: diagnostics?.bindingStatus === "local" &&
						  diagnostics.hermesReachable
						? { label: "CLI disponível", tone: "queued" }
						: { label: "Indisponível", tone: "failed" }),
			detail:
				diagnostics?.hermesDetail ||
				"Verifique o agente já instalado no servidor.",
			facts: [
				`Conexão: ${
					diagnostics?.transport === "ssh-cli"
						? "CLI no servidor vinculado"
						: diagnostics?.transport === "cli"
							? "CLI no servidor do Estúdio"
							: diagnostics?.transport === "http"
								? "Serviço HTTP"
								: "não verificada"
				}`,
				...(diagnostics?.hermesVersion
					? [`Versão: ${diagnostics.hermesVersion}`]
					: []),
			],
		},
		{
			name: "Picsart via Hermes",
			role: "Ferramentas de imagem e vídeo por MCP",
			state:
				commonState ??
				(runtimeVerified &&
				picsart?.status === "connected" &&
				picsart.connectedServers.length > 0 &&
				picsart.toolsCount > 0
					? { label: "Conectado por MCP", tone: "connected" }
					: picsart?.status === "unavailable"
						? { label: "Indisponível", tone: "failed" }
						: { label: "Não verificado", tone: "queued" }),
			detail:
				picsart?.detail || "A verificação consulta os MCPs do próprio Hermes.",
			facts:
				runtimeVerified && picsart
					? [
							`${picsart.connectedServers.length} de ${picsart.configuredServers.length} MCPs confirmados`,
							`${picsart.toolsCount} ferramentas disponíveis`,
						]
					: ["MCPs ainda não verificados", "Ferramentas ainda não verificadas"],
		},
	];
	return (
		<div
			className="ops-grid three"
			aria-live="polite"
			aria-busy={checking}
			style={{ marginTop: 18, marginBottom: 20 }}
		>
			{cards.map((card) => (
				<section className="ops-item" key={card.name} style={{ minWidth: 0 }}>
					<div className="ops-row between wrap" style={{ gap: 10 }}>
						<strong>{card.name}</strong>
						<span className={`ops-badge ${card.state.tone}`}>
							{card.state.label}
						</span>
					</div>
					<p>{card.role}</p>
					<p style={{ color: "var(--ops-text)" }}>
						{checking
							? "Conferindo a conexão no servidor…"
							: error || card.detail}
					</p>
					{card.facts.map((fact) => (
						<p key={fact}>{fact}</p>
					))}
					<p style={{ marginTop: 14 }}>
						{hasCheckedAt && checkedAt && checkedDate ? (
							<>
								Última verificação:{" "}
								<time dateTime={checkedAt}>
									{checkedDate.toLocaleString("pt-BR", {
										dateStyle: "short",
										timeStyle: "short",
									})}
								</time>
							</>
						) : (
							"Ainda não verificado neste Estúdio"
						)}
					</p>
				</section>
			))}
		</div>
	);
}

const OPENAI_EDITOR_CONNECTIONS: Array<{
	authKind: OpenAiEditorAuthKind;
	label: string;
	note: string;
}> = [
	{
		authKind: "subscription",
		label: "Assinatura ChatGPT",
		note: "Conta ChatGPT e limites da assinatura",
	},
	{
		authKind: "api_key",
		label: "API paga",
		note: "Cobrança separada por uso da API",
	},
];

function openAiEditorConnection(
	status: CrmOpenAiProviderStatus | null | undefined,
	authKind: OpenAiEditorAuthKind,
): CrmOpenAiConnectionStatus {
	const connection = status?.connections?.find(
		(item) => item.authKind === authKind,
	);
	if (connection) return connection;
	const legacy = status?.authKind === authKind ? status : null;
	return {
		authKind,
		connected: legacy?.connected ?? false,
		credentialId: legacy?.credentialId ?? null,
		accountLabel: legacy?.accountLabel ?? null,
		last4: legacy?.last4 ?? null,
		validatedAt: legacy?.validatedAt ?? null,
		models: [],
		preferredModel: legacy?.preferredModel ?? null,
		lastError: legacy?.lastError ?? null,
	};
}

export function OpenAiEditorSettingsCard({
	status,
	loading,
	loadError,
	busy,
	readOnly,
	apiKey,
	onApiKeyChange,
	onConnectSubscription,
	onSaveApiKey,
	onDisconnect,
	onTestConnection,
	onRefreshModels,
	onSaveSelection,
	children,
}: {
	status: CrmOpenAiProviderStatus | null | undefined;
	loading: boolean;
	loadError: string;
	busy: boolean;
	readOnly: boolean;
	apiKey: string;
	onApiKeyChange: (value: string) => void;
	onConnectSubscription: () => void;
	onSaveApiKey: () => void;
	onDisconnect: (
		authKind: OpenAiEditorAuthKind,
		credentialId: string | null,
	) => void;
	onTestConnection: (authKind: OpenAiEditorAuthKind) => void;
	onRefreshModels: (authKind: OpenAiEditorAuthKind) => void;
	onSaveSelection: (input: {
		authKind: OpenAiEditorAuthKind;
		model: string;
	}) => void;
	children?: ReactNode;
}) {
	const groupId = useId();
	const [draftKind, setDraftKind] = useState<OpenAiEditorAuthKind | null>(null);
	const [draftModels, setDraftModels] = useState<
		Partial<Record<OpenAiEditorAuthKind, string>>
	>({});
	const savedKind =
		status?.selection?.authKind ??
		(status?.authKind === "api_key" ? "api_key" : "subscription");
	const authKind = draftKind ?? savedKind;
	const connection = openAiEditorConnection(status, authKind);
	const savedConnection = openAiEditorConnection(status, savedKind);
	const currentOption = OPENAI_EDITOR_CONNECTIONS.find(
		(option) => option.authKind === authKind,
	)!;
	const savedOption = OPENAI_EDITOR_CONNECTIONS.find(
		(option) => option.authKind === savedKind,
	)!;
	const savedModel = status?.selection?.model ?? status?.preferredModel ?? "";
	const model =
		draftModels[authKind] ??
		(savedKind === authKind ? savedModel : connection.preferredModel) ??
		"";
	const models = [...new Set(connection.models)].filter((item) => item.trim());
	const modelAvailable = Boolean(model && models.includes(model));
	const supportsSelection = Boolean(status?.connections && status.selection);
	const unchanged = Boolean(
		status?.selection?.explicit &&
		savedKind === authKind &&
		savedModel === model,
	);
	const disabled = busy || loading;
	const validatedDate = connection.validatedAt
		? new Date(connection.validatedAt)
		: null;
	return (
		<section
			className="ops-card ops-openai-editor"
			aria-label="OpenAI do editor nativo"
		>
			<div className="ops-row between wrap">
				<h2 className="ops-row">
					<Sparkles size={20} /> OpenAI · Editor nativo
				</h2>
				<span
					className={`ops-badge ${!loading && connection.connected ? "connected" : "queued"}`}
				>
					{loading
						? "Consultando…"
						: !status
							? "Não verificada"
							: connection.connected
								? "Conectada"
								: "Não conectada"}
				</span>
			</div>
			<p>
				Escolha a conexão e o modelo dos próximos trabalhos com OpenAI no editor
				nativo. A conexão do Hermes é independente.
			</p>
			{loadError && (
				<div className="ops-alert" role="alert">
					Não foi possível atualizar as conexões OpenAI. Tente atualizar os
					modelos novamente.
				</div>
			)}
			<div
				className="ops-openai-methods"
				role="radiogroup"
				aria-label="Tipo de conexão OpenAI"
			>
				{OPENAI_EDITOR_CONNECTIONS.map((option) => {
					const available = openAiEditorConnection(status, option.authKind);
					return (
						<label
							className="ops-openai-method"
							data-selected={authKind === option.authKind}
							key={option.authKind}
						>
							<span className="ops-row">
								<input
									type="radio"
									name={groupId}
									value={option.authKind}
									checked={authKind === option.authKind}
									disabled={disabled}
									onChange={() => setDraftKind(option.authKind)}
								/>
								<strong>{option.label}</strong>
							</span>
							<small>{option.note}</small>
							<small>
								{loading
									? "Consultando conexão…"
									: available.connected
										? "Conectada"
										: "Não conectada"}
							</small>
						</label>
					);
				})}
			</div>
			<div className="ops-item" style={{ marginTop: 14, marginBottom: 16 }}>
				<strong>{currentOption.label}</strong>
				<p>
					{connection.connected
						? connection.accountLabel || "Conexão validada"
						: "Conecte esta opção para carregar os modelos disponíveis."}
					{connection.last4 ? ` · Chave terminada em ${connection.last4}` : ""}
				</p>
				{authKind === "api_key" ? (
					<p>
						<strong>API paga:</strong> o consumo é cobrado separadamente pela
						OpenAI. A assinatura ChatGPT não cobre essas chamadas da API.
					</p>
				) : (
					<p>
						A disponibilidade e os limites dos modelos seguem a conta ChatGPT
						autorizada.
					</p>
				)}
				{validatedDate && !Number.isNaN(validatedDate.getTime()) && (
					<p>
						Última validação:{" "}
						<time dateTime={connection.validatedAt!}>
							{validatedDate.toLocaleString("pt-BR", {
								dateStyle: "short",
								timeStyle: "short",
							})}
						</time>
					</p>
				)}
				{connection.lastError && (
					<p role="status">Última verificação: {connection.lastError}</p>
				)}
				<div className="ops-row wrap" style={{ marginTop: 10 }}>
					{authKind === "subscription" && (
						<button
							type="button"
							className="ops-button small"
							disabled={disabled || readOnly}
							onClick={onConnectSubscription}
						>
							<ExternalLink size={14} />{" "}
							{connection.connected
								? "Reconectar assinatura ChatGPT"
								: "Conectar assinatura ChatGPT"}
						</button>
					)}
					{connection.connected && (
						<>
							<button
								type="button"
								className="ops-button small"
								disabled={disabled}
								onClick={() => onTestConnection(authKind)}
							>
								<CheckCircle2 size={14} /> Testar esta conexão
							</button>
							<button
								type="button"
								className="ops-button small"
								disabled={disabled || readOnly}
								onClick={() => onDisconnect(authKind, connection.credentialId)}
							>
								Desconectar {authKind === "subscription" ? "assinatura" : "API"}
							</button>
						</>
					)}
				</div>
				{authKind === "api_key" && (
					<label
						className="ops-field"
						style={{ marginTop: 14, marginBottom: 0 }}
					>
						{connection.connected
							? "Substituir a chave da API OpenAI"
							: "Chave da API OpenAI"}
						<div className="ops-row wrap">
							<input
								type="password"
								autoComplete="new-password"
								placeholder="sk-proj-…"
								value={apiKey}
								disabled={disabled || readOnly}
								onChange={(event) => onApiKeyChange(event.target.value)}
								style={{ flex: "1 1 180px", minWidth: 0 }}
							/>
							<button
								type="button"
								className="ops-button small"
								disabled={disabled || readOnly || apiKey.trim().length < 16}
								onClick={onSaveApiKey}
							>
								Validar e guardar chave
							</button>
						</div>
						<small>Guardar uma chave não altera a escolha salva abaixo.</small>
					</label>
				)}
			</div>
			{children}
			<label className="ops-field">
				Modelo para {currentOption.label}
				<select
					value={model}
					disabled={disabled || !connection.connected || !models.length}
					onChange={(event) =>
						setDraftModels((current) => ({
							...current,
							[authKind]: event.target.value,
						}))
					}
				>
					<option value="">
						{!connection.connected
							? "Conecte esta opção primeiro"
							: !models.length
								? "Nenhum modelo disponível"
								: "Selecione um modelo"}
					</option>
					{model && !models.includes(model) && (
						<option value={model} disabled>
							{model} · indisponível
						</option>
					)}
					{models.map((id) => (
						<option value={id} key={id}>
							{id}
						</option>
					))}
				</select>
				<small>
					{connection.connected
						? models.length
							? `${models.length} modelos disponíveis nesta conexão.`
							: "O catálogo está vazio. Atualize os modelos ou confira o acesso desta conta."
						: "A assinatura e a API possuem conexões e catálogos separados."}
				</small>
			</label>
			<div className="ops-openai-saved" role="status">
				<strong>
					{status?.selection?.explicit
						? "Escolha salva para o editor"
						: "Escolha atual do editor"}
				</strong>
				<p>
					{savedOption.label}
					{savedModel ? ` · ${savedModel}` : " · modelo ainda não definido"}
				</p>
				{status &&
					(!savedConnection.connected ||
						status.selection?.modelAvailable === false) && (
						<p>
							A escolha atual precisa de uma conexão válida e de um modelo
							disponível para editar.
						</p>
					)}
				{!unchanged && (
					<p>
						Use “Salvar escolha” para aplicar o tipo de conexão e o modelo
						selecionados.
					</p>
				)}
			</div>
			<div className="ops-row wrap" style={{ marginTop: 12 }}>
				<button
					type="button"
					className="ops-button primary"
					disabled={
						disabled ||
						readOnly ||
						!supportsSelection ||
						!connection.connected ||
						!modelAvailable ||
						unchanged
					}
					onClick={() => onSaveSelection({ authKind, model })}
				>
					{busy ? "Aguarde…" : unchanged ? "Escolha salva" : "Salvar escolha"}
				</button>
				<button
					type="button"
					className="ops-button small"
					disabled={disabled || readOnly}
					onClick={() => onRefreshModels(authKind)}
				>
					<RefreshCw size={14} /> Atualizar modelos
				</button>
			</div>
		</section>
	);
}

export const DEFAULT_ELEVENLABS_MODEL_ID = "eleven_multilingual_v2";

export const ELEVENLABS_MODELS: Array<{ id: string; label: string }> = [
	{
		id: "eleven_multilingual_v2",
		label: "Multilingual v2 (Mais expressivo · Português natural)",
	},
	{
		id: "eleven_flash_v2_5",
		label: "Flash v2.5 (Ultra rápido · Menor custo)",
	},
	{
		id: "eleven_turbo_v2_5",
		label: "Turbo v2.5 (Equilíbrio entre velocidade e riqueza)",
	},
	{
		id: "eleven_v3",
		label: "Eleven v3 (Alta expressividade · Última geração)",
	},
];

export function resolveEffectiveElevenLabsModelId(
	selectedModelId: string,
	persistedModelId?: string | null,
): string {
	return (
		selectedModelId.trim() ||
		persistedModelId?.trim() ||
		DEFAULT_ELEVENLABS_MODEL_ID
	);
}

export function syncElevenLabsModelSelection(
	currentSelection: string,
	lastSyncedServerModel: string | null,
	incomingServerModel?: string | null,
): { nextSelection: string; nextSyncedServerModel: string | null } {
	const incoming = incomingServerModel?.trim() || "";
	if (!incoming) {
		return {
			nextSelection: currentSelection,
			nextSyncedServerModel: lastSyncedServerModel,
		};
	}
	if (!currentSelection.trim() || currentSelection === lastSyncedServerModel) {
		return {
			nextSelection: incoming,
			nextSyncedServerModel: incoming,
		};
	}
	return {
		nextSelection: currentSelection,
		nextSyncedServerModel: incoming,
	};
}

export function buildElevenLabsSettingsSavePayload(params: {
	voiceId?: string;
	voiceName?: string;
	explicitModelId?: string;
	selectedModelId?: string;
	persistedModelId?: string | null;
}) {
	const voiceIdLimpo = params.voiceId?.trim() || "";
	const voiceNameLimpo = params.voiceName?.trim() || "";
	const resolvedModel =
		params.explicitModelId?.trim() ||
		params.selectedModelId?.trim() ||
		params.persistedModelId?.trim() ||
		undefined;
	return {
		action: "save_elevenlabs_settings" as const,
		...(voiceIdLimpo ? { voiceId: voiceIdLimpo } : {}),
		...(voiceNameLimpo ? { voiceName: voiceNameLimpo } : {}),
		...(resolvedModel ? { modelId: resolvedModel } : {}),
	};
}

export function resolveActiveEnginesDiagnostics(
	snapshotEngines: EnginesDiagnostics | null | undefined,
	manualOverride: EnginesDiagnostics | null | undefined,
	baselineSnapshotAtOverride?: EnginesDiagnostics | null,
): EnginesDiagnostics | null {
	if (!manualOverride) return snapshotEngines ?? null;
	if (!snapshotEngines) return manualOverride;

	const snapMs = snapshotEngines.hermesPicsart?.checkedAt
		? Date.parse(snapshotEngines.hermesPicsart.checkedAt)
		: Number.NaN;
	const overMs = manualOverride.hermesPicsart?.checkedAt
		? Date.parse(manualOverride.hermesPicsart.checkedAt)
		: Number.NaN;

	if (Number.isFinite(snapMs) && Number.isFinite(overMs)) {
		return snapMs >= overMs ? snapshotEngines : manualOverride;
	}
	if (!Number.isFinite(overMs)) {
		return snapshotEngines;
	}
	if (
		baselineSnapshotAtOverride !== undefined &&
		snapshotEngines !== baselineSnapshotAtOverride
	) {
		return snapshotEngines;
	}
	return manualOverride;
}

type ElevenLabsVoicesEnvelope = {
	voices?: ElevenLabsVoiceOption[];
	data?: { voices?: ElevenLabsVoiceOption[] };
};

export type ElevenLabsPreviewEnvelope = {
	audioDataUrl?: string;
	audioUrl?: string;
	previewUrl?: string;
	url?: string;
	audioBase64?: string;
	base64?: string;
	mimeType?: string;
	fallbackSample?: boolean;
	data?: {
		audioDataUrl?: string;
		audioUrl?: string;
		previewUrl?: string;
		url?: string;
		audioBase64?: string;
		base64?: string;
		mimeType?: string;
		fallbackSample?: boolean;
	};
};

export function resolveElevenLabsPreviewSrc(
	payload: ElevenLabsPreviewEnvelope | null | undefined,
	fallbackUrl?: string | null,
): string {
	const inner = payload?.data ?? payload;
	if (inner) {
		for (const candidate of [
			inner.audioDataUrl,
			inner.audioUrl,
			inner.previewUrl,
			inner.url,
		]) {
			if (typeof candidate === "string" && candidate.trim()) {
				return candidate.trim();
			}
		}
		const b64 = inner.audioBase64 || inner.base64;
		if (typeof b64 === "string" && b64.trim()) {
			const mime =
				typeof inner.mimeType === "string" && inner.mimeType.trim()
					? inner.mimeType.trim()
					: "audio/mpeg";
			return `data:${mime};base64,${b64.trim()}`;
		}
	}
	return fallbackUrl?.trim() || "";
}

type FiltroVozElevenLabs = "all" | "pt_pro" | "male" | "female";

function classificarVozElevenLabs(voice: ElevenLabsVoiceOption) {
	const isPro = voice.category === "professional";
	const isCloned =
		voice.category === "cloned" || voice.category === "generated";
	const lang = (voice.labels?.language || "").toLowerCase();
	const accent = (voice.labels?.accent || "").toLowerCase();
	const desc = (voice.labels?.description || "").toLowerCase();
	const genderRaw = (voice.labels?.gender || "").toLowerCase();
	const isPtBr =
		lang.startsWith("pt") ||
		accent.includes("brazil") ||
		accent.includes("brasil") ||
		accent.includes("portugu") ||
		desc.includes("portugu") ||
		desc.includes("brasil");
	const gender: "male" | "female" | "other" =
		genderRaw === "male" || genderRaw === "masculino"
			? "male"
			: genderRaw === "female" || genderRaw === "feminino"
				? "female"
				: "other";
	return { isPro, isCloned, isPtBr, gender };
}

export function ElevenLabsVoiceGrid({
	voices,
	loading,
	selectedVoiceId,
	defaultVoiceId,
	defaultVoiceName,
	modelId,
	disabled = false,
	onSelectVoice,
}: {
	voices: ElevenLabsVoiceOption[];
	loading: boolean;
	selectedVoiceId: string;
	defaultVoiceId?: string | null;
	defaultVoiceName?: string | null;
	modelId: string;
	disabled?: boolean;
	onSelectVoice: (voiceId: string, voiceName: string) => void;
}) {
	const [busca, setBusca] = useState("");
	const [filtro, setFiltro] = useState<FiltroVozElevenLabs>("all");
	const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
	const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
	const [previewError, setPreviewError] = useState("");
	const audioRef = useRef<HTMLAudioElement | null>(null);

	useEffect(() => {
		return () => {
			if (audioRef.current) {
				audioRef.current.pause();
				audioRef.current = null;
			}
		};
	}, []);

	const vozesOrdenadas = useMemo(() => {
		const base: ElevenLabsVoiceOption[] =
			voices.length > 0
				? [...voices]
				: defaultVoiceId
					? [
							{
								voiceId: defaultVoiceId,
								name: defaultVoiceName || "Voz padrão da conta",
								category: null,
								previewUrl: null,
							},
						]
					: [];
		return base.sort((a, b) => {
			const metaA = classificarVozElevenLabs(a);
			const metaB = classificarVozElevenLabs(b);
			if (metaA.isPro !== metaB.isPro) return metaA.isPro ? -1 : 1;
			if (metaA.isCloned !== metaB.isCloned) return metaA.isCloned ? -1 : 1;
			if (metaA.isPtBr !== metaB.isPtBr) return metaA.isPtBr ? -1 : 1;
			const defA = a.voiceId === defaultVoiceId;
			const defB = b.voiceId === defaultVoiceId;
			if (defA !== defB) return defA ? -1 : 1;
			return a.name.localeCompare(b.name, "pt-BR");
		});
	}, [voices, defaultVoiceId, defaultVoiceName]);

	const vozesFiltradas = useMemo(() => {
		const termo = busca.trim().toLowerCase();
		return vozesOrdenadas.filter((voice) => {
			const meta = classificarVozElevenLabs(voice);
			if (
				filtro === "pt_pro" &&
				!meta.isPro &&
				!meta.isCloned &&
				!meta.isPtBr
			) {
				return false;
			}
			if (filtro === "male" && meta.gender !== "male") return false;
			if (filtro === "female" && meta.gender !== "female") return false;
			if (!termo) return true;
			const rotulos = Object.values(voice.labels || {})
				.join(" ")
				.toLowerCase();
			return (
				voice.name.toLowerCase().includes(termo) ||
				(voice.category || "").toLowerCase().includes(termo) ||
				rotulos.includes(termo)
			);
		});
	}, [vozesOrdenadas, busca, filtro]);

	async function tocarUrlDeAudio(url: string, voiceId: string) {
		const audio = new Audio(url);
		audioRef.current = audio;
		audio.onended = () => {
			if (audioRef.current === audio) {
				audioRef.current = null;
				setPlayingVoiceId(null);
			}
		};
		audio.onerror = () => {
			if (audioRef.current === audio) {
				audioRef.current = null;
				setPlayingVoiceId(null);
			}
		};
		await audio.play();
		if (audioRef.current === audio) {
			setPlayingVoiceId(voiceId);
		}
	}

	async function alternarPreviaVoz(voice: ElevenLabsVoiceOption) {
		setPreviewError("");
		if (playingVoiceId === voice.voiceId) {
			if (audioRef.current) {
				audioRef.current.pause();
				audioRef.current.currentTime = 0;
				audioRef.current = null;
			}
			setPlayingVoiceId(null);
			return;
		}
		if (audioRef.current) {
			audioRef.current.pause();
			audioRef.current.currentTime = 0;
			audioRef.current = null;
		}
		setPlayingVoiceId(null);

		if (voice.previewUrl) {
			try {
				await tocarUrlDeAudio(voice.previewUrl, voice.voiceId);
				return;
			} catch {
				// Cai para o fallback via servidor caso a amostra pública bloqueie ou falhe.
			}
		}

		setLoadingPreviewId(voice.voiceId);
		try {
			const res = await crmAiPost<ElevenLabsPreviewEnvelope>({
				action: "preview_elevenlabs_voice",
				voiceId: voice.voiceId,
				modelId: modelId || DEFAULT_ELEVENLABS_MODEL_ID,
			});
			const src = resolveElevenLabsPreviewSrc(res, voice.previewUrl);
			if (!src) {
				throw new Error(
					"Não foi possível carregar o áudio de amostra desta voz.",
				);
			}
			await tocarUrlDeAudio(src, voice.voiceId);
		} catch (err) {
			setPreviewError(
				err instanceof Error
					? err.message
					: "Não foi possível reproduzir a amostra desta voz.",
			);
		} finally {
			setLoadingPreviewId((atual) => (atual === voice.voiceId ? null : atual));
		}
	}

	return (
		<div style={{ display: "grid", gap: 10 }}>
			<div
				className="ops-voice-filter-bar"
				style={{
					display: "flex",
					flexWrap: "wrap",
					gap: 8,
					alignItems: "center",
				}}
			>
				<div
					style={{
						position: "relative",
						flex: "1 1 220px",
						minWidth: 200,
					}}
				>
					<Search
						size={14}
						style={{
							position: "absolute",
							left: 11,
							top: "50%",
							transform: "translateY(-50%)",
							opacity: 0.65,
							pointerEvents: "none",
						}}
					/>
					<input
						type="search"
						value={busca}
						onChange={(e) => setBusca(e.target.value)}
						placeholder="Buscar voz (ex.: Rafael, Sirlene, Will)..."
						aria-label="Buscar voz da ElevenLabs"
						style={{
							paddingLeft: 32,
							paddingTop: 8,
							paddingBottom: 8,
							fontSize: 12,
						}}
					/>
				</div>
				<div className="ops-row wrap" style={{ gap: 6 }}>
					{(
						[
							["all", "Todas"],
							["pt_pro", "Português e Suas Vozes"],
							["male", "Masculinas"],
							["female", "Femininas"],
						] as const
					).map(([id, rotulo]) => (
						<button
							key={id}
							type="button"
							className={"ops-button small" + (filtro === id ? " primary" : "")}
							onClick={() => setFiltro(id)}
						>
							{rotulo}
						</button>
					))}
				</div>
			</div>

			{loading && vozesOrdenadas.length === 0 ? (
				<div
					className="ops-item"
					style={{
						display: "flex",
						alignItems: "center",
						gap: 8,
						fontSize: 12,
					}}
				>
					<LoaderCircle size={15} className="animate-spin" />
					<span>Carregando catálogo de vozes da ElevenLabs…</span>
				</div>
			) : vozesFiltradas.length === 0 ? (
				<div className="ops-item" style={{ fontSize: 12 }}>
					Nenhuma voz corresponde ao filtro atual.{" "}
					<button
						type="button"
						className="ops-button small"
						style={{ marginLeft: 8 }}
						onClick={() => {
							setBusca("");
							setFiltro("all");
						}}
					>
						Mostrar todas ({vozesOrdenadas.length})
					</button>
				</div>
			) : (
				<div
					className="ops-voice-grid"
					role="listbox"
					aria-label="Grade de vozes da ElevenLabs"
					style={{
						maxHeight: 280,
						overflowY: "auto",
						padding: 4,
						display: "grid",
						gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
						gap: 8,
					}}
				>
					{vozesFiltradas.map((voice) => {
						const isSelected = voice.voiceId === selectedVoiceId;
						const isPlaying = playingVoiceId === voice.voiceId;
						const isLoadingAudio = loadingPreviewId === voice.voiceId;
						const meta = classificarVozElevenLabs(voice);
						return (
							<div
								key={voice.voiceId}
								role="option"
								aria-selected={isSelected}
								tabIndex={disabled ? -1 : 0}
								data-selected={isSelected ? "true" : undefined}
								className="ops-voice-card"
								onClick={() => {
									if (!disabled) onSelectVoice(voice.voiceId, voice.name);
								}}
								onKeyDown={(e) => {
									if (disabled) return;
									if (e.key === "Enter" || e.key === " ") {
										e.preventDefault();
										onSelectVoice(voice.voiceId, voice.name);
									}
								}}
								style={{
									display: "grid",
									gap: 7,
									padding: "10px 12px",
									borderRadius: 12,
									border: isSelected
										? "1.5px solid var(--ops-lime)"
										: "1px solid var(--ops-border)",
									background: isSelected
										? "color-mix(in srgb, var(--ops-lime) 12%, var(--ops-elevated))"
										: "var(--ops-elevated)",
									cursor: disabled ? "not-allowed" : "pointer",
									transition: "border-color 0.15s ease, background 0.15s ease",
								}}
							>
								<div
									className="ops-row between"
									style={{ gap: 6, alignItems: "flex-start" }}
								>
									<strong
										title={voice.name}
										style={{
											fontSize: 12.5,
											lineHeight: 1.3,
											overflow: "hidden",
											textOverflow: "ellipsis",
											whiteSpace: "nowrap",
										}}
									>
										{voice.name}
									</strong>
									{isSelected && (
										<span
											style={{
												display: "inline-flex",
												alignItems: "center",
												gap: 3,
												fontSize: 10,
												fontWeight: 700,
												color: "var(--ops-lime)",
												whiteSpace: "nowrap",
											}}
										>
											<Check size={11} /> Selecionada
										</span>
									)}
								</div>

								<div
									className="ops-row between wrap"
									style={{ gap: 6, alignItems: "center" }}
								>
									<div className="ops-row wrap" style={{ gap: 4, minWidth: 0 }}>
										{meta.isPro && (
											<span
												className="ops-badge connected"
												style={{ padding: "2px 7px", fontSize: 9.5 }}
											>
												Sua voz Pro
											</span>
										)}
										{!meta.isPro && meta.isCloned && (
											<span
												className="ops-badge connected"
												style={{ padding: "2px 7px", fontSize: 9.5 }}
											>
												Sua voz
											</span>
										)}
										{meta.isPtBr && (
											<span
												className="ops-badge"
												style={{ padding: "2px 7px", fontSize: 9.5 }}
											>
												PT-BR
											</span>
										)}
										{meta.gender !== "other" && (
											<small
												style={{
													fontSize: 10,
													color: "var(--ops-muted)",
												}}
											>
												{meta.gender === "male" ? "Masc." : "Fem."}
											</small>
										)}
									</div>

									<button
										type="button"
										className="ops-voice-preview-btn ops-button small"
										style={{
											padding: "4px 9px",
											fontSize: 10.5,
											marginLeft: "auto",
											borderColor: isPlaying ? "var(--ops-lime)" : undefined,
											color: isPlaying ? "var(--ops-lime)" : undefined,
										}}
										onClick={(e) => {
											e.stopPropagation();
											void alternarPreviaVoz(voice);
										}}
										onKeyDown={(e) => e.stopPropagation()}
									>
										{isLoadingAudio ? (
											<>
												<LoaderCircle size={11} className="animate-spin" />{" "}
												Ouvindo…
											</>
										) : isPlaying ? (
											<>
												<Pause size={11} /> ⏸ Parar
											</>
										) : (
											<>
												<Play size={11} /> ▶ Ouvir
											</>
										)}
									</button>
								</div>
							</div>
						);
					})}
				</div>
			)}

			{previewError && (
				<small style={{ color: "#ffb8a4", fontSize: 11 }}>{previewError}</small>
			)}
		</div>
	);
}

const SOCIAL_PLATFORMS_CATALOG: Array<{
	id: PicsartSocialPlatform;
	name: string;
	shortBadge: string;
	subtitle: string;
	provider: SocialProviderKind;
}> = [
	...PICSART_CONNECT_PLATFORMS.map((item) => ({
		id: item.platform as PicsartSocialPlatform,
		name: item.label,
		shortBadge: item.shortLabel,
		subtitle: item.subtitle,
		provider: "picsart" as const,
	})),
	...MATON_CONNECT_PLATFORMS.map((item) => ({
		id: item.platform as PicsartSocialPlatform,
		name: item.label,
		shortBadge: item.shortLabel,
		subtitle: item.subtitle,
		provider: "maton" as const,
	})),
];

function formatSocialHandle(username: string, displayName?: string) {
	return (
		formatSocialHandleUniversal(username, displayName) || "Conta conectada"
	);
}

export function SettingsPanel() {
	const { data, refresh } = useWorkspace();
	const {
		accounts: crmAccounts,
		loading: loadingCrmAccounts,
		error: crmAccountsError,
		refreshAccounts,
		setAccounts: setCrmAccounts,
	} = useCrmAiAccounts();
	const [isEmbedded, setIsEmbedded] = useState(false);
	const readOnlyCreds =
		crmAccounts !== null && crmAccounts.canManageCredentials === false;
	const [tab, setTab] = useState("integrations");
	const [draftOverride, setDraft] = useState<SharedSettings | null>(null);
	const draft = draftOverride ?? data?.settings ?? null;
	const [postingSlotsInput, setPostingSlotsInput] = useState<string | null>(
		null,
	);
	const [igId, setIgId] = useState("");
	const [igToken, setIgToken] = useState("");
	const [loginType, setLoginType] = useState("instagram");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const [error, setError] = useState("");
	const [config, setConfig] = useState("");
	const [cloudflaredPath, setCloudflaredPath] = useState("");
	const [picsartToken, setPicsartToken] = useState("");
	const [hermesKey, setHermesKey] = useState("");
    const [hermesOpenAIKey, setHermesOpenAIKey] = useState("");
    const [hermesOpenAIMode, setHermesOpenAIMode] = useState("api");
    const [hermesOpenAIModel, setHermesOpenAIModel] = useState("gpt-6-astra");
	const [checkingEngines, setCheckingEngines] = useState(false);
	const [enginesError, setEnginesError] = useState("");
	const [openAiKeyInput, setOpenAiKeyInput] = useState("");
	const [claudeKeyInput, setClaudeKeyInput] = useState("");
	const [elevenKeyInput, setElevenKeyInput] = useState("");
	const [elevenVoices, setElevenVoices] = useState<ElevenLabsVoiceOption[]>([]);
	const [loadingElevenVoices, setLoadingElevenVoices] = useState(false);
	const [elevenVoiceId, setElevenVoiceId] = useState("");
	const [elevenModelId, setElevenModelId] = useState("");
	const lastSyncedElevenModelRef = useRef<string | null>(null);
	const lastSyncedElevenVoiceRef = useRef<string | null>(null);
	const [savingVoiceDefault, setSavingVoiceDefault] = useState(false);
	const [syncingSocial, setSyncingSocial] = useState(false);
	const [connectingSocialPlatform, setConnectingSocialPlatform] = useState<
		string | null
	>(null);
	const [pendingSocialPlatform, setPendingSocialPlatform] =
		useState<PicsartSocialPlatform | null>(null);
	const [disconnectingSocialId, setDisconnectingSocialId] = useState<
		string | null
	>(null);
	const [socialSnapshotOverride, setSocialSnapshotOverride] = useState<
		UniversalSocialSnapshot | PicsartSocialStatusSnapshot | null
	>(null);
	const {
		isWatching: isOAuthWatching,
		watchingPlatform: oauthWatchingPlatform,
		syncing: oauthAutoSyncing,
		latestSnapshot: latestOAuthSnapshot,
		startWatching: startOAuthWatching,
	} = useSocialOAuthWatcher({
		onSynced: (snap) => {
			setSocialSnapshotOverride(snap);
			if (
				pendingSocialPlatform &&
				snap.accounts.some((acc) => acc.platform === pendingSocialPlatform)
			) {
				setPendingSocialPlatform(null);
			}
		},
	});
	const [openAiCallbackInput, setOpenAiCallbackInput] = useState("");
	const [openAiFlow, setOpenAiFlow] = useState<{
		flowId: string;
		authorizeUrl: string;
	} | null>(null);
	const diagBaselineRef = useRef<EnginesDiagnostics | null | undefined>(
		undefined,
	);
	const [diagOverride, setDiagOverride] = useState<EnginesDiagnostics | null>(
		null,
	);
	const engines = resolveActiveEnginesDiagnostics(
		data?.engines,
		diagOverride,
		diagBaselineRef.current,
	);
	useEffect(() => {
		if (
			diagOverride &&
			data?.engines &&
			resolveActiveEnginesDiagnostics(
				data.engines,
				diagOverride,
				diagBaselineRef.current,
			) === data.engines
		) {
			diagBaselineRef.current = undefined;
			setDiagOverride(null);
		}
	}, [data?.engines, diagOverride]);
	const [deviceFlow, setDeviceFlow] = useState<{
		flowId: string;
		userCode: string;
		verificationUri: string;
	} | null>(null);
	useEffect(() => {
		if (typeof window !== "undefined") {
			setIsEmbedded(window.self !== window.top);
			const params = new URLSearchParams(window.location.search);
			const requestedTab = (params.get("tab") || "").trim().toLowerCase();
			if (requestedTab === "social" || requestedTab === "instagram") {
				setTab("instagram");
			} else if (
				requestedTab === "integrations" ||
				requestedTab === "appearance" ||
				requestedTab === "publishing" ||
				requestedTab === "general"
			) {
				setTab(requestedTab);
			}
		}
	}, []);
	useEffect(() => {
		void refreshAccounts();
	}, [refreshAccounts]);
	const elevenStatus = crmAccounts?.elevenlabs;
	const effectiveElevenModelId = resolveEffectiveElevenLabsModelId(
		elevenModelId,
		elevenStatus?.defaultModelId,
	);
	useEffect(() => {
		if (!elevenStatus) return;
		const prevSyncedVoice = lastSyncedElevenVoiceRef.current;
		setElevenVoiceId(
			(current) =>
				syncElevenLabsModelSelection(
					current,
					prevSyncedVoice,
					elevenStatus.defaultVoiceId,
				).nextSelection,
		);
		lastSyncedElevenVoiceRef.current = syncElevenLabsModelSelection(
			"",
			prevSyncedVoice,
			elevenStatus.defaultVoiceId,
		).nextSyncedServerModel;

		const prevSyncedModel = lastSyncedElevenModelRef.current;
		setElevenModelId(
			(current) =>
				syncElevenLabsModelSelection(
					current,
					prevSyncedModel,
					elevenStatus.defaultModelId,
				).nextSelection,
		);
		lastSyncedElevenModelRef.current = syncElevenLabsModelSelection(
			"",
			prevSyncedModel,
			elevenStatus.defaultModelId,
		).nextSyncedServerModel;
	}, [elevenStatus]);
	useEffect(() => {
		if (tab !== "integrations" || !elevenStatus?.connected) return;
		let cancelled = false;
		setLoadingElevenVoices(true);
		void crmAiPost<ElevenLabsVoicesEnvelope>({
			action: "list_elevenlabs_voices",
		})
			.then((res) => {
				if (cancelled) return;
				const voices = (res.data ?? res).voices ?? [];
				setElevenVoices(voices);
				setElevenVoiceId((current) => {
					if (current && voices.some((v) => v.voiceId === current)) {
						return current;
					}
					if (
						elevenStatus.defaultVoiceId &&
						voices.some((v) => v.voiceId === elevenStatus.defaultVoiceId)
					) {
						return elevenStatus.defaultVoiceId;
					}
					return elevenStatus.defaultVoiceId || voices[0]?.voiceId || "";
				});
			})
			.catch(() => undefined)
			.finally(() => {
				if (!cancelled) setLoadingElevenVoices(false);
			});
		return () => {
			cancelled = true;
		};
	}, [
		tab,
		elevenStatus?.connected,
		elevenStatus?.credentialId,
		elevenStatus?.defaultVoiceId,
	]);
	useEffect(() => {
		if (tab !== "instagram" || socialSnapshotOverride || data?.picsartSocial) {
			return;
		}
		let cancelled = false;
		setSyncingSocial(true);
		void workspaceRequest<PicsartSocialStatusSnapshot>({
			action: "social_accounts",
			force: false,
		})
			.then((res) => {
				if (!cancelled) setSocialSnapshotOverride(res);
			})
			.catch(() => undefined)
			.finally(() => {
				if (!cancelled) setSyncingSocial(false);
			});
		return () => {
			cancelled = true;
		};
	}, [tab, socialSnapshotOverride, data?.picsartSocial]);
	useEffect(() => {
		if (!openAiFlow) return;
		const timer = setInterval(() => {
			void crmAiGet<CrmAiAccountsDiagnostics>(
				`flowId=${encodeURIComponent(openAiFlow.flowId)}`,
			)
				.then((poll) => {
					setCrmAccounts(poll);
					if (poll.flow?.status === "authorized") {
						setOpenAiFlow(null);
						setOpenAiCallbackInput("");
						setNotice(
							`Assinatura ChatGPT conectada e validada${poll.flow.email ? ` (${poll.flow.email})` : ""}!`,
						);
						void refresh();
					} else if (
						poll.flow?.status === "expired" ||
						poll.flow?.status === "failed"
					) {
						setOpenAiFlow(null);
						setError(
							poll.flow.error ||
								"A sessão de login da OpenAI expirou. Clique para iniciar novamente.",
						);
					}
				})
				.catch(() => undefined);
		}, 2500);
		return () => clearInterval(timer);
	}, [openAiFlow, refresh, setCrmAccounts]);
	useEffect(() => {
		if (!deviceFlow) return;
		const timer = setInterval(() => {
			void workspaceRequest<{
				status: "pending" | "authorized" | "expired" | "failed";
				error?: string;
			}>({
				action: "picsart_device_poll",
				flowId: deviceFlow.flowId,
			})
				.then((poll) => {
					if (poll.status === "authorized") {
						setDeviceFlow(null);
						setDiagOverride(null);
						setNotice("Conta Picsart conectada e autenticada com sucesso!");
						void refresh();
					} else if (poll.status === "expired" || poll.status === "failed") {
						setDeviceFlow(null);
						setError(
							poll.error || "O login da Picsart expirou. Tente novamente.",
						);
					}
				})
				.catch(() => undefined);
		}, 2500);
		return () => clearInterval(timer);
	}, [deviceFlow, refresh]);
	async function run(action: () => Promise<void>) {
		if (busy) return;
		setBusy(true);
		setNotice("");
		setError("");
		try {
			await action();
			await refresh();
		} catch (e) {
			setError(e instanceof Error ? e.message : "Falha na configuração.");
		} finally {
			setBusy(false);
		}
	}
	async function checkEngines() {
		setCheckingEngines(true);
		setEnginesError("");
		try {
			const [diagnostics, accounts] = await Promise.allSettled([
				workspaceRequest<EnginesDiagnostics>({ action: "engines_status" }),
				refreshAccounts(),
			]);
			if (diagnostics.status === "rejected") {
				throw new Error(
					"Não foi possível verificar as conexões. Tente novamente.",
				);
			}
			diagBaselineRef.current = data?.engines ?? null;
			setDiagOverride(diagnostics.value);
			setNotice(
				accounts.status === "fulfilled" && accounts.value !== null
					? "Conexões verificadas. Confira o resultado de cada cartão."
					: "Conexões do Hermes verificadas. A conta do editor nativo não pôde ser atualizada.",
			);
		} catch (failure) {
			setEnginesError(
				"Não foi possível verificar as conexões. Tente novamente.",
			);
			throw failure;
		} finally {
			setCheckingEngines(false);
		}
	}
	async function startPicsartLogin() {
		const flow = await workspaceRequest<{
			flowId: string;
			userCode: string;
			verificationUri: string;
		}>({
			action: "picsart_device_start",
			appOrigin:
				typeof window !== "undefined" ? window.location.origin : undefined,
		});
		setDeviceFlow(flow);
		if (typeof window !== "undefined" && flow.verificationUri) {
			window.open(
				flow.verificationUri,
				"picsart_oauth_login",
				"width=560,height=720",
			);
		}
	}
	async function startOpenAiOauth() {
		const started = await crmAiPost<{
			flowId: string;
			authorizeUrl: string;
		}>({
			action: "openai_oauth_start",
		});
		setOpenAiFlow(started);
		setOpenAiCallbackInput("");
		if (typeof window !== "undefined" && started.authorizeUrl) {
			window.open(
				started.authorizeUrl,
				"openai_siwc_login",
				"width=560,height=740",
			);
		}
	}
	async function completeOpenAiOauthManual() {
		if (!openAiFlow || !openAiCallbackInput.trim()) return;
		const res = await crmAiPost<{
			email?: string;
			accounts: CrmAiAccountsDiagnostics;
		}>({
			action: "openai_oauth_complete",
			flowId: openAiFlow.flowId,
			callbackUrl: openAiCallbackInput.trim(),
		});
		setCrmAccounts(res.accounts);
		setOpenAiFlow(null);
		setOpenAiCallbackInput("");
		setNotice(
			`Assinatura ChatGPT conectada e validada${res.email ? ` (${res.email})` : ""}!`,
		);
	}
	async function saveProviderKeyLive({
		provider,
		apiKey,
	}: {
		provider: "openai" | "anthropic";
		apiKey: string;
	}) {
		const res = await crmAiPost<{
			modelsCount: number;
			testedModel: string;
			latencyMs: number;
			accounts: CrmAiAccountsDiagnostics;
		}>({
			action: "save_provider_key",
			provider,
			apiKey,
		});
		setCrmAccounts(res.accounts);
		if (provider === "openai") setOpenAiKeyInput("");
		else setClaudeKeyInput("");
		if (provider === "anthropic") {
			const savedSettings = await workspaceRequest<SharedSettings>({
				action: "settings",
				settings: {
					autoConnect: true,
					allowEdits: true,
					localVpsProvider: "claude",
				},
			});
			setDraft(savedSettings);
		}
		const nome = provider === "anthropic" ? "Claude (Anthropic)" : "OpenAI";
		setNotice(
			`${nome} conectado e provado ao vivo em ${res.latencyMs} ms (modelo testado: ${res.testedModel} · ${res.modelsCount} modelos liberados).`,
		);
	}
	async function testProviderLive(
		provider: "openai" | "claude",
		authKind?: OpenAiEditorAuthKind,
	) {
		const res = await crmAiPost<{
			latencyMs: number;
			modelTested: string;
			modelsCount: number;
			accountLabel: string;
		}>({
			action: "test_live",
			provider,
			...(provider === "openai" && authKind ? { authKind } : {}),
		});
		await refreshAccounts();
		const nome = provider === "claude" ? "Claude (Anthropic)" : "OpenAI";
		setNotice(
			`Conexão real ${nome} confirmada em ${res.latencyMs} ms · Conta: ${res.accountLabel} · Modelo respondido: ${res.modelTested}.`,
		);
	}
	async function saveOpenAiEditorSettings(input: {
		authKind: OpenAiEditorAuthKind;
		model: string;
	}) {
		const result = await crmAiPost<{
			saved: true;
			accounts: CrmAiAccountsDiagnostics;
		}>({ action: "save_openai_editor_settings", ...input });
		setCrmAccounts(result.accounts);
		setNotice(
			"Escolha OpenAI salva para os próximos trabalhos com OpenAI no editor nativo.",
		);
	}
	async function refreshOpenAiEditorModels(authKind: OpenAiEditorAuthKind) {
		const result = await crmAiPost<{ accounts: CrmAiAccountsDiagnostics }>({
			action: "refresh_openai_editor_models",
			authKind,
		});
		setCrmAccounts(result.accounts);
		setNotice(
			"Catálogo de modelos desta conexão atualizado. A escolha salva foi preservada.",
		);
	}
	async function disconnectProvider({
		provider,
		credentialId,
	}: {
		provider: "openai-assinatura" | "openai" | "anthropic";
		credentialId?: string | null;
	}) {
		const res = await crmAiPost<{ accounts: CrmAiAccountsDiagnostics }>({
			action: "disconnect_provider",
			provider,
			...(credentialId ? { credentialId } : {}),
		});
		setCrmAccounts(res.accounts);
		setNotice("Conta desconectada com segurança desta empresa.");
	}
	const selectedElevenVoice = elevenVoices.find(
		(voice) => voice.voiceId === elevenVoiceId,
	);
	async function reloadElevenLabsVoices() {
		setLoadingElevenVoices(true);
		try {
			const res = await crmAiPost<ElevenLabsVoicesEnvelope>({
				action: "list_elevenlabs_voices",
			});
			const voices = (res.data ?? res).voices ?? [];
			setElevenVoices(voices);
			setElevenVoiceId((current) => {
				if (current && voices.some((v) => v.voiceId === current)) {
					return current;
				}
				if (
					elevenStatus?.defaultVoiceId &&
					voices.some((v) => v.voiceId === elevenStatus.defaultVoiceId)
				) {
					return elevenStatus.defaultVoiceId;
				}
				return elevenStatus?.defaultVoiceId || voices[0]?.voiceId || "";
			});
			setNotice(
				`${voices.length} voz${voices.length === 1 ? "" : "es"} atualizada${voices.length === 1 ? "" : "s"} da ElevenLabs.`,
			);
		} finally {
			setLoadingElevenVoices(false);
		}
	}
	async function saveElevenLabsKeyLive() {
		const res = await crmAiPost<{
			accounts?: CrmAiAccountsDiagnostics;
			voices?: ElevenLabsVoiceOption[];
			voicesCount?: number;
			defaultVoiceId?: string | null;
			defaultVoiceName?: string | null;
		}>({
			action: "save_elevenlabs_key",
			apiKey: elevenKeyInput.trim(),
		});
		setElevenKeyInput("");
		if (res.accounts) {
			setCrmAccounts(res.accounts);
		} else {
			await refreshAccounts();
		}
		if (Array.isArray(res.voices) && res.voices.length > 0) {
			setElevenVoices(res.voices);
			setElevenVoiceId(
				res.defaultVoiceId || res.voices[0]?.voiceId || elevenVoiceId,
			);
		} else {
			await reloadElevenLabsVoices().catch(() => undefined);
		}
		setNotice("ElevenLabs conectada e validada ao vivo com sucesso!");
	}
	async function saveElevenLabsVoiceDefault({
		voiceId,
		voiceName,
		modelId,
	}: {
		voiceId?: string;
		voiceName?: string;
		modelId?: string;
	}) {
		const targetVoiceId =
			(voiceId ?? "").trim() || elevenStatus?.defaultVoiceId?.trim() || "";
		const explicitModel = modelId?.trim() || "";
		if ((!targetVoiceId && !explicitModel) || readOnlyCreds) return;
		const resolvedName =
			voiceName?.trim() ||
			(targetVoiceId
				? elevenVoices.find((v) => v.voiceId === targetVoiceId)?.name
				: "") ||
			elevenStatus?.defaultVoiceName ||
			"";
		if (targetVoiceId) setElevenVoiceId(targetVoiceId);
		if (explicitModel) setElevenModelId(explicitModel);
		const payload = buildElevenLabsSettingsSavePayload({
			voiceId: targetVoiceId || undefined,
			voiceName: resolvedName || undefined,
			explicitModelId: explicitModel || undefined,
			selectedModelId: elevenModelId,
			persistedModelId: elevenStatus?.defaultModelId,
		});
		setSavingVoiceDefault(true);
		setError("");
		try {
			const res = await crmAiPost<{
				accounts?: CrmAiAccountsDiagnostics;
				status?: CrmAiAccountsDiagnostics["elevenlabs"];
			}>(payload);
			if (res.accounts) {
				setCrmAccounts(res.accounts);
			} else if (res.status) {
				const latestAccounts =
					useCrmAiAccounts.getState().accounts ?? crmAccounts;
				if (latestAccounts) {
					setCrmAccounts({ ...latestAccounts, elevenlabs: res.status });
				}
				void refreshAccounts();
			} else {
				await refreshAccounts();
			}
			setNotice(
				explicitModel
					? "Preferências de voz da ElevenLabs salvas."
					: `Voz padrão da empresa salva${resolvedName ? `: ${resolvedName}` : ""}.`,
			);
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Não foi possível salvar a voz padrão da ElevenLabs.",
			);
		} finally {
			setSavingVoiceDefault(false);
		}
	}
	async function disconnectElevenLabs() {
		const res = await crmAiPost<{
			accounts?: CrmAiAccountsDiagnostics;
		}>({
			action: "disconnect_elevenlabs",
			...(elevenStatus?.credentialId
				? { credentialId: elevenStatus.credentialId }
				: {}),
		});
		setElevenVoices([]);
		setElevenVoiceId("");
		setElevenModelId("");
		lastSyncedElevenModelRef.current = null;
		lastSyncedElevenVoiceRef.current = null;
		if (res.accounts) {
			setCrmAccounts(res.accounts);
		} else {
			await refreshAccounts();
		}
		setNotice("Conta ElevenLabs desconectada com segurança desta empresa.");
	}
	async function syncSocialAccounts(silent = false) {
		setSyncingSocial(true);
		if (!silent) {
			setError("");
			setNotice("");
		}
		try {
			const raw = await workspaceRequest<unknown>({
				action: "social_accounts",
				force: true,
			});
			const normalized = normalizeSocialSnapshot(raw);
			if (normalized) {
				setSocialSnapshotOverride(normalized);
			}
			await refresh();
			if (
				pendingSocialPlatform &&
				normalized?.accounts.some(
					(acc) => acc.platform === pendingSocialPlatform,
				)
			) {
				setPendingSocialPlatform(null);
			}
			if (!silent) {
				const count = normalized?.accounts.length ?? 0;
				setNotice(
					count > 0
						? `Redes sincronizadas: ${count} conta${count === 1 ? "" : "s"} pronta${count === 1 ? "" : "s"} para publicação.`
						: "Sincronização concluída. Conecte uma rede abaixo para publicar.",
				);
			}
		} catch (err) {
			if (!silent) {
				setError(
					err instanceof Error
						? err.message
						: "Não foi possível sincronizar as contas de redes sociais.",
				);
			}
		} finally {
			setSyncingSocial(false);
		}
	}
	async function connectSocialPlatform(
		platform: PicsartSocialPlatform,
		provider: SocialProviderKind = "picsart",
	) {
		setConnectingSocialPlatform(`${provider}:${platform}`);
		setError("");
		setNotice("");
		try {
			const res = await workspaceRequest<{
				ok: boolean;
				platform?: string;
				authUrl: string | null;
				alreadyConnected?: boolean;
				message?: string;
			}>({
				action: "social_connect_link",
				platform,
				provider,
			});
			if (res.alreadyConnected) {
				await syncSocialAccounts(true);
				setPendingSocialPlatform(null);
				setNotice(res.message || "Esta plataforma já está conectada!");
				return;
			}
			if (res.authUrl && typeof window !== "undefined") {
				window.open(res.authUrl, "_blank", "noopener,noreferrer");
				setPendingSocialPlatform(platform);
				startOAuthWatching(platform);
				setNotice(
					"Janela de autorização aberta! Conclua o login na guia externa — sua conta aparecerá conectada automaticamente assim que você voltar ao Estúdio.",
				);
				return;
			}
			throw new Error(
				res.message ||
					"Não foi possível gerar o link de autorização desta rede social.",
			);
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Não foi possível iniciar a conexão com a rede social.",
			);
		} finally {
			setConnectingSocialPlatform(null);
		}
	}
	async function disconnectSocialAccount(
		socialAccountId: string,
		label: string,
	) {
		setDisconnectingSocialId(socialAccountId);
		setError("");
		setNotice("");
		try {
			const res = await workspaceRequest<unknown>({
				action: "social_disconnect",
				accountId: socialAccountId,
			});
			const normalized = normalizeSocialSnapshot(res);
			if (normalized) setSocialSnapshotOverride(normalized);
			await refresh();
			setNotice(`Conta ${label} desconectada com sucesso.`);
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Não foi possível desconectar a conta social.",
			);
		} finally {
			setDisconnectingSocialId(null);
		}
	}
	async function save() {
		if (!draft) return;
		const effectivePostingSlots =
			postingSlotsInput !== null
				? postingSlotsInput
						.split(",")
						.map((s) => s.trim())
						.filter(Boolean)
				: draft.postingSlots;
		const keys: Array<keyof SharedSettings> = [
			"allowEdits",
			"shareFramesWithAgents",
			"autoConnect",
			"schedulerEnabled",
			"timeZone",
			"dailyLimit",
			"postingSlots",
			"exportFolder",
			"apiVersion",
			"defaultEditEngine",
			"localVpsAutoDispatch",
			"localVpsProvider",
			"hermesEnabled",
			"hermesEndpointUrl",
			"hermesCommand",
			"hermesModel",
			"picsartMcpUrl",
			"picsartMaxCreditsPerVideo",
		];
		const settings = Object.fromEntries(
			keys
				.filter((key) => draft[key] !== undefined)
				.map((key) => [
					key,
					key === "postingSlots" ? effectivePostingSlots : draft[key],
				]),
		);
		if (picsartToken.trim() || hermesKey.trim()) {
			await workspaceRequest({
				action: "save_engine_secrets",
				secrets: {
					...(picsartToken.trim()
						? { picsartAuthToken: picsartToken.trim() }
						: {}),
					...(hermesKey.trim() ? { hermesApiKey: hermesKey.trim() } : {}),
				},
			});
			setPicsartToken("");
			setHermesKey("");
		}
		const saved = await workspaceRequest<SharedSettings>({
			action: "settings",
			settings: {
				...settings,
				...(cloudflaredPath ? { cloudflaredPath } : {}),
			},
		});
		setCloudflaredPath("");
		setPostingSlotsInput(null);
		setDraft(saved);
		setDiagOverride(null);
		setEnginesError("");
		setNotice("Configuração salva para todos os projetos.");
	}
	async function activateMcp(target: "claude" | "codex" | "both") {
		const res = await workspaceRequest<{
			activated: boolean;
			target: string;
			updatedFiles: string[];
			settings: SharedSettings;
			diagnostics: EnginesDiagnostics["localVps"];
		}>({
			action: "activate_mcp_client",
			target,
			appOrigin:
				typeof window !== "undefined" ? window.location.origin : undefined,
		});
		setDraft(res.settings);
		setDiagOverride((prev) =>
			prev
				? { ...prev, localVps: res.diagnostics }
				: data?.engines
					? { ...data.engines, localVps: res.diagnostics }
					: null,
		);
		const nome =
			target === "claude"
				? "Claude Desktop / CLI"
				: target === "codex"
					? "Codex CLI"
					: "Claude e Codex locais";
		setNotice(
			`Ponte MCP local gravada para ${nome}. Atenção: isso apenas expõe as ferramentas locais; a autenticação real das contas fica nos cartões de OpenAI e Claude.`,
		);
	}
	async function copyMcp(client: "claude" | "codex") {
		const value = await workspaceRequest<{
			token: string;
			nodePath: string;
			scriptPath: string;
			orgId?: string;
		}>({ action: "mcp_config" });
		const text = buildMcpConfig({
			client,
			value: {
				...value,
				nodePath: "node",
				scriptPath: "./estudio/scripts/opencut-mcp.mjs",
			},
			url: window.location.origin,
		});
		try {
			await navigator.clipboard.writeText(text);
			setNotice("Configuração copiada. Contém um token privado: não publique.");
		} catch {
			setConfig(text);
			setNotice("Copie a configuração abaixo. Ela contém um token privado.");
		}
	}
	async function saveAppearance() {
		if (!draft) return;
		const saved = await workspaceRequest<SharedSettings>({
			action: "settings",
			settings: { appearance: draft.appearance },
		});
		setDraft(saved);
		setNotice("A aparência foi salva para todos os projetos.");
	}
	async function updateBrandAsset({
		kind,
		file,
	}: {
		kind: "logoLight" | "logoDark" | "appIcon";
		file: File | null;
	}) {
		if (file && file.size > 2 * 1024 * 1024)
			throw new Error("A imagem deve ter no máximo 2 MB.");
		const response = await fetch(
			estudioPath(`/api/workspace/branding?kind=${encodeURIComponent(kind)}`),
			{
				method: file ? "POST" : "DELETE",
				headers: {
					"x-opencut-client": "integrations",
					...(file ? { "Content-Type": file.type } : {}),
				},
				...(file ? { body: file } : {}),
			},
		);
		if (!response.ok) throw new Error("Falha ao atualizar a marca.");
		await response.json();
		await refresh();
		const current = useWorkspace.getState().data?.settings;
		if (current) setDraft(current);
		setNotice(
			file ? "Imagem atualizada para todos os projetos." : "Imagem removida.",
		);
	}
	if (!data || !draft)
		return (
			<div className="ops-card" role="status">
				Carregando configurações…
			</div>
		);
	const socialStatus = readWorkspaceSocialSnapshot(
		data,
		socialSnapshotOverride ?? latestOAuthSnapshot ?? undefined,
	);
	const picsartSocialConnected = Boolean(
		socialStatus.picsartConnected ||
		engines?.hermesPicsart.picsart.status === "connected" ||
		data.settings.hasPicsartAuth,
	);
	const extraCrmSocialAccounts = socialStatus.accounts.filter(
		(acc) => !SOCIAL_PLATFORMS_CATALOG.some((plat) => plat.id === acc.platform),
	);
	return (
		<div className="operations">
			<div
				className="ops-tabs"
				role="tablist"
				aria-label="Seções de configurações"
			>
				{[
					["appearance", "Aparência"],
					["integrations", "Integrações"],
					["instagram", "Redes Sociais"],
					["publishing", "Publicação"],
					["general", "Geral"],
				].map(([id, label]) => (
					<button
						type="button"
						role="tab"
						aria-selected={tab === id}
						key={id}
						onClick={() => {
							setTab(id);
							setError("");
							setNotice("");
						}}
						className={tab === id ? "active" : ""}
					>
						{label}
					</button>
				))}
			</div>
			{error && (
				<div className="ops-alert" role="alert">
					{error}
				</div>
			)}
			{notice && (
				<div className="ops-success" role="status">
					{notice}
				</div>
			)}
			{tab === "appearance" && (
				<AppearanceSettingsPanel
					value={draft.appearance}
					busy={busy}
					onChange={(appearance) => setDraft({ ...draft, appearance })}
					onSave={() => void run(saveAppearance)}
					onAsset={(change) => void run(() => updateBrandAsset(change))}
				/>
			)}
			{tab === "integrations" && (
				<div className="ops-grid two">
					<section className="ops-card" style={{ gridColumn: "1 / -1" }}>
						<div className="ops-row between wrap" style={{ gap: 12 }}>
							<h2 className="ops-row">
								<Sparkles size={20} /> Conexões do Estúdio
							</h2>
							<button
								type="button"
								className="ops-button primary"
								disabled={busy || checkingEngines}
								onClick={() => void run(checkEngines)}
							>
								<RefreshCw size={14} />{" "}
								{checkingEngines ? "Verificando…" : "Verificar conexões"}
							</button>
						</div>
						<p>
							A OpenAI fornece o modelo, o Hermes coordena os pedidos e o
							Picsart entrega as ferramentas de mídia por MCP. Cada conexão é
							verificada no Hermes vinculado a este Estúdio.
						</p>
						<HermesConnectionCards
							diagnostics={engines?.hermesPicsart}
							checking={checkingEngines}
							error={enginesError}
						/>
						<details className="ops-item" style={{ marginTop: 16 }}>
 <summary>OpenAI do Hermes · assinatura ou API paga</summary>
 <p>Configura somente o Hermes deste Estúdio. A API usa cobrança separada e não retorna automaticamente à assinatura em caso de falha.</p>
 <label className="ops-field">Modalidade desejada<select value={hermesOpenAIMode} onChange={e => setHermesOpenAIMode(e.target.value)}><option value="api">API paga</option><option value="subscription">Assinatura ChatGPT já conectada</option></select></label>
 <label className="ops-field">Modelo do Hermes<input value={hermesOpenAIModel} onChange={e => setHermesOpenAIModel(e.target.value)} placeholder="gpt-6-astra" /></label>
 {hermesOpenAIMode === "api" && <label className="ops-field">Chave OpenAI para o Hermes<input type="password" autoComplete="new-password" value={hermesOpenAIKey} onChange={e => setHermesOpenAIKey(e.target.value)} placeholder="Nova chave; vazio mantém a já guardada no Hermes" /></label>}
 <button className="ops-button primary" disabled={busy} onClick={() => void run(async () => { await workspaceRequest({action: "hermes_openai_configure", input: {mode: hermesOpenAIMode, model: hermesOpenAIModel.trim(), ...(hermesOpenAIKey.trim() ? {apiKey: hermesOpenAIKey.trim()} : {})}}); setHermesOpenAIKey(""); await checkEngines(); })}>Validar e salvar OpenAI do Hermes</button>
 </details>
 {engines?.hermesPicsart.bindingStatus === "unconfigured" && (
							<div className="ops-alert" role="status">
								O vínculo deste Estúdio com o Hermes ainda não foi confirmado.
								Use “Verificar conexões” para conferir a configuração do
								servidor.
							</div>
						)}
						<div className="ops-grid two">
							<label className="ops-field">
								Motor ao abrir “Novo conteúdo”
								<select
									value={draft.defaultEditEngine ?? "local_vps"}
									onChange={(e) =>
										setDraft({
											...draft,
											defaultEditEngine:
												e.target.value === "hermes_picsart"
													? "hermes_picsart"
													: "local_vps",
										})
									}
								>
									<option value="hermes_picsart">
										Hermes + Picsart por MCP
									</option>
									<option value="local_vps">
										Editor nativo · Claude ou OpenAI
									</option>
								</select>
							</label>
							{draft.defaultEditEngine !== "hermes_picsart" && (
								<label className="ops-field">
									Conta do editor nativo
									<select
										value={draft.localVpsProvider ?? "claude"}
										onChange={(e) =>
											setDraft({
												...draft,
												localVpsProvider:
													e.target.value === "openai" ? "openai" : "claude",
											})
										}
									>
										<option value="claude">Claude</option>
										<option value="openai">OpenAI · Codex</option>
									</select>
									<small>
										As contas deste modo são configuradas nos cartões abaixo.
									</small>
								</label>
							)}
						</div>
						<details className="ops-item" style={{ marginTop: 16 }}>
							<summary style={{ cursor: "pointer", fontWeight: 650 }}>
								Configurações avançadas e acesso alternativo
							</summary>
							<p>
								O MCP já conectado ao Hermes é conferido nos cartões acima. Use
								estes campos somente para uma integração que exija configuração
								própria no Estúdio.
							</p>
							<div className="ops-grid two">
								<label className="ops-field">
									Endereço de um serviço Hermes alternativo
									<input
										placeholder="https://seu-servico-hermes"
										value={draft.hermesEndpointUrl ?? ""}
										onChange={(e) =>
											setDraft({ ...draft, hermesEndpointUrl: e.target.value })
										}
									/>
									<small>
										Opcional. O vínculo com o Hermes na VPS é administrado no
										servidor.
									</small>
								</label>
								<label className="ops-field">
									Orientação de créditos Picsart por vídeo
									<input
										type="number"
										min="0"
										max="5000"
										value={draft.picsartMaxCreditsPerVideo ?? 0}
										onChange={(e) =>
											setDraft({
												...draft,
												picsartMaxCreditsPerVideo: Math.max(
													0,
													Number(e.target.value) || 0,
												),
											})
										}
									/>
									<small>
										Enviada no pedido ao Hermes. O uso depende das ferramentas
										solicitadas.
									</small>
								</label>
								<label className="ops-field">
									Token Picsart para integração própria
									<input
										type="password"
										autoComplete="new-password"
										placeholder={
											draft.hasPicsartAuth
												? "Token guardado no cofre"
												: "Opcional"
										}
										value={picsartToken}
										onChange={(e) => setPicsartToken(e.target.value)}
									/>
								</label>
								<label className="ops-field">
									Chave do serviço Hermes alternativo
									<input
										type="password"
										autoComplete="new-password"
										placeholder={
											draft.hasHermesApiKey
												? "Chave guardada no cofre"
												: "Opcional"
										}
										value={hermesKey}
										onChange={(e) => setHermesKey(e.target.value)}
									/>
								</label>
							</div>
							<button
								type="button"
								className="ops-button small"
								disabled={busy}
								onClick={() => void run(startPicsartLogin)}
							>
								<ExternalLink size={14} /> Autorizar Picsart neste Estúdio
							</button>
							{deviceFlow && (
								<div className="ops-alert" role="status">
									<strong>Conclua a autorização da Picsart:</strong>{" "}
									<a
										href={deviceFlow.verificationUri}
										target="_blank"
										rel="noreferrer"
										style={{ textDecoration: "underline" }}
									>
										Abrir página da Picsart <ExternalLink size={13} />
									</a>
									{deviceFlow.userCode && (
										<>
											{" "}
											· Código: <code>{deviceFlow.userCode}</code>
										</>
									)}
									<p>Aguardando a confirmação da conta.</p>
								</div>
							)}
							{draft.defaultEditEngine !== "hermes_picsart" && (
								<label className="ops-check" style={{ marginTop: 14 }}>
									<input
										type="checkbox"
										checked={draft.localVpsAutoDispatch !== false}
										onChange={(e) =>
											setDraft({
												...draft,
												localVpsAutoDispatch: e.target.checked,
											})
										}
									/>
									<span>
										Iniciar Claude ou Codex automaticamente ao entrar na fila do
										editor nativo
									</span>
								</label>
							)}
						</details>
						<div className="ops-row wrap" style={{ marginTop: 16 }}>
							<button
								type="button"
								className="ops-button"
								disabled={busy}
								onClick={() => void run(save)}
							>
								Salvar preferências
							</button>
						</div>
					</section>
					{readOnlyCreds && (
						<div
							className="ops-alert"
							role="status"
							style={{ gridColumn: "1 / -1" }}
						>
							Apenas administradores da empresa podem alterar credenciais de IA.
						</div>
					)}
					<OpenAiEditorSettingsCard
						status={crmAccounts?.openai}
						loading={loadingCrmAccounts}
						loadError={crmAccountsError}
						busy={busy}
						readOnly={readOnlyCreds}
						apiKey={openAiKeyInput}
						onApiKeyChange={setOpenAiKeyInput}
						onConnectSubscription={() => void run(startOpenAiOauth)}
						onSaveApiKey={() =>
							void run(() =>
								saveProviderKeyLive({
									provider: "openai",
									apiKey: openAiKeyInput,
								}),
							)
						}
						onDisconnect={(authKind, credentialId) =>
							void run(() =>
								disconnectProvider({
									provider:
										authKind === "subscription"
											? "openai-assinatura"
											: "openai",
									credentialId,
								}),
							)
						}
						onTestConnection={(authKind) =>
							void run(() => testProviderLive("openai", authKind))
						}
						onRefreshModels={(authKind) =>
							void run(() => refreshOpenAiEditorModels(authKind))
						}
						onSaveSelection={(input) =>
							void run(() => saveOpenAiEditorSettings(input))
						}
					>
						{openAiFlow && !readOnlyCreds && (
							<div className="ops-alert" style={{ marginTop: 12 }}>
								<strong>Autorize sua conta na janela da OpenAI:</strong>{" "}
								<a
									href={openAiFlow.authorizeUrl}
									target="_blank"
									rel="noreferrer"
									style={{ textDecoration: "underline" }}
								>
									Reabrir página oficial da OpenAI <ExternalLink size={13} />
								</a>
								<p style={{ marginTop: 6, marginBottom: 8, fontSize: 12 }}>
									Neste computador a confirmação volta sozinha. Se estiver
									acessando uma VPS remota e o navegador cair em{" "}
									<code>127.0.0.1:1455</code>, copie o endereço inteiro da barra
									do navegador e cole abaixo:
								</p>
								<div className="ops-row wrap">
									<input
										placeholder="http://127.0.0.1:1455/auth/callback?code=..."
										value={openAiCallbackInput}
										disabled={readOnlyCreds}
										onChange={(e) => setOpenAiCallbackInput(e.target.value)}
										style={{ flex: 1, minWidth: 220 }}
									/>
									<button
										type="button"
										className="ops-button primary small"
										disabled={
											busy || readOnlyCreds || !openAiCallbackInput.trim()
										}
										onClick={() => void run(completeOpenAiOauthManual)}
									>
										Confirmar login
									</button>
								</div>
							</div>
						)}
					</OpenAiEditorSettingsCard>
					<section className="ops-card">
						<div className="ops-row between wrap">
							<h2 className="ops-row">
								<Sparkles size={20} /> Claude · Editor nativo
							</h2>
							<span
								className={
									"ops-badge " +
									(crmAccounts?.claude.connected ? "connected" : "queued")
								}
							>
								{crmAccounts?.claude.connected ? "Conectada" : "Desconectada"}
							</span>
						</div>
						<p>
							Valida sua credencial diretamente em{" "}
							<code>api.anthropic.com</code> com geração real de teste antes de
							marcar como conectada. Sem credencial aprovada, permanece{" "}
							<strong>Desconectada</strong>.
						</p>
						<div className="ops-item" style={{ marginBottom: 12 }}>
							{crmAccounts?.claude.connected ? (
								<>
									<strong>{crmAccounts.claude.accountLabel}</strong>
									<p className="ops-muted">
										Cofre criptografado ({crmAccounts.claude.modelsCount}{" "}
										modelos liberados)
										{crmAccounts.claude.preferredModel
											? ` · Modelo editorial: ${crmAccounts.claude.preferredModel}`
											: ""}
									</p>
								</>
							) : (
								<>
									<strong>Nenhuma credencial Claude ativa nesta empresa</strong>
									<p className="ops-muted">
										{crmAccounts?.claude.lastError
											? `Última recusa: ${crmAccounts.claude.lastError}`
											: "Cole sua chave oficial da Anthropic abaixo para validar ao vivo e habilitar o Claude na VPS."}
									</p>
								</>
							)}
						</div>
						<label className="ops-field">
							Chave / Credencial oficial Anthropic (<code>sk-ant-...</code>)
							<div className="ops-row wrap" style={{ marginTop: 6 }}>
								<input
									type="password"
									autoComplete="new-password"
									placeholder="sk-ant-api03-..."
									value={claudeKeyInput}
									disabled={readOnlyCreds}
									onChange={(e) => setClaudeKeyInput(e.target.value)}
									style={{ flex: 1, minWidth: 200 }}
								/>
								<button
									type="button"
									className="ops-button primary"
									disabled={
										busy || readOnlyCreds || claudeKeyInput.trim().length < 16
									}
									onClick={() =>
										void run(() =>
											saveProviderKeyLive({
												provider: "anthropic",
												apiKey: claudeKeyInput,
											}),
										)
									}
								>
									<Zap size={14} /> Validar ao vivo e conectar
								</button>
							</div>
						</label>
						{crmAccounts?.claude.connected && (
							<div className="ops-row wrap" style={{ marginTop: 12 }}>
								<button
									type="button"
									className="ops-button"
									disabled={busy}
									onClick={() => void run(() => testProviderLive("claude"))}
								>
									<CheckCircle2 size={14} /> Testar conexão ao vivo
								</button>
								<button
									type="button"
									className="ops-button small"
									disabled={busy || readOnlyCreds}
									onClick={() =>
										void run(() =>
											disconnectProvider({
												provider: "anthropic",
												credentialId: crmAccounts.claude.credentialId,
											}),
										)
									}
								>
									Desconectar
								</button>
							</div>
						)}
						<p className="ops-muted" style={{ marginTop: 14 }}>
							A transcrição de fala roda localmente no navegador (Whisper local,
							sem cobrança por minuto).
						</p>
					</section>
					<section className="ops-card" style={{ gridColumn: "1 / -1" }}>
						<div className="ops-row between wrap" style={{ gap: 10 }}>
							<h2 className="ops-row">
								<Volume2 size={20} /> ElevenLabs · Voz e Locução IA
							</h2>
							<div className="ops-row wrap" style={{ gap: 8 }}>
								{elevenStatus?.connected &&
									elevenStatus.source === "hermes_maton" && (
										<span className="ops-badge connected">
											Conectada via Hermes · Maton
										</span>
									)}
								<span
									className={
										"ops-badge " +
										(elevenStatus?.connected ? "connected" : "queued")
									}
								>
									{elevenStatus?.connected
										? [
												elevenStatus.source === "hermes_maton"
													? `${elevenVoices.length || elevenStatus.voicesCount || 0} vozes`
													: "Conectada",
												elevenStatus.last4 ? `••••${elevenStatus.last4}` : "",
												selectedElevenVoice?.name ||
													elevenStatus.defaultVoiceName ||
													"",
											]
												.filter(Boolean)
												.join(" · ")
										: "Desconectada"}
								</span>
							</div>
						</div>
						<p>
							Gera narração e locução em português realista nos seus vídeos —
							funciona tanto na edição local na timeline quanto no Hermes +
							Picsart na VPS.
						</p>
						<div className="ops-item" style={{ marginBottom: 12 }}>
							{elevenStatus?.connected ? (
								<>
									<strong>
										{elevenStatus.accountLabel ||
											(elevenStatus.source === "hermes_maton"
												? "Conta ElevenLabs conectada via Hermes · Maton"
												: "Conta ElevenLabs validada")}
										{elevenStatus.last4 ? ` · ••••${elevenStatus.last4}` : ""}
									</strong>
									<p className="ops-muted">
										{[
											elevenStatus.tier
												? elevenStatus.tier.charAt(0).toUpperCase() +
													elevenStatus.tier.slice(1)
												: "",
											typeof elevenStatus.characterCount === "number" &&
											typeof elevenStatus.characterLimit === "number"
												? `${elevenStatus.characterCount.toLocaleString("pt-BR")} / ${elevenStatus.characterLimit.toLocaleString("pt-BR")} caracteres`
												: "",
											`${elevenVoices.length || elevenStatus.voicesCount || 0} vozes disponíveis`,
											selectedElevenVoice?.name || elevenStatus.defaultVoiceName
												? `Voz padrão: ${selectedElevenVoice?.name || elevenStatus.defaultVoiceName}`
												: "",
											savingVoiceDefault ? "Salvando preferência…" : "",
										]
											.filter(Boolean)
											.join(" · ")}
									</p>
								</>
							) : (
								<>
									<strong>
										Nenhuma chave ElevenLabs conectada nesta empresa
									</strong>
									<p className="ops-muted">
										{elevenStatus?.lastError
											? `Última recusa: ${elevenStatus.lastError}`
											: "Cole sua chave oficial da ElevenLabs abaixo para validar ao vivo e liberar locução em português."}
									</p>
								</>
							)}
						</div>

						{elevenStatus?.billingWarning && (
							<div
								role="status"
								style={{
									padding: "12px 15px",
									borderRadius: 11,
									border: "1px solid rgba(245, 158, 11, 0.48)",
									background: "rgba(245, 158, 11, 0.11)",
									color: "#fde68a",
									fontSize: 12,
									marginBottom: 14,
								}}
							>
								<strong style={{ display: "block", marginBottom: 3 }}>
									Aviso de faturamento / cota da ElevenLabs
								</strong>
								<span>{elevenStatus.billingWarning}</span>
							</div>
						)}

						{elevenStatus?.connected ? (
							<>
								<div
									className="ops-row between wrap"
									style={{ gap: 10, marginBottom: 10 }}
								>
									<div>
										<strong style={{ fontSize: 13 }}>
											Escolha a voz padrão da empresa
										</strong>
										<small
											className="ops-muted"
											style={{ display: "block", marginTop: 2 }}
										>
											Clique em qualquer cartão para salvar como padrão em 1
											clique, ou toque em ▶ Ouvir para testar a voz.
										</small>
									</div>
									<div className="ops-row wrap" style={{ gap: 8 }}>
										<select
											aria-label="Modelo padrão de voz da ElevenLabs"
											value={effectiveElevenModelId}
											disabled={busy || readOnlyCreds || savingVoiceDefault}
											onChange={(e) => {
												const nextModel = e.target.value;
												setElevenModelId(nextModel);
												void saveElevenLabsVoiceDefault({
													voiceId:
														elevenVoiceId || elevenStatus.defaultVoiceId || "",
													voiceName:
														selectedElevenVoice?.name ||
														elevenStatus.defaultVoiceName ||
														undefined,
													modelId: nextModel,
												});
											}}
											style={{ padding: "7px 10px", fontSize: 12 }}
										>
											{ELEVENLABS_MODELS.map((model) => (
												<option key={model.id} value={model.id}>
													{model.label}
												</option>
											))}
											{!ELEVENLABS_MODELS.some(
												(model) => model.id === effectiveElevenModelId,
											) && (
												<option value={effectiveElevenModelId}>
													{effectiveElevenModelId}
												</option>
											)}
										</select>
										<button
											type="button"
											className="ops-button small"
											disabled={busy || loadingElevenVoices}
											onClick={() => void run(reloadElevenLabsVoices)}
										>
											<RefreshCw size={13} />{" "}
											{loadingElevenVoices ? "Atualizando…" : "Atualizar vozes"}
										</button>
									</div>
								</div>

								<ElevenLabsVoiceGrid
									voices={elevenVoices}
									loading={loadingElevenVoices}
									selectedVoiceId={elevenVoiceId}
									defaultVoiceId={elevenStatus.defaultVoiceId}
									defaultVoiceName={elevenStatus.defaultVoiceName}
									modelId={effectiveElevenModelId}
									disabled={busy || readOnlyCreds || savingVoiceDefault}
									onSelectVoice={(voiceId, voiceName) => {
										void saveElevenLabsVoiceDefault({
											voiceId,
											voiceName,
										});
									}}
								/>

								<details className="ops-item" style={{ marginTop: 14 }}>
									<summary style={{ cursor: "pointer", fontWeight: 600 }}>
										{elevenStatus.source === "hermes_maton"
											? "Usar chave própria no cofre da empresa (opcional)"
											: "Trocar ou desconectar chave da ElevenLabs no cofre"}
									</summary>
									<p className="ops-muted" style={{ marginTop: 8 }}>
										{elevenStatus.source === "hermes_maton"
											? "A conta acima já está ativa pelo Hermes · Maton na VPS. Preencha abaixo somente se quiser usar uma chave exclusiva desta empresa no cofre."
											: "Substitua a chave oficial guardada no cofre criptografado ou desconecte quando desejar."}
									</p>
									<label
										className="ops-field"
										style={{ marginTop: 8, marginBottom: 0 }}
									>
										Chave oficial ElevenLabs (<code>xi-...</code>)
										<div className="ops-row wrap" style={{ marginTop: 6 }}>
											<input
												type="password"
												autoComplete="new-password"
												placeholder="xi-..."
												value={elevenKeyInput}
												disabled={readOnlyCreds}
												onChange={(e) => setElevenKeyInput(e.target.value)}
												style={{ flex: 1, minWidth: 200 }}
											/>
											<button
												type="button"
												className="ops-button primary small"
												disabled={
													busy ||
													readOnlyCreds ||
													elevenKeyInput.trim().length < 10
												}
												onClick={() => void run(saveElevenLabsKeyLive)}
											>
												<Zap size={14} /> Validar ao vivo e conectar
											</button>
											{elevenStatus.source !== "hermes_maton" && (
												<button
													type="button"
													className="ops-button small danger"
													disabled={busy || readOnlyCreds}
													onClick={() => void run(disconnectElevenLabs)}
												>
													Desconectar
												</button>
											)}
										</div>
									</label>
								</details>
							</>
						) : (
							<label className="ops-field" style={{ marginBottom: 0 }}>
								Chave oficial ElevenLabs (<code>xi-...</code>)
								<div className="ops-row wrap" style={{ marginTop: 6 }}>
									<input
										type="password"
										autoComplete="new-password"
										placeholder="xi-..."
										value={elevenKeyInput}
										disabled={readOnlyCreds}
										onChange={(e) => setElevenKeyInput(e.target.value)}
										style={{ flex: 1, minWidth: 200 }}
									/>
									<button
										type="button"
										className="ops-button primary"
										disabled={
											busy || readOnlyCreds || elevenKeyInput.trim().length < 10
										}
										onClick={() => void run(saveElevenLabsKeyLive)}
									>
										<Zap size={14} /> Validar ao vivo e conectar
									</button>
								</div>
							</label>
						)}
					</section>
					<section className="ops-card" style={{ gridColumn: "1 / -1" }}>
						<h2 className="ops-row">
							<Plug size={20} /> Ponte MCP Opcional · Aplicativos de Desktop
							(Claude Desktop / Codex CLI)
						</h2>
						<p className="ops-muted">
							Opcional: use apenas se quiser comandar a linha do tempo por um
							aplicativo instalado no seu próprio computador.
						</p>
						<div className="ops-row wrap" style={{ marginTop: 10 }}>
							{!isEmbedded && (
								<button
									type="button"
									className="ops-button small"
									disabled={busy}
									onClick={() => void run(() => activateMcp("both"))}
								>
									<Plug size={13} /> Gravar ponte local no computador (
									{engines?.localVps.claudeMcpConfigured ||
									engines?.localVps.codexMcpConfigured
										? "Arquivo local gravado"
										: "Opcional"}
									)
								</button>
							)}
							<button
								type="button"
								className="ops-button small"
								disabled={busy}
								onClick={() => void run(() => copyMcp("claude"))}
							>
								<Copy size={13} /> Copiar JSON (Claude Desktop)
							</button>
							<button
								type="button"
								className="ops-button small"
								disabled={busy}
								onClick={() => void run(() => copyMcp("codex"))}
							>
								<Copy size={13} /> Copiar TOML (Codex CLI)
							</button>
							<span className="ops-muted" style={{ fontSize: 12 }}>
								Editores abertos agora:{" "}
								<strong>{engines?.localVps.connectedEditors ?? 0}</strong>
							</span>
						</div>
						{engines?.localVps.lastCancelError && (
							<p className="ops-error" role="alert">{engines.localVps.lastCancelError}</p>
						)}
						{config && (
							<>
								<pre className="ops-pre" data-i18n-skip="true">
									{config}
								</pre>
								<button
									className="ops-button small"
									onClick={() => setConfig("")}
								>
									Ocultar token
								</button>
							</>
						)}
					</section>
					<section className="ops-card" style={{ gridColumn: "1 / -1" }}>
						<h2 className="ops-row">
							<ShieldCheck size={20} /> Permissões compartilhadas
						</h2>
						<p>
							Valem para todo este servidor. Você pode revogar o acesso a
							qualquer momento.
						</p>
						{permissions.map((permission) => (
							<label className="ops-check" key={permission.key}>
								<input
									type="checkbox"
									checked={Boolean(draft[permission.key])}
									onChange={(e) =>
										setDraft({ ...draft, [permission.key]: e.target.checked })
									}
								/>
								<span>
									{permission.title}
									<small>{permission.note}</small>
								</span>
							</label>
						))}
						<button
							className="ops-button primary"
							disabled={busy}
							onClick={() => void run(save)}
						>
							Salvar permissões
						</button>
					</section>
				</div>
			)}
			{tab === "instagram" && (
				<div className="ops-grid two">
					<section className="ops-card" style={{ gridColumn: "1 / -1" }}>
						<div className="ops-row between wrap" style={{ gap: 12 }}>
							<div>
								<div className="ops-overline">
									CENTRAL MULTI-REDES · OAUTH UNIFICADO
								</div>
								<h2 className="ops-row" style={{ marginTop: 4 }}>
									<Globe size={20} /> Central de Redes Sociais (Picsart · Maton
									· Canais CRM)
								</h2>
							</div>
							<div className="ops-row wrap" style={{ gap: 8 }}>
								<span
									className={
										"ops-badge " +
										(picsartSocialConnected ? "connected" : "queued")
									}
								>
									Picsart:{" "}
									{picsartSocialConnected ? "Conectada na VPS" : "Desconectada"}
								</span>
								<button
									type="button"
									className="ops-button small"
									onClick={openCrmSocialConnections}
								>
									<ExternalLink size={13} /> Conexões → Redes Sociais do CRM
								</button>
								<button
									type="button"
									className="ops-button primary small"
									disabled={busy || syncingSocial || oauthAutoSyncing}
									onClick={() => void syncSocialAccounts()}
								>
									<RefreshCw
										size={13}
										className={
											syncingSocial || oauthAutoSyncing
												? "animate-spin"
												: undefined
										}
									/>{" "}
									{syncingSocial || oauthAutoSyncing
										? "Sincronizando…"
										: "Sincronizar contas"}
								</button>
							</div>
						</div>
						<p>
							Conecte suas contas oficiais em 1 clique — via Picsart Social e
							Maton no Hermes — e publique ou agende vídeos e imagens
							simultaneamente em Instagram, TikTok, YouTube, X, Threads,
							Bluesky, LinkedIn, Facebook (Páginas), Google Perfil da Empresa,
							Telegram e WhatsApp.
						</p>

						{isOAuthWatching && (
							<div
								className="ops-oauth-watch-banner"
								role="status"
								style={{ marginTop: 10 }}
							>
								<LoaderCircle size={15} className="animate-spin" />
								<span>
									Aguardando conclusão do login OAuth
									{oauthWatchingPlatform
										? ` em ${getUniversalPlatformMeta(oauthWatchingPlatform).label}`
										: ""}{" "}
									— assim que autorizar na guia externa e voltar ao Estúdio, a
									conta aparecerá conectada automaticamente!
								</span>
							</div>
						)}

						<div
							className="ops-social-grid"
							style={{
								display: "grid",
								gridTemplateColumns: "repeat(auto-fit, minmax(265px, 1fr))",
								gap: 14,
								marginTop: 14,
							}}
						>
							{SOCIAL_PLATFORMS_CATALOG.map((plat) => {
								const connectedForPlatform = socialStatus.accounts.filter(
									(acc) => acc.platform === plat.id,
								);
								const connectKey = `${plat.provider}:${plat.id}`;
								const isConnecting = connectingSocialPlatform === connectKey;
								const isPendingLogin = pendingSocialPlatform === plat.id;
								const matonMatches = matchMatonConnectionsForPlatform(
									socialStatus.matonConnections,
									plat.id,
								);
								const diagnosticText = formatFriendlySocialDiagnostic(
									plat.id,
									connectedForPlatform[0]?.diagnostic ||
										matonMatches[0]?.diagnostic,
									matonMatches[0]?.status,
								);

								return (
									<div
										key={`${plat.provider}-${plat.id}`}
										className="ops-social-card ops-item"
										style={{
											display: "grid",
											gap: 10,
											alignContent: "space-between",
											borderColor:
												connectedForPlatform.length > 0
													? "color-mix(in srgb, var(--ops-lime) 45%, var(--ops-border))"
													: "var(--ops-border)",
										}}
									>
										<div>
											<div className="ops-row between wrap" style={{ gap: 8 }}>
												<div className="ops-row" style={{ gap: 8 }}>
													<span
														className="ops-social-badge"
														data-platform={plat.id}
														style={{
															minWidth: 30,
															height: 26,
															fontSize: 10.5,
														}}
													>
														{plat.shortBadge}
													</span>
													<div>
														<strong
															className="ops-row"
															style={{ fontSize: 14, gap: 6 }}
														>
															<span>{plat.name}</span>
															<span className="ops-provider-tag">
																{getProviderBadgeLabel(plat.provider)}
															</span>
														</strong>
														<small className="ops-muted">{plat.subtitle}</small>
													</div>
												</div>
												<span
													className={
														"ops-badge " +
														(connectedForPlatform.length > 0
															? "connected"
															: "queued")
													}
												>
													{connectedForPlatform.length > 0
														? "Conectada"
														: "Não conectada"}
												</span>
											</div>

											{connectedForPlatform.length > 0 ? (
												<div
													style={{
														display: "grid",
														gap: 8,
														marginTop: 12,
													}}
												>
													{connectedForPlatform.map((acc) => (
														<div
															key={acc.accountId}
															style={{
																padding: "9px 11px",
																borderRadius: 10,
																background: "var(--ops-panel)",
																border: "1px solid var(--ops-border)",
																display: "grid",
																gap: 6,
															}}
														>
															<div
																className="ops-row between wrap"
																style={{ gap: 6 }}
															>
																<strong
																	className="ops-row"
																	style={{ fontSize: 13, gap: 6 }}
																>
																	<span>
																		{formatSocialHandle(
																			acc.username,
																			acc.displayName,
																		)}
																	</span>
																	<span className="ops-provider-tag">
																		{getProviderBadgeLabel(
																			acc.provider || plat.provider,
																		)}
																	</span>
																</strong>
																{acc.provider !== "crm_social" && (
																	<button
																		type="button"
																		className="ops-button small danger"
																		style={{ padding: "4px 8px", fontSize: 11 }}
																		disabled={
																			busy ||
																			disconnectingSocialId === acc.accountId
																		}
																		onClick={() =>
																			void disconnectSocialAccount(
																				acc.accountId,
																				`${plat.name} (${formatSocialHandle(acc.username, acc.displayName)})`,
																			)
																		}
																	>
																		<Trash2 size={12} />{" "}
																		{disconnectingSocialId === acc.accountId
																			? "Desconectando…"
																			: "Desconectar"}
																	</button>
																)}
															</div>
															<small
																style={{
																	color: acc.canPost
																		? "var(--ops-lime)"
																		: "#fbbf24",
																	fontSize: 11,
																	fontWeight: 600,
																}}
															>
																{acc.canPost
																	? "● Conectada · Publicação e agendamento ativos"
																	: "● Conectada · Requer canal ou página ativa"}
															</small>
														</div>
													))}
												</div>
											) : (
												<p className="ops-muted" style={{ marginTop: 10 }}>
													Autorize o acesso oficial da sua conta {plat.name}{" "}
													para publicar vídeos e imagens sem sair do Estúdio.
												</p>
											)}

											{diagnosticText && (
												<div
													className="ops-diagnostic-note"
													style={{ marginTop: 10 }}
												>
													<AlertTriangle size={14} />
													<span>{diagnosticText}</span>
												</div>
											)}
										</div>

										<div
											className="ops-row wrap"
											style={{ gap: 8, marginTop: 4 }}
										>
											{connectedForPlatform.length === 0 ? (
												<button
													type="button"
													className="ops-button primary small"
													disabled={busy || Boolean(connectingSocialPlatform)}
													onClick={() =>
														void connectSocialPlatform(plat.id, plat.provider)
													}
												>
													<ExternalLink size={13} />{" "}
													{isConnecting
														? "Gerando link…"
														: matonMatches.length > 0
															? "Reconectar conta"
															: "Conectar conta"}
												</button>
											) : (
												<button
													type="button"
													className="ops-button small"
													disabled={busy || Boolean(connectingSocialPlatform)}
													onClick={() =>
														void connectSocialPlatform(plat.id, plat.provider)
													}
												>
													<ExternalLink size={12} />{" "}
													{isConnecting ? "Abrindo…" : "Reconectar / + Conta"}
												</button>
											)}
											{isPendingLogin && (
												<button
													type="button"
													className="ops-button small"
													style={{
														borderColor: "var(--ops-lime)",
														color: "var(--ops-lime)",
													}}
													disabled={busy || syncingSocial}
													onClick={() => void syncSocialAccounts()}
												>
													<CheckCircle2 size={13} /> Já concluí o login ·
													Atualizar
												</button>
											)}
										</div>
									</div>
								);
							})}
						</div>

						{extraCrmSocialAccounts.length > 0 && (
							<div
								className="ops-item"
								style={{ marginTop: 14, display: "grid", gap: 8 }}
							>
								<div className="ops-row between wrap" style={{ gap: 8 }}>
									<strong>Canais adicionais conectados no CRM</strong>
									<button
										type="button"
										className="ops-badge"
										onClick={openCrmSocialConnections}
									>
										Gerenciar em Conexões → Redes Sociais{" "}
										<ExternalLink size={11} />
									</button>
								</div>
								<div className="ops-row wrap" style={{ gap: 8 }}>
									{extraCrmSocialAccounts.map((acc) => {
										const meta = getUniversalPlatformMeta(acc.platform);
										return (
											<span
												key={acc.accountId}
												className="ops-badge connected"
												style={{ gap: 6 }}
											>
												<span
													className="ops-social-badge"
													data-platform={acc.platform}
												>
													{meta.shortLabel}
												</span>
												<span>
													{meta.label} ·{" "}
													{formatSocialHandle(acc.username, acc.displayName)}
												</span>
											</span>
										);
									})}
								</div>
							</div>
						)}

						<div
							className="ops-item"
							style={{
								marginTop: 16,
								display: "grid",
								gap: 10,
							}}
						>
							<div className="ops-overline">OUTROS CANAIS DO ECOSSISTEMA</div>
							<div className="ops-grid two" style={{ gap: 12 }}>
								<div
									style={{
										padding: "10px 12px",
										borderRadius: 10,
										border: "1px solid var(--ops-border)",
										background: "var(--ops-panel)",
									}}
								>
									<div className="ops-row between wrap" style={{ gap: 8 }}>
										<strong className="ops-row" style={{ gap: 6 }}>
											<Send size={14} /> WhatsApp (Conversas do CRM)
										</strong>
										<span className="ops-badge connected">Ativo</span>
									</div>
									<p className="ops-muted" style={{ marginBottom: 0 }}>
										Selecione conversas diretamente no{" "}
										<strong>Compositor Universal</strong> da Agenda/Conteúdos
										para enviar ou agendar junto com as redes sociais.
									</p>
								</div>

								<div
									style={{
										padding: "10px 12px",
										borderRadius: 10,
										border: "1px solid var(--ops-border)",
										background: "var(--ops-panel)",
									}}
								>
									<div className="ops-row between wrap" style={{ gap: 8 }}>
										<strong>Conexões detectadas no Maton (Hermes)</strong>
										<span className="ops-badge">
											{socialStatus.matonConnections.length}{" "}
											{socialStatus.matonConnections.length === 1
												? "conexão"
												: "conexões"}
										</span>
									</div>
									{socialStatus.matonConnections.length > 0 ? (
										<div style={{ display: "grid", gap: 6, marginTop: 8 }}>
											<div className="ops-row wrap" style={{ gap: 6 }}>
												{socialStatus.matonConnections.map((conn, idx) => (
													<span
														key={`${conn.app}-${idx}`}
														className={
															"ops-badge " +
															(conn.status === "ACTIVE" ||
															conn.status === "connected"
																? "connected"
																: "queued")
														}
													>
														{conn.app}
														{conn.accountLabel
															? ` · ${conn.accountLabel}`
															: ` (${conn.method || conn.status})`}
													</span>
												))}
											</div>
											{socialStatus.matonConnections
												.filter((c) => Boolean(c.diagnostic))
												.map((conn, idx) => {
													const friendly = formatFriendlySocialDiagnostic(
														conn.app,
														conn.diagnostic,
														conn.status,
													);
													if (!friendly) return null;
													return (
														<div
															key={`diag-${conn.app}-${idx}`}
															className="ops-diagnostic-note"
														>
															<AlertTriangle size={13} />
															<span>
																<strong>{conn.app}:</strong> {friendly}
															</span>
														</div>
													);
												})}
										</div>
									) : (
										<p className="ops-muted" style={{ marginBottom: 0 }}>
											Conecte LinkedIn, Facebook (Páginas), Google Perfil da
											Empresa ou Telegram diretamente nos cartões acima pelo
											Maton no Hermes (sem precisar de gateway pago externo).
										</p>
									)}
								</div>
							</div>
						</div>
					</section>

					<div style={{ gridColumn: "1 / -1", marginTop: 6 }}>
						<div className="ops-overline">PAINEL DE MÉTRICAS E ALCANCE</div>
						<h3 style={{ fontSize: 16, marginTop: 4 }}>
							Conexão avançada Meta Graph API (para painel de Insights do
							Instagram)
						</h3>
						<p className="ops-muted" style={{ marginTop: 4 }}>
							Opcional se você já publica pelo Picsart OAuth acima. Use esta
							conexão direta caso queira consultar seguidores, alcance, salvos e
							interações na aba Insights.
						</p>
					</div>

					<section className="ops-card">
						<h2>Seus Instagrams (Meta Graph)</h2>
						<p>
							Conexões independentes. Cada publicação tem uma conta de destino
							explícita.
						</p>
						<div className="ops-list">
							{!data.accounts.length && (
								<p className="ops-muted">Nenhuma conta conectada.</p>
							)}
							{data.accounts.map((account) => (
								<div className="ops-item" key={account.id}>
									<div className="ops-row between">
										<strong>@{account.username}</strong>
										<span className={"ops-badge " + account.status}>
											{statusLabel[account.status]}
										</span>
									</div>
									<p>
										ID {account.igUserId} ·{" "}
										{account.loginType === "instagram"
											? "Instagram Login"
											: "Facebook Login"}
									</p>
									{account.error && <p role="alert">{account.error}</p>}
									<div className="ops-row wrap" style={{ gap: 8 }}>
										<button
											type="button"
											className="ops-button small"
											disabled={busy}
											onClick={() =>
												void run(async () => {
													await workspaceRequest({
														action: "verify_account",
														accountId: account.id,
													});
													setNotice("Conta validada pela API oficial.");
												})
											}
										>
											Validar conexão
										</button>
										<button
											type="button"
											className="ops-button small danger"
											disabled={busy}
											onClick={() =>
												void run(async () => {
													await workspaceRequest({
														action: "remove_account",
														accountId: account.id,
													});
													setNotice("Conta do Instagram desconectada.");
												})
											}
										>
											Desconectar
										</button>
									</div>
								</div>
							))}
						</div>
					</section>
					<section className="ops-card">
						<h2 className="ops-row">
							Adicionar ou atualizar conta
							<InstagramSetupGuide />
						</h2>
						<p>
							Use uma conta profissional e um token com permissões de publicação
							e insights. A conexão atual é por credenciais da API oficial, não
							por senha do Instagram.
						</p>
						<form
							onSubmit={(e) => {
								e.preventDefault();
								void run(async () => {
									try {
										await workspaceRequest({
											action: "account",
											account: {
												igUserId: igId,
												accessToken: igToken,
												loginType,
											},
										});
										setIgId("");
										setNotice("Instagram conectado e validado.");
									} finally {
										setIgToken("");
										await refresh();
									}
								});
							}}
						>
							<label className="ops-field">
								Tipo de autorização
								<select
									value={loginType}
									onChange={(e) => setLoginType(e.target.value)}
								>
									<option value="instagram">Instagram Login</option>
									<option value="facebook">Facebook Login</option>
								</select>
							</label>
							<label className="ops-field">
								ID profissional do Instagram
								<input
									required
									inputMode="numeric"
									pattern="[0-9]+"
									value={igId}
									onChange={(e) => setIgId(e.target.value)}
								/>
							</label>
							<label className="ops-field">
								Token de acesso
								<input
									required
									type="password"
									autoComplete="new-password"
									value={igToken}
									onChange={(e) => setIgToken(e.target.value)}
								/>
							</label>
							<button className="ops-button primary" disabled={busy}>
								Conectar e validar
							</button>
						</form>
					</section>
				</div>
			)}
			{tab === "publishing" && (
				<section className="ops-card">
					<h2>Agenda e publicação automática</h2>
					<p>
						Os horários são gravados no servidor. Depois da sua confirmação, o
						agendador envia o vídeo na hora marcada.
					</p>
					<label className="ops-check">
						<input
							type="checkbox"
							checked={draft.schedulerEnabled}
							onChange={(e) =>
								setDraft({ ...draft, schedulerEnabled: e.target.checked })
							}
						/>
						<span>Ativar agendador</span>
					</label>
					<div className="ops-grid two">
						<label className="ops-field">
							Fuso horário
							<input
								value={draft.timeZone}
								onChange={(e) =>
									setDraft({ ...draft, timeZone: e.target.value })
								}
							/>
						</label>
						<label className="ops-field">
							Limite diário por conta
							<input
								type="number"
								min="1"
								max="25"
								value={draft.dailyLimit}
								onChange={(e) =>
									setDraft({ ...draft, dailyLimit: Number(e.target.value) })
								}
							/>
						</label>
						<label className="ops-field">
							Horários preferidos (separados por vírgula)
							<input
								placeholder="08:00, 12:30, 18:30, 21:00"
								value={postingSlotsInput ?? draft.postingSlots.join(", ")}
								onChange={(e) => setPostingSlotsInput(e.target.value)}
								onBlur={() => {
									if (postingSlotsInput === null) return;
									const parsedSlots = postingSlotsInput
										.split(",")
										.map((s) => s.trim())
										.filter(Boolean);
									setDraft({
										...draft,
										postingSlots: parsedSlots,
									});
									setPostingSlotsInput(null);
								}}
							/>
						</label>
						<label className="ops-field">
							Versão da API Meta
							<input
								value={draft.apiVersion}
								onChange={(e) =>
									setDraft({ ...draft, apiVersion: e.target.value })
								}
							/>
						</label>
					</div>
					<div className="ops-alert">
						Contas conectadas por Instagram Login usam um link HTTPS temporário
						para a Meta buscar somente o vídeo confirmado. O pacote portátil
						abre e valida novas rotas automaticamente quando a conexão oscila; o
						cliente não precisa configurar nada. Contas compatíveis com envio
						resumível enviam o MP4 diretamente à Meta.{" "}
						{data.settings.hasMediaHost
							? "Componente de publicação encontrado."
							: "Componente não encontrado; a publicação por Instagram Login ficará indisponível."}
					</div>
					{!isEmbedded && (
						<label className="ops-field">
							Substituir o Cloudflared incluído (opcional)
							<input
								placeholder="C:\caminho\cloudflared.exe"
								value={cloudflaredPath}
								onChange={(e) => setCloudflaredPath(e.target.value)}
							/>
							<small>
								Deixe vazio para usar o componente oficial incluído no pacote.
							</small>
						</label>
					)}
					<button
						className="ops-button primary"
						disabled={busy}
						onClick={() => void run(save)}
					>
						Salvar publicação
					</button>
				</section>
			)}
			{tab === "general" && (
				<div className={isEmbedded ? "ops-grid" : "ops-grid two"}>
					<section className="ops-card">
						<h2>Preferências</h2>
						<p>O editor atual continua sendo o motor de vídeo deste Estúdio.</p>
						<div className="ops-row between">
							<span>Idioma</span>
							<LanguageToggle />
						</div>
						<p style={{ marginTop: 20 }}>
							Projetos, tarefas, contas, mídias e agenda ficam isolados para a
							sua organização no servidor.
						</p>
					</section>
					{!isEmbedded && (
						<section className="ops-card">
							<h2>Importar instalação local anterior</h2>
							<p>
								Importa as credenciais e preferências compatíveis sem alterar o
								outro sistema. Não copia a fila antiga, para evitar publicações
								duplicadas.
							</p>
							<button
								className="ops-button"
								disabled={busy}
								onClick={() =>
									void run(async () => {
										const saved = await workspaceRequest<SharedSettings>({
											action: "import_legacy",
										});
										setDraft(saved);
										setNotice(
											"Configuração anterior importada. Valide o Instagram antes de agendar.",
										);
									})
								}
							>
								{data.settings.legacyImported
									? "Atualizar importação"
									: "Importar configuração anterior"}
							</button>
						</section>
					)}
				</div>
			)}
		</div>
	);
}
