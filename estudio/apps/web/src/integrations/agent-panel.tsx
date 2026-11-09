"use client";

import { MAX_EDIT_BRIEF_CHARS, assertEditBrief } from "@/operations/edit-brief.mjs";
import { useState } from "react";
import {
	CheckCircle2,
	CircleAlert,
	Copy,
	LoaderCircle,
	Plug,
	Send,
	Sparkles,
	X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEditor } from "@/editor/use-editor";
import { useI18n } from "@/i18n";
import { useSettingsDialog } from "@/operations/settings";
import { useIntegrationStore } from "./client";
import {
	closeEditRequest,
	openEditRequest,
	useEditRequestStore,
} from "./edit-request";

/** What the person types to the agent once a request is waiting in the editor. */
export const AGENT_START_PHRASE = "Edite o vídeo aberto no AI Edita.";

const RECIPES = [
	{
		title: "Reels dinâmico",
		detail: "Fala limpa, legendas, zooms e sons",
		brief:
			"Edite o vídeo da timeline para um Reels dinâmico com acabamento de agência. Limpe pausas, respiros e hesitações protegendo a fala, crie legendas editáveis de até 3 palavras, destaque de 2 a 4 expressões fortes em lettering, use zoom de ênfase no rosto nas palavras que mudam a leitura e sons pelo pico nos movimentos. Confira com verify_timeline e olhe os quadros antes de concluir.",
	},
	{
		title: "Só cortar e legendar",
		detail: "Ritmo natural e legenda palavra a palavra",
		brief:
			"Deixe a fala direta: remova pausas longas, respiros evidentes e hesitações com margem conservadora, sem morder palavras. Depois transcreva de novo e crie legendas editáveis no estilo spotlight, na parte inferior, com os nomes próprios corrigidos. Não acrescente cenas, sons nem zoom.",
	},
	{
		title: "Música equilibrada",
		detail: "A trilha acompanha a voz",
		brief:
			"Identifique a faixa de voz e a música que já está na timeline; se não der para distinguir, pergunte. Aplique duck_music somente na música, com base de -16 dB e redução de 10 dB durante a fala. Não mexa em cortes nem em legendas.",
	},
	{
		title: "Revisar e concluir",
		detail: "Confere a timeline e termina o que falta",
		brief:
			"Revise o estado atual da timeline sem repetir o que já foi feito. Confira cortes, velocidade, mídias, cor e legendas com verify_timeline e quadros; conclua apenas o que realmente estiver pendente e relate o que encontrou.",
	},
];

export function AgentPanel({ compact = false }: { compact?: boolean }) {
	const { locale } = useI18n();
	const pt = locale === "pt-BR";
	const { connection, settings, health, activity } = useIntegrationStore();
	const request = useEditRequestStore((state) => state.request);
	const projectId = useEditor(
		(editor) => editor.project.getActive().metadata.id,
	);
	const [draft, setDraft] = useState("");
	const [notice, setNotice] = useState("");
	const connected = Boolean(connection && !health);
	const ready = connected && settings.allowEdits;
	const current = request?.projectId === projectId ? request : null;
	const open = current && current.status !== "finished" ? current : null;

	function create(brief: string) {
		if (!brief.trim() || open) return;
		try { assertEditBrief(brief); } catch (error) { setNotice(error instanceof Error ? error.message : "Pedido inválido."); return; }
		openEditRequest({
			taskId: "local-" + crypto.randomUUID(),
			projectId,
			brief: assertEditBrief(brief),
			autoRender: false,
		});
		setDraft("");
		setNotice("");
	}
	async function copyPhrase() {
		try {
			await navigator.clipboard.writeText(AGENT_START_PHRASE);
			setNotice(
				pt ? "Frase copiada. Cole no Claude." : "Copied. Paste it into Claude.",
			);
		} catch {
			setNotice(AGENT_START_PHRASE);
		}
	}

	return (
		<div
			className={
				"flex h-full min-h-0 flex-col gap-3 overflow-y-auto bg-background p-4 text-sm " +
				(compact ? "" : "mx-auto max-w-3xl")
			}
			data-i18n-skip="true"
		>
			<div className="flex items-center gap-2 rounded-xl border bg-card px-3 py-2 text-xs">
				<Plug
					className={
						"size-4 " + (ready ? "text-primary" : "text-muted-foreground")
					}
				/>
				<span className="min-w-0 flex-1">
					{ready
						? pt
							? "Editor conectado. O Claude pode editar este projeto."
							: "Editor connected. Claude can edit this project."
						: connected
							? pt
								? "Conectado em somente leitura. Permita a edição em Integrações."
								: "Connected read-only. Allow editing in Integrations."
							: pt
								? "Editor desconectado. Ative a conexão em Integrações."
								: "Editor disconnected. Enable the connection in Integrations."}
				</span>
				<Button
					size="sm"
					variant="ghost"
					className="h-7 px-2 text-xs"
					onClick={() => useSettingsDialog.getState().show()}
				>
					{pt ? "Integrações" : "Integrations"}
				</Button>
			</div>

			{open && (
				<section
					aria-live="polite"
					className="space-y-2 rounded-xl border border-primary/40 bg-card p-3"
				>
					<div className="flex items-center gap-2 text-sm font-semibold">
						{open.status === "working" ? (
							<LoaderCircle className="size-4 animate-spin text-primary" />
						) : (
							<Sparkles className="size-4 text-primary" />
						)}
						<span className="flex-1">
							{open.status === "working"
								? pt
									? `Claude está editando · ${open.actions} ações`
									: `Claude is editing · ${open.actions} actions`
								: pt
									? "Pedido pronto, esperando o Claude"
									: "Request ready, waiting for Claude"}
						</span>
						{open.taskId.startsWith("local-") && (
							<Button
								size="icon"
								variant="ghost"
								className="size-7"
								aria-label={pt ? "Cancelar pedido" : "Cancel request"}
								onClick={() => closeEditRequest(open.taskId)}
							>
								<X className="size-4" />
							</Button>
						)}
					</div>
					{open.status === "waiting" && (
						<>
							<p className="text-xs text-muted-foreground">
								{pt
									? "Abra o Claude e envie a frase abaixo. Ele lê este pedido, edita aqui na linha do tempo e avisa quando terminar."
									: "Open Claude and send the phrase below. It reads this request, edits on this timeline and tells you when it is done."}
							</p>
							<div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-xs">
								<code className="min-w-0 flex-1 break-words">
									{AGENT_START_PHRASE}
								</code>
								<Button
									size="sm"
									variant="outline"
									className="h-7 px-2 text-xs"
									onClick={() => void copyPhrase()}
								>
									<Copy className="size-3" />
									{pt ? "Copiar" : "Copy"}
								</Button>
							</div>
						</>
					)}
					{open.status === "working" && open.lastAction && (
						<p className="truncate text-xs text-muted-foreground">
							{pt ? "Última ação: " : "Last action: "}
							<code>{open.lastAction}</code>
						</p>
					)}
					<details className="text-xs text-muted-foreground">
						<summary className="cursor-pointer">
							{pt ? "Ver o pedido" : "View the request"}
						</summary>
						<p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words">
							{open.brief}
						</p>
					</details>
				</section>
			)}

			{current?.status === "finished" && current.outcome && (
				<section className="space-y-2 rounded-xl border bg-card p-3">
					<div className="flex items-center gap-2 text-sm font-semibold">
						{current.outcome.result === "done" ? (
							<CheckCircle2 className="size-4 text-primary" />
						) : (
							<CircleAlert className="size-4 text-destructive" />
						)}
						<span className="flex-1">
							{current.outcome.result === "done"
								? pt
									? "Edição concluída pelo Claude"
									: "Edit finished by Claude"
								: pt
									? "O Claude não conseguiu concluir"
									: "Claude could not finish"}
						</span>
						<Button
							size="icon"
							variant="ghost"
							className="size-7"
							aria-label={pt ? "Fechar resumo" : "Dismiss summary"}
							onClick={() => closeEditRequest(current.taskId)}
						>
							<X className="size-4" />
						</Button>
					</div>
					<p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed">
						{current.outcome.summary}
					</p>
					<p className="text-[11px] text-muted-foreground">
						{pt
							? "Revise a linha do tempo e exporte quando aprovar."
							: "Review the timeline and export when you approve."}
					</p>
				</section>
			)}

			{!open && (
				<section className="space-y-2">
					<h2 className="text-sm font-semibold">
						{pt ? "Novo pedido para o Claude" : "New request for Claude"}
					</h2>
					<div className="rounded-2xl border bg-card p-2 focus-within:border-primary/60">
						<textarea
							aria-label={pt ? "Pedido de edição" : "Edit request"}
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							maxLength={MAX_EDIT_BRIEF_CHARS}
							placeholder={
								pt
									? "Descreva como quer este vídeo…"
									: "Describe how you want this video…"
							}
							className="min-h-20 max-h-36 w-full resize-none bg-transparent px-2 py-2 text-sm outline-none placeholder:text-muted-foreground"
						/>
						<div className="flex justify-end">
							<Button
								size="sm"
								disabled={!draft.trim() || !ready}
								onClick={() => create(draft)}
							>
								<Send className="size-3.5" />
								{pt ? "Criar pedido" : "Create request"}
							</Button>
						</div>
					</div>
					{pt && (
						<div className="grid gap-1.5">
							{RECIPES.map((recipe) => (
								<button
									type="button"
									key={recipe.title}
									disabled={!ready}
									onClick={() => create(recipe.brief)}
									className="rounded-xl border px-3 py-2 text-left hover:bg-accent disabled:opacity-50"
								>
									<strong className="block text-xs">{recipe.title}</strong>
									<span className="mt-0.5 block text-[11px] text-muted-foreground">
										{recipe.detail}
									</span>
								</button>
							))}
						</div>
					)}
				</section>
			)}

			{notice && (
				<p role="status" className="text-xs text-muted-foreground">
					{notice}
				</p>
			)}

			{activity.length > 0 && (
				<section className="space-y-1.5">
					<h3 className="text-xs font-semibold text-muted-foreground">
						{pt ? "Últimas ações" : "Recent actions"}
					</h3>
					<ol className="space-y-1">
						{activity.slice(0, 8).map((item) => (
							<li
								key={item.id}
								className="flex items-baseline gap-2 text-[11px]"
							>
								<span
									className={item.ok ? "text-primary" : "text-destructive"}
								>
									{item.ok ? "✓" : "!"}
								</span>
								<span className="text-muted-foreground">{item.time}</span>
								<code className="min-w-0 flex-1 truncate">{item.tool}</code>
							</li>
						))}
					</ol>
				</section>
			)}

			<p className="mt-auto px-1 text-center text-[10px] text-muted-foreground">
				{pt
					? "Mantenha esta aba aberta enquanto o Claude edita."
					: "Keep this tab open while Claude edits."}
			</p>
		</div>
	);
}
