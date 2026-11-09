import type { ExportQualityReport } from "./types";

export function ExportQualitySummary({ report }: { report?: ExportQualityReport }) {
	if (!report) return null;
	return <details style={{ margin: "10px 0", fontSize: 12 }}>
		<summary style={{ cursor: "pointer" }}>Arquivo verificado · revisão visual pendente</summary>
		<p>{report.facts.hasAudio ? "Vídeo e áudio decodificados até o fim." : "Vídeo decodificado até o fim, sem faixa de áudio."} {report.facts.width} × {report.facts.height} · {report.facts.duration?.toFixed(2)} s · {report.facts.fps?.toFixed(2)} FPS.</p>
		<p>Confira o enquadramento, a logo, os textos e a sincronização da fala antes de publicar.</p>
		{report.warnings.map((warning) => <p key={warning}>{warning}</p>)}
	</details>;
}
