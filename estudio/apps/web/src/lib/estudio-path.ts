const BASE_PREFIX = (process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || "").replace(
	/\/+$/,
	"",
);

export function estudioPath(path: string): string {
	if (!path.startsWith("/")) return path;
	if (
		BASE_PREFIX &&
		(path === BASE_PREFIX || path.startsWith(`${BASE_PREFIX}/`))
	) {
		return path;
	}
	return `${BASE_PREFIX}${path}`;
}

export function crmEstudioAiPath(query = ""): string {
	const suffix = query ? `?${query.replace(/^\?+/, "")}` : "";
	return `/api/v1/estudio/ai${suffix}`;
}

export function extractApiErrorMessage(
	payload: unknown,
	fallback: string,
): string {
	if (typeof payload === "string" && payload.trim()) {
		return payload.trim();
	}
	if (payload && typeof payload === "object") {
		const record = payload as Record<string, unknown>;
		const rawError = record.error;
		if (typeof rawError === "string" && rawError.trim()) {
			return rawError.trim();
		}
		if (rawError && typeof rawError === "object") {
			const errObj = rawError as Record<string, unknown>;
			if (typeof errObj.message === "string" && errObj.message.trim()) {
				return errObj.message.trim();
			}
			if (typeof errObj.code === "string" && errObj.code.trim()) {
				return errObj.code.trim();
			}
		}
		if (typeof record.message === "string" && record.message.trim()) {
			return record.message.trim();
		}
	}
	return fallback;
}
