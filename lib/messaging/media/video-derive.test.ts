import { EventEmitter } from "node:events";
import type { ChildProcess, spawn } from "node:child_process";

import { afterEach, describe, expect, it, vi } from "vitest";

const { files, fsMock } = vi.hoisted(() => {
  const files: Record<string, Buffer> = {};
  const fsMock = {
    mkdtemp: vi.fn(async () => "/tmp/vid-derive-hardening"),
    writeFile: vi.fn(async () => undefined),
    readFile: vi.fn(async (p: string) => files[p.split(/[\\/]/).pop()!] ?? Buffer.from([0])),
    readdir: vi.fn(async () => Object.keys(files).filter((f) => f.startsWith("frame-"))),
    rm: vi.fn(async () => undefined),
  };
  return { files, fsMock };
});
vi.mock("node:fs/promises", () => ({ ...fsMock, default: fsMock }));

import {
  FFMPEG_KILL_GRACE_MS,
  FFMPEG_STDERR_MAX_CHARS,
  FFMPEG_TIMEOUT_MS,
  defaultRunFfmpeg,
  deriveVideoText,
  type VideoDeriveDeps,
} from "./video-derive";

class FakeChildProcess extends EventEmitter {
  stderr = new EventEmitter();
  kill = vi.fn(() => true);
}

function makeDeps(over: Partial<VideoDeriveDeps> = {}): VideoDeriveDeps {
  return {
    transcriber: { transcribe: vi.fn(async () => "olá, segue o vídeo do produto") },
    describeImage: vi.fn(async () => "caixa fechada sobre a mesa"),
    runFfmpeg: vi.fn(async (args: string[]) => {
      if (args.includes("audio.ogg")) files["audio.ogg"] = Buffer.from([1, 2, 3]);
      else files["frame-01.jpg"] = Buffer.from([4, 5, 6]);
    }),
    ...over,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  for (const k of Object.keys(files)) delete files[k];
});

describe("defaultRunFfmpeg: timeout SIGKILL, limpeza de timer e limite de stderr", () => {
  it("mata o processo com SIGKILL após 30_000ms e rejeita com ffmpeg_timeout", async () => {
    vi.useFakeTimers();
    expect(FFMPEG_TIMEOUT_MS).toBe(30_000);

    const fakeProc = new FakeChildProcess();
    const spawnImpl = vi.fn(() => fakeProc as unknown as ChildProcess) as unknown as typeof spawn;

    const promise = defaultRunFfmpeg(["-i", "in.mp4"], "/tmp/test", { spawnImpl });
    const caught = promise.catch((err: unknown) => err);

    await vi.advanceTimersByTimeAsync(FFMPEG_TIMEOUT_MS);

    const err = await caught;
    expect(fakeProc.kill).toHaveBeenCalledWith("SIGKILL");
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/ffmpeg_timeout/);
  });

  it("limpa o timer em close e em error (nunca dispara SIGKILL após término)", async () => {
    vi.useFakeTimers();

    // 1) close limpo
    const procOk = new FakeChildProcess();
    const pOk = defaultRunFfmpeg(["-i", "in.mp4"], "/tmp/test", {
      spawnImpl: (() => procOk as unknown as ChildProcess) as unknown as typeof spawn,
    });
    procOk.emit("close", 0, null);
    await expect(pOk).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(FFMPEG_TIMEOUT_MS + 1_000);
    expect(procOk.kill).not.toHaveBeenCalled();

    // 2) erro de spawn (ENOENT)
    const procErr = new FakeChildProcess();
    const pErr = defaultRunFfmpeg(["-i", "in.mp4"], "/tmp/test", {
      spawnImpl: (() => procErr as unknown as ChildProcess) as unknown as typeof spawn,
    });
    const enoent = Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT" });
    procErr.emit("error", enoent);
    await expect(pErr).rejects.toThrow(/ffmpeg_unavailable/);
    await vi.advanceTimersByTimeAsync(FFMPEG_TIMEOUT_MS + 1_000);
    expect(procErr.kill).not.toHaveBeenCalled();
  });

  it("limita o acúmulo de stderr a 500 caracteres (mantém apenas a cauda)", async () => {
    expect(FFMPEG_STDERR_MAX_CHARS).toBe(500);

    const proc = new FakeChildProcess();
    const p = defaultRunFfmpeg(["-i", "in.mp4"], "/tmp/test", {
      spawnImpl: (() => proc as unknown as ChildProcess) as unknown as typeof spawn,
    });

    const earlyMarker = "CABECA_INICIAL_QUE_DEVE_SUMIR_";
    const tail = "CAUDA_REAL_DO_ERRO_FINAL";
    proc.stderr.emit("data", Buffer.from(earlyMarker + "a".repeat(600)));
    proc.stderr.emit("data", Buffer.from("b".repeat(480) + tail));
    proc.emit("close", 1, null);

    let message = "";
    try {
      await p;
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/^ffmpeg_exit_1: /);
    const stderrPart = message.slice("ffmpeg_exit_1: ".length);
    expect(stderrPart.length).toBe(500);
    expect(stderrPart.endsWith(tail)).toBe(true);
    expect(stderrPart).not.toContain(earlyMarker);
    expect(stderrPart).not.toContain("a");
  });
});

describe("deriveVideoText: propagação honesta de indisponibilidade/timeout sem quebrar fallbacks", () => {
  it("lança ffmpeg_unavailable quando áudio e frames falham por ENOENT / ffmpeg_spawn_failed", async () => {
    const enoent = Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT" });
    const d = makeDeps({
      runFfmpeg: vi.fn(async () => {
        throw enoent;
      }),
    });

    await expect(deriveVideoText(Buffer.from([1, 2, 3]), d)).rejects.toThrow(/ffmpeg_unavailable/);
    expect(fsMock.rm).toHaveBeenCalledWith("/tmp/vid-derive-hardening", {
      recursive: true,
      force: true,
    });
  });

  it("lança ffmpeg_unavailable quando ffmpeg_spawn_failed ocorre nas duas trilhas", async () => {
    const d = makeDeps({
      runFfmpeg: vi.fn(async () => {
        throw new Error("ffmpeg_spawn_failed: permission denied");
      }),
    });

    await expect(deriveVideoText(Buffer.from([1, 2, 3]), d)).rejects.toThrow(/ffmpeg_unavailable/);
    expect(fsMock.rm).toHaveBeenCalled();
  });

  it("lança ffmpeg_timeout quando áudio e frames estouram o prazo do ffmpeg", async () => {
    const d = makeDeps({
      runFfmpeg: vi.fn(async () => {
        throw new Error("ffmpeg_timeout: excedeu 30000ms");
      }),
    });

    await expect(deriveVideoText(Buffer.from([1, 2, 3]), d)).rejects.toThrow(/ffmpeg_timeout/);
    expect(fsMock.rm).toHaveBeenCalled();
  });

  it("lança ffmpeg_timeout em vídeo sem áudio cuja extração de frames estoura o prazo", async () => {
    const d = makeDeps({
      runFfmpeg: vi.fn(async (args: string[]) => {
        if (args.includes("audio.ogg")) throw new Error("ffmpeg_exit_1: Output file does not contain any stream");
        throw new Error("ffmpeg_timeout: excedeu 30000ms");
      }),
    });

    await expect(deriveVideoText(Buffer.from([1, 2, 3]), d)).rejects.toThrow(/ffmpeg_timeout/);
  });

  it("preserva fallback de vídeo mudo (sem faixa de áudio) quando frames funcionam", async () => {
    const d = makeDeps({
      runFfmpeg: vi.fn(async (args: string[]) => {
        if (args.includes("audio.ogg")) throw new Error("ffmpeg_exit_1: Output file does not contain any stream");
        files["frame-01.jpg"] = Buffer.from([7, 8]);
      }),
    });

    const out = await deriveVideoText(Buffer.from([1, 2, 3]), d);
    expect(out).not.toContain("Transcrição");
    expect(out).toContain("Cenas do vídeo:\n- Quadro 1: caixa fechada sobre a mesa");
  });

  it("preserva transcrição quando áudio funciona mesmo que extração de frames dê timeout", async () => {
    const d = makeDeps({
      runFfmpeg: vi.fn(async (args: string[]) => {
        if (args.includes("audio.ogg")) {
          files["audio.ogg"] = Buffer.from([1, 2, 3]);
          return;
        }
        throw new Error("ffmpeg_timeout: excedeu 30000ms");
      }),
    });

    const out = await deriveVideoText(Buffer.from([1, 2, 3]), d);
    expect(out).toBe("Transcrição do áudio do vídeo: olá, segue o vídeo do produto");
  });

  it("mantém retorno vazio quando formato não suportado falha com ffmpeg_exit_1 (sem erro de spawn/timeout)", async () => {
    const d = makeDeps({
      runFfmpeg: vi.fn(async () => {
        throw new Error("ffmpeg_exit_1: Invalid data found when processing input");
      }),
    });

    await expect(deriveVideoText(Buffer.from([1, 2, 3]), d)).resolves.toBe("");
  });

  it("dá curto-circuito imediato em audioFatal.kind === 'unavailable' sem rodar o 2º ffmpeg", async () => {
    const enoent = Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT" });
    const runFfmpeg = vi.fn(async () => {
      throw enoent;
    });
    const d = makeDeps({ runFfmpeg });

    await expect(deriveVideoText(Buffer.from([1, 2, 3]), d)).rejects.toThrow(/ffmpeg_unavailable/);
    expect(runFfmpeg).toHaveBeenCalledTimes(1);
    expect(fsMock.rm).toHaveBeenCalledTimes(1);
  });

  it("propaga erro quando ambas as trilhas (áudio e visão) falham por erro de API", async () => {
    const d = makeDeps({
      transcriber: {
        transcribe: vi.fn(async () => {
          throw new Error("transcription_429");
        }),
      },
      describeImage: vi.fn(async () => {
        throw new Error("vision_503");
      }),
    });

    await expect(deriveVideoText(Buffer.from([1, 2, 3]), d)).rejects.toThrow(
      /video_derive_api_failed.*transcription_429.*vision_503/,
    );
    expect(fsMock.rm).toHaveBeenCalledTimes(1);
  });

  it("propaga erro em vídeo mudo (sem faixa de áudio) quando a visão falha por erro de API", async () => {
    const d = makeDeps({
      runFfmpeg: vi.fn(async (args: string[]) => {
        if (args.includes("audio.ogg")) throw new Error("ffmpeg_exit_1: Output file does not contain any stream");
        files["frame-01.jpg"] = Buffer.from([7, 8]);
      }),
      describeImage: vi.fn(async () => {
        throw new Error("vision_429");
      }),
    });

    await expect(deriveVideoText(Buffer.from([1, 2, 3]), d)).rejects.toThrow(
      /video_derive_api_failed.*vision_429/,
    );
  });

  it("aguarda breve evento close pós-SIGKILL antes de limpar diretório temporário (evita EBUSY)", async () => {
    vi.useFakeTimers();
    const proc1 = new FakeChildProcess();
    const proc2 = new FakeChildProcess();
    let idx = 0;
    const spawnImpl = vi.fn(() => (idx++ === 0 ? proc1 : proc2) as unknown as ChildProcess) as unknown as typeof spawn;
    const runFfmpeg = (args: string[], cwd: string) => defaultRunFfmpeg(args, cwd, { spawnImpl });

    const caught = deriveVideoText(Buffer.from([1, 2, 3]), makeDeps({ runFfmpeg })).catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(FFMPEG_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(FFMPEG_TIMEOUT_MS);

    // Ainda não emitiu close nem atingiu o fallback de 1s -> rm não deve ter rodado ainda
    expect(fsMock.rm).not.toHaveBeenCalled();

    proc1.emit("close", null, "SIGKILL");
    proc2.emit("close", null, "SIGKILL");

    const err = await caught;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/ffmpeg_timeout/);
    expect(fsMock.rm).toHaveBeenCalledTimes(1);
  });

  it("limpa diretório temporário após fallback de 1s se processo morto por SIGKILL nunca emitir close", async () => {
    vi.useFakeTimers();
    expect(FFMPEG_KILL_GRACE_MS).toBe(1_000);
    const proc1 = new FakeChildProcess();
    const proc2 = new FakeChildProcess();
    let idx = 0;
    const spawnImpl = vi.fn(() => (idx++ === 0 ? proc1 : proc2) as unknown as ChildProcess) as unknown as typeof spawn;
    const runFfmpeg = (args: string[], cwd: string) => defaultRunFfmpeg(args, cwd, { spawnImpl });

    const caught = deriveVideoText(Buffer.from([1, 2, 3]), makeDeps({ runFfmpeg })).catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(FFMPEG_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(FFMPEG_TIMEOUT_MS);
    expect(fsMock.rm).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(FFMPEG_KILL_GRACE_MS);

    const err = await caught;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/ffmpeg_timeout/);
    expect(fsMock.rm).toHaveBeenCalledTimes(1);
  });
});
