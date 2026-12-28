// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	orgs: vi.fn(),
	expirar: vi.fn(),
	ler: vi.fn(),
	abrirNavegador: vi.fn(),
}));

vi.mock("@remotion/renderer", () => ({ openBrowser: mocks.abrirNavegador }));
vi.mock("../../estudio/apps/web/src/operations/service.mjs", () => ({
	expireStaleEditsNow: mocks.expirar,
	releaseEdit: vi.fn(),
}));
vi.mock("../../estudio/apps/web/src/operations/store.mjs", () => ({
	changeWorkspace: vi.fn(),
	listKnownOrgIds: mocks.orgs,
	readWorkspace: mocks.ler,
	readSettings: () => ({}),
}));

import { currentOrgId } from "../../estudio/apps/web/src/operations/request-context.mjs";
import {
	nativeServerWorkerEnabled,
	nativeServerWorkerEnabledForOrg,
	runNativeServerTick,
} from "../../estudio/apps/web/src/operations/native-server-worker.mjs";

const empresaA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const empresaB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("Processamento nativo do Estúdio por empresa", () => {
	beforeEach(() => {
		vi.stubEnv("ESTUDIO_NATIVE_SERVER_WORKER", "1");
		vi.stubEnv("ESTUDIO_REQUIRE_PROXY_SIG", "1");
		vi.stubEnv("ESTUDIO_PROXY_SECRET", "somente-para-o-teste-local");
		vi.stubEnv("ESTUDIO_NATIVE_WORKER_ORG_ID", "");
		mocks.orgs.mockReturnValue(["", empresaA, empresaB]);
		mocks.ler.mockReturnValue({ tasks: [] });
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetAllMocks();
	});

	it("mantém as empresas válidas quando não há filtro e ignora a raiz sem empresa", () => {
		expect(nativeServerWorkerEnabledForOrg(empresaA)).toBe(true);
		expect(nativeServerWorkerEnabledForOrg(empresaB)).toBe(true);
		expect(nativeServerWorkerEnabledForOrg("")).toBe(false);
		expect(nativeServerWorkerEnabledForOrg()).toBe(false);
	});

	it("um filtro não ativa o processamento quando a opção global está desligada", () => {
		vi.stubEnv("ESTUDIO_NATIVE_SERVER_WORKER", "0");
		vi.stubEnv("ESTUDIO_NATIVE_WORKER_ORG_ID", empresaA);
		expect(nativeServerWorkerEnabledForOrg(empresaA)).toBe(false);
	});

	it("a empresa escolhida ainda precisa do proxy configurado", () => {
		vi.stubEnv("ESTUDIO_NATIVE_WORKER_ORG_ID", empresaA);
		vi.stubEnv("ESTUDIO_REQUIRE_PROXY_SIG", "0");
		expect(nativeServerWorkerEnabledForOrg(empresaA)).toBe(false);
	});

	it("somente a empresa definida pode usar a fila, inclusive com letras maiúsculas", () => {
		vi.stubEnv("ESTUDIO_NATIVE_WORKER_ORG_ID", " " + empresaA.toUpperCase() + " ");
		expect(nativeServerWorkerEnabled()).toBe(true);
		expect(nativeServerWorkerEnabledForOrg(empresaA)).toBe(true);
		expect(nativeServerWorkerEnabledForOrg(empresaB)).toBe(false);
		expect(nativeServerWorkerEnabledForOrg("")).toBe(false);
	});

	it("um filtro preenchido incorretamente não libera outras filas", async () => {
		vi.stubEnv("ESTUDIO_NATIVE_WORKER_ORG_ID", "empresa-inexistente");
		await runNativeServerTick();
		expect(mocks.ler).not.toHaveBeenCalled();
		expect(mocks.expirar).not.toHaveBeenCalled();
		expect(mocks.abrirNavegador).not.toHaveBeenCalled();
	});

	it("filtra antes de ler tarefas ou encerrar edições de outra empresa", async () => {
		const lidas = [];
		const verificadas = [];
		mocks.ler.mockImplementation(() => {
			lidas.push(currentOrgId());
			return { tasks: [] };
		});
		mocks.expirar.mockImplementation(() => verificadas.push(currentOrgId()));
		vi.stubEnv("ESTUDIO_NATIVE_WORKER_ORG_ID", empresaB);
		await runNativeServerTick();
		expect(lidas).toEqual([empresaB]);
		expect(verificadas).toEqual([empresaB]);
		expect(mocks.abrirNavegador).not.toHaveBeenCalled();
	});
});
