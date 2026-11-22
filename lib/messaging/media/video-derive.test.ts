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
});
