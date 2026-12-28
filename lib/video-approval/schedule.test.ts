import { describe, expect, it } from "vitest";

import {
  agendamentoManualUtc,
  fusoDaGrade,
  horarioNaGrade,
  calcularProximosHorariosDaGrade,
  extrairCodigoBaseDoArquivo,
  extrairFolderIdDoDrive,
  intercalarPorPersonagem,
  resolverContasDestino,
} from "./schedule";
import { DEFAULT_PUBLISH_SLOTS, type VideoTargetAccount } from "./types";

describe("agendamento manual na grade", () => {
  it("exibe no fuso da grade e reconstrói o UTC, inclusive na virada de ano", () => {
    const data = new Date("2027-01-01T01:15:00.000Z");
    expect(horarioNaGrade(data, "America/Sao_Paulo")).toBe("2026-12-31T22:15");
    expect(horarioNaGrade(data, "Asia/Kathmandu")).toBe("2027-01-01T07:00");
    expect(agendamentoManualUtc("2026-12-31T22:15", "America/Sao_Paulo")).toBe(data.toISOString());
    expect(agendamentoManualUtc("2027-01-01T07:00", "Asia/Kathmandu")).toBe(data.toISOString());
  });
  it("usa o padrão da grade se a configuração for inválida ou ausente", () => {
    expect(fusoDaGrade("Fuso/Desconhecido")).toBe("America/Sao_Paulo");
    expect(fusoDaGrade(null)).toBe("America/Sao_Paulo");
    expect(fusoDaGrade("UTC")).toBe("UTC");
  });
  it.each(["", "2026-02-30T12:00", "2026-03-08T02:30", "2026-11-01T01:30"])(
    "impede data inválida, inexistente ou ambígua (%s)", (valor) => {
      expect(agendamentoManualUtc(valor, "America/New_York")).toBeNull();
    },
  );
});

describe("extrairFolderIdDoDrive", () => {
  it("aceita ID direto de pasta do Google Drive", () => {
    expect(extrairFolderIdDoDrive("1AbCdEfGhIjKlMnOpQrStUvWxYz012345")).toBe(
      "1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    );
    expect(extrairFolderIdDoDrive("  1AbCdEfGhIjKlMnOpQrStUvWxYz012345  ")).toBe(
      "1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    );
  });

  it("extrai ID de URLs padrão e multi-conta (/folders/<ID>)", () => {
    expect(
      extrairFolderIdDoDrive(
        "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz012345?usp=sharing",
      ),
    ).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz012345");

    expect(
      extrairFolderIdDoDrive(
        "https://drive.google.com/drive/u/0/folders/1ZyXwVuTsRqPoNmLkJiHgFeDcBa987654",
      ),
    ).toBe("1ZyXwVuTsRqPoNmLkJiHgFeDcBa987654");
  });

  it("extrai ID de URLs com parâmetro de query (?id=<ID>)", () => {
    expect(
      extrairFolderIdDoDrive(
        "https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      ),
    ).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz012345");
  });

  it("retorna null para entradas vazias, curtas demais ou inválidas", () => {
    expect(extrairFolderIdDoDrive("")).toBeNull();
    expect(extrairFolderIdDoDrive("   ")).toBeNull();
    expect(extrairFolderIdDoDrive("curto123")).toBeNull();
    expect(extrairFolderIdDoDrive("https://example.com/sem-pasta")).toBeNull();
  });
});

describe("extrairCodigoBaseDoArquivo", () => {
  it("normaliza vídeo versionado, .srt e _legenda_post.txt para a mesma chave base", () => {
    expect(extrairCodigoBaseDoArquivo("VID-RAF-PUB-007_v02.mp4")).toBe("VID-RAF-PUB-007");
    expect(extrairCodigoBaseDoArquivo("VID-RAF-PUB-007.srt")).toBe("VID-RAF-PUB-007");
    expect(extrairCodigoBaseDoArquivo("VID-RAF-PUB-007_legenda_post.txt")).toBe("VID-RAF-PUB-007");
  });

  it("remove sufixos de idioma, versão e legenda mantendo o código principal", () => {
    expect(extrairCodigoBaseDoArquivo("VID-ALX-012-v3.mov")).toBe("VID-ALX-012");
    expect(extrairCodigoBaseDoArquivo("VID-ALX-012.pt-BR.srt")).toBe("VID-ALX-012");
    expect(extrairCodigoBaseDoArquivo("VID-ALX-012_caption.txt")).toBe("VID-ALX-012");
    expect(extrairCodigoBaseDoArquivo("VID-SIR-004_v01_final.mp4")).toBe("VID-SIR-004");
    expect(extrairCodigoBaseDoArquivo("dica_hidratacao.mp4")).toBe("dica_hidratacao");
  });
});

describe("intercalarPorPersonagem", () => {
  it("intercala em round-robin entre 4 personagens preservando a ordem relativa de cada um", () => {
    const entrada = [
      { id: "r1", character_name: "Rafael" },
      { id: "r2", character_name: "Rafael" },
      { id: "r3", character_name: "Rafael" },
      { id: "a1", character_name: "Alex" },
      { id: "a2", character_name: "Alex" },
      { id: "v1", character_name: "Dr_Vital" },
      { id: "v2", character_name: "Dr_Vital" },
      { id: "s1", character_name: "Sirlene" },
    ];

    const copiaOriginal = [...entrada];
    const saida = intercalarPorPersonagem(entrada);

    expect(saida.map((i) => i.id)).toEqual(["r1", "a1", "v1", "s1", "r2", "a2", "v2", "r3"]);
    expect(entrada).toEqual(copiaOriginal);
  });

  it("agrupa variações de caixa e espaços no mesmo personagem", () => {
    const saida = intercalarPorPersonagem([
      { id: "1", character_name: "Dr_Vital" },
      { id: "2", character_name: "dr_vital " },
      { id: "3", character_name: "Sirlene" },
    ]);

    expect(saida.map((i) => i.id)).toEqual(["1", "3", "2"]);
  });
});

describe("resolverContasDestino", () => {
  const contaPadraoIg: VideoTargetAccount = {
    platform: "instagram",
    accountId: "ig-default",
    label: "@padrao",
    instagramContentType: "reel",
  };
  const contaPersonagemTk: VideoTargetAccount = {
    platform: "tiktok",
    accountId: "tk-vital",
    label: "@dr_vital",
  };
  const contaOverrideItem: VideoTargetAccount = {
    platform: "instagram",
    accountId: "ig-override",
    label: "@especial",
  };

  const config = {
    defaultTargets: [contaPadraoIg],
    characterTargets: {
      Dr_Vital: [contaPersonagemTk],
    },
  };

  it("prioriza target_accounts do próprio item quando preenchido", () => {
    const contas = resolverContasDestino(
      { character_name: "Dr_Vital", target_accounts: [contaOverrideItem] },
      config,
    );
    expect(contas).toEqual([
      {
        ...contaOverrideItem,
        contentType: "reel",
        instagramContentType: "reel",
        shareToFeed: true,
      },
    ]);
  });

  it("usa characterTargets com match case-insensitive quando o item não sobrescreve", () => {
    const contas = resolverContasDestino(
      { character_name: "dr_vital", target_accounts: [] },
      config,
    );
    expect(contas).toEqual([
      {
        ...contaPersonagemTk,
        contentType: "video",
      },
    ]);
  });

  it("cai para defaultTargets quando o personagem não tem contas dedicadas", () => {
    const contas = resolverContasDestino({ character_name: "Sirlene" }, config);
    expect(contas).toEqual([
      {
        ...contaPadraoIg,
        contentType: "reel",
        instagramContentType: "reel",
        shareToFeed: true,
      },
    ]);
  });

  it("retorna lista vazia quando não há nenhuma conta configurada", () => {
    const contas = resolverContasDestino(
      { character_name: "Alex" },
      { defaultTargets: [], characterTargets: {} },
    );
    expect(contas).toEqual([]);
  });
});

describe("calcularProximosHorariosDaGrade", () => {
  const slotsPadrao = [...DEFAULT_PUBLISH_SLOTS];

  it("agenda 1 vídeo/dia respeitando fuso America/Sao_Paulo (UTC-3)", () => {
    const horarios = calcularProximosHorariosDaGrade({
      quantidade: 3,
      dailyLimit: 1,
      publishSlots: slotsPadrao,
      timezone: "America/Sao_Paulo",
      jaAgendadosIso: [],
      agora: new Date("2026-11-20T10:00:00.000Z"), // 07:00 BRT
    });

    expect(horarios).toEqual([
      "2026-11-20T12:00:00.000Z", // 09:00 BRT
      "2026-11-21T12:00:00.000Z", // 09:00 BRT
      "2026-11-22T12:00:00.000Z", // 09:00 BRT
    ]);
  });

  it("agenda 4 vídeos/dia nos 4 primeiros horários e vira para o dia seguinte no 5º", () => {
    const horarios = calcularProximosHorariosDaGrade({
      quantidade: 5,
      dailyLimit: 4,
      publishSlots: slotsPadrao,
      timezone: "America/Sao_Paulo",
      jaAgendadosIso: [],
      agora: new Date("2026-11-20T10:00:00.000Z"), // 07:00 BRT
    });

    expect(horarios).toEqual([
      "2026-11-20T12:00:00.000Z", // 09:00 BRT
      "2026-11-20T14:30:00.000Z", // 11:30 BRT
      "2026-11-20T17:00:00.000Z", // 14:00 BRT
      "2026-11-20T19:30:00.000Z", // 16:30 BRT
      "2026-11-21T12:00:00.000Z", // 09:00 BRT (próximo dia)
    ]);
  });

  it("agenda 10 vídeos/dia ordenando crescentemente todos os 10 slots no mesmo dia", () => {
    const horarios = calcularProximosHorariosDaGrade({
      quantidade: 10,
      dailyLimit: 10,
      publishSlots: slotsPadrao,
      timezone: "America/Sao_Paulo",
      jaAgendadosIso: [],
      agora: new Date("2026-11-20T09:00:00.000Z"), // 06:00 BRT
    });

    expect(horarios).toEqual([
      "2026-11-20T11:00:00.000Z", // 08:00 BRT
      "2026-11-20T12:00:00.000Z", // 09:00 BRT
      "2026-11-20T14:30:00.000Z", // 11:30 BRT
      "2026-11-20T16:00:00.000Z", // 13:00 BRT
      "2026-11-20T17:00:00.000Z", // 14:00 BRT
      "2026-11-20T19:30:00.000Z", // 16:30 BRT
      "2026-11-20T21:30:00.000Z", // 18:30 BRT
      "2026-11-20T22:30:00.000Z", // 19:30 BRT
      "2026-11-20T23:00:00.000Z", // 20:00 BRT
      "2026-11-21T00:00:00.000Z", // 21:00 BRT
    ]);
  });

  it("pula horários no passado e respeita minLeadMinutes", () => {
    const horarios = calcularProximosHorariosDaGrade({
      quantidade: 2,
      dailyLimit: 4,
      publishSlots: slotsPadrao,
      timezone: "America/Sao_Paulo",
      jaAgendadosIso: [],
      agora: new Date("2026-11-20T14:27:00.000Z"), // 11:27 BRT (falta 3 min p/ 11:30 -> pula)
      minLeadMinutes: 5,
    });

    expect(horarios).toEqual([
      "2026-11-20T17:00:00.000Z", // 14:00 BRT
      "2026-11-20T19:30:00.000Z", // 16:30 BRT
    ]);
  });

  it("pula slots já ocupados e dias que já atingiram dailyLimit", () => {
    const horarios = calcularProximosHorariosDaGrade({
      quantidade: 3,
      dailyLimit: 2,
      publishSlots: ["09:00", "14:00", "18:00"],
      timezone: "America/Sao_Paulo",
      jaAgendadosIso: [
        // Dia 20 já tem 1 slot ocupado (09:00) -> sobra apenas 14:00
        "2026-11-20T12:00:00.000Z",
        // Dia 21 já atingiu o dailyLimit=2 -> dia inteiro pulado
        "2026-11-21T12:00:00.000Z",
        "2026-11-21T17:00:00.000Z",
      ],
      agora: new Date("2026-11-20T10:00:00.000Z"), // 07:00 BRT
    });

    expect(horarios).toEqual([
      "2026-11-20T17:00:00.000Z", // 20/11 14:00 BRT
      "2026-11-22T12:00:00.000Z", // 22/11 09:00 BRT
      "2026-11-22T17:00:00.000Z", // 22/11 14:00 BRT
    ]);
  });
});
