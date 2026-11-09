"use client";
import { useEffect, useRef, useState } from "react";
import { Brain, Download, RotateCcw, Save, Upload } from "lucide-react";
import { estudioPath, extractApiErrorMessage } from "@/lib/estudio-path";
import "./workspace.css";

type BrainSnapshot = {
	content: string;
	custom: boolean;
	updatedAt: string;
	problem: string;
	defaultContent: string;
	defaultVersion: string;
	maxChars: number;
	editorialPolicy?: { version: string; defaultMode: string; instructions: string[] };
};

const ENDPOINT = estudioPath("/api/workspace/editing-guide");
/** Larger files are certainly not a playbook; refuse before reading them. */
const MAX_IMPORT_BYTES = 200_000;

async function brainRequest({
	method,
	content,
}: {
	method: "GET" | "PUT" | "DELETE";
	content?: string;
}): Promise<BrainSnapshot> {
	const response = await fetch(ENDPOINT, {
		method,
		cache: "no-store",
		headers: {
			"x-opencut-client": "integrations",
			...(content === undefined ? {} : { "Content-Type": "application/json" }),
		},
		body: content === undefined ? undefined : JSON.stringify({ content }),
	});
	const result: unknown = await response.json().catch(() => null);
	if (!response.ok)
		throw new Error(
			extractApiErrorMessage(
				result,
				`Não foi possível concluir a operação (HTTP ${response.status}).`,
			),
		);
	// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Typed local transport boundary; the route builds this shape.
	return result as BrainSnapshot;
}

export function EditingGuidePanel() {
	const [saved, setSaved] = useState<BrainSnapshot | null>(null);
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	const [error, setError] = useState("");
	const [confirmReset, setConfirmReset] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);

	useEffect(() => {
		let cancelled = false;
		brainRequest({ method: "GET" })
			.then((snapshot) => {
				if (cancelled) return;
				setSaved(snapshot);
				setDraft(snapshot.content);
			})
			.catch((e: unknown) => {
				if (!cancelled)
					setError(e instanceof Error ? e.message : "Falha ao abrir o cérebro.");
			});
		return () => {
			cancelled = true;
		};
	}, []);

	async function run(action: () => Promise<string>) {
		if (busy) return;
		setBusy(true);
		setNotice("");
		setError("");
		setConfirmReset(false);
		try {
			setNotice(await action());
		} catch (e) {
			setError(e instanceof Error ? e.message : "Falha ao salvar o cérebro.");
		} finally {
			setBusy(false);
		}
	}

	async function save() {
		const snapshot = await brainRequest({ method: "PUT", content: draft });
		setSaved(snapshot);
		setDraft(snapshot.content);
		return "Cérebro salvo. O agente já recebe este documento no próximo pedido de edição.";
	}

	async function reset() {
		const snapshot = await brainRequest({ method: "DELETE" });
		setSaved(snapshot);
		setDraft(snapshot.content);
		return "Cérebro padrão restaurado.";
	}

	async function importFile(file: File) {
		if (file.size > MAX_IMPORT_BYTES)
			throw new Error("Arquivo grande demais para ser um cérebro. Use um .md ou .txt.");
		const text = await file.text();
		if (text.includes("\u0000"))
			throw new Error("Este arquivo não é texto. Use um .md ou .txt.");
		setDraft(text);
		return `"${file.name}" carregado no editor. Leia o documento e clique em Salvar para ele passar a valer.`;
	}

	function exportFile() {
		const url = URL.createObjectURL(
			new Blob([draft], { type: "text/markdown;charset=utf-8" }),
		);
		const link = document.createElement("a");
		link.href = url;
		link.download = "cerebro-de-edicao.md";
		link.click();
		URL.revokeObjectURL(url);
	}

	if (!saved)
		return error ? (
			<div className="ops-alert" role="alert">
				{error}
			</div>
		) : (
			<div className="ops-card" role="status">
				Carregando o cérebro…
			</div>
		);

	const length = draft.trim().length;
	const tooLong = length > saved.maxChars;
	const dirty = draft !== saved.content;
	return (
		<div className="operations">
			{error && (
				<div className="ops-alert" role="alert">
					{error}
				</div>
			)}
			{saved.problem && (
				<div className="ops-alert" role="alert">
					{saved.problem}
				</div>
			)}
			{notice && (
				<div className="ops-success" role="status">
					{notice}
				</div>
			)}
			{saved.editorialPolicy && (
				<section className="ops-card" aria-label="Regras de planejamento para todos os vídeos">
					<div className="ops-row between wrap">
						<h2>Como os agentes planejam cada vídeo</h2>
						<span className="ops-badge connected">EasyPanel e Hermes + Picsart</span>
					</div>
					<p>Estas regras acompanham todos os novos pedidos. O agente interpreta o que você pediu, registra o plano e confere o que aplicou antes de encerrar. O Cérebro abaixo define seu estilo e as preferências da empresa.</p>
					<details>
						<summary>Ver regras em uso · versão {saved.editorialPolicy.version}</summary>
						<ol>{saved.editorialPolicy.instructions.map((instruction) => <li key={instruction}>{instruction}</li>)}</ol>
					</details>
				</section>
			)}
			<div className="ops-grid ops-brain-grid">
				<section className="ops-card">
					<div className="ops-row between wrap">
						<h2 className="ops-row">
							<Brain size={18} /> Cérebro de edição
						</h2>
						<span className={"ops-badge " + (saved.custom ? "connected" : "")}>
							{saved.custom ? "Personalizado" : "Padrão do Estúdio"}
						</span>
					</div>
					<p>
						O documento que ensina o agente a editar do seu jeito. Ele recebe
						este texto em todo pedido de edição.
					</p>
					<label className="ops-field">
						Documento de treinamento
						<textarea
							className="ops-brain-editor"
							aria-label="Documento de treinamento da edição"
							data-i18n-skip="true"
							spellCheck={false}
							value={draft}
							onChange={(e) => {
								setDraft(e.target.value);
								setConfirmReset(false);
							}}
						/>
						<small data-i18n-skip="true">
							{length.toLocaleString("pt-BR")} /{" "}
							{saved.maxChars.toLocaleString("pt-BR")} caracteres
							{tooLong ? " · acima do limite, resuma o documento" : ""}
							{dirty ? " · alterações não salvas" : ""}
						</small>
					</label>
					<div className="ops-row wrap">
						<button
							type="button"
							className="ops-button primary"
							disabled={busy || !dirty || tooLong || !length}
							onClick={() => void run(save)}
						>
							<Save size={15} /> Salvar
						</button>
						<button
							type="button"
							className="ops-button"
							disabled={busy}
							onClick={() => fileInput.current?.click()}
						>
							<Upload size={15} /> Importar documento
						</button>
						<button
							type="button"
							className="ops-button"
							disabled={!length}
							onClick={exportFile}
						>
							<Download size={15} /> Exportar
						</button>
						{dirty && (
							<button
								type="button"
								className="ops-button"
								disabled={busy}
								onClick={() => {
									setDraft(saved.content);
									setNotice("");
									setError("");
								}}
							>
								Descartar alterações
							</button>
						)}
						{confirmReset ? (
							<button
								type="button"
								className="ops-button danger"
								disabled={busy}
								onClick={() => void run(reset)}
							>
								Confirmar: apagar o meu e voltar ao padrão
							</button>
						) : (
							<button
								type="button"
								className="ops-button"
								disabled={busy || (!saved.custom && !dirty)}
								onClick={() => setConfirmReset(true)}
							>
								<RotateCcw size={15} /> Restaurar padrão
							</button>
						)}
						<input
							ref={fileInput}
							type="file"
							accept=".md,.markdown,.txt,text/markdown,text/plain"
							hidden
							onChange={(e) => {
								const file = e.target.files?.[0];
								e.target.value = "";
								if (file) void run(() => importFile(file));
							}}
						/>
					</div>
				</section>
				<aside className="ops-card">
					<h2>Como funciona</h2>
					<p>
						Escreva como se explicasse a um editor novo na equipe: o estilo, o que
						priorizar, o que nunca fazer. Frases diretas funcionam melhor que
						textos longos.
					</p>
					<p>
						Para treinar a edição, troque o documento: importe um arquivo novo ou
						edite aqui e salve. Não é preciso atualizar o aplicativo.
					</p>
					<p>
						Para compartilhar, exporte o arquivo e envie. Quem receber importa
						nesta mesma aba.
					</p>
					<h3>O que o cérebro não muda</h3>
					<p>
						As permissões do aplicativo continuam valendo: o agente só edita e
						só vê quadros do vídeo com o que estiver liberado em Configurações,
						só exporta quando você pede e nunca publica.
					</p>
					<div className="ops-alert">
						Importe apenas documentos de quem você confia e leia antes de salvar:
						o texto orienta tudo o que o agente faz nos seus vídeos.
					</div>
					<p className="ops-muted" data-i18n-skip="true">
						Padrão do Estúdio: versão {saved.defaultVersion}
						{saved.updatedAt
							? ` · seu documento foi salvo em ${new Date(saved.updatedAt).toLocaleString("pt-BR")}`
							: ""}
					</p>
				</aside>
			</div>
		</div>
	);
}
