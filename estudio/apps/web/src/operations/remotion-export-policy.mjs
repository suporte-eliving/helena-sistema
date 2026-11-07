// A successful file must not silently omit editor content. The Canvas exporter
// remains the complete path for resources not represented by the snapshot.
export function assertFaithfulRemotionSnapshot(snapshot) {
	const warnings = Array.isArray(snapshot.warnings) ? snapshot.warnings : [];
	if (warnings.length > 0) {
		throw new Error(
			"Este projeto usa recursos que o Remotion ainda não reproduz fielmente. " +
			"Use o botão Export do editor para preservar os efeitos, cenas, máscaras e animações. " +
			warnings.slice(0, 5).join(" "),
		);
	}
}
