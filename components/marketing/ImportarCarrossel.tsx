"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { listarCarrosseis, lerCarrossel } from "./carrossel-local";

type CarrosselLido = Awaited<ReturnType<typeof lerCarrossel>>;
type Pasta = ReturnType<typeof listarCarrosseis>[number];

type Props = {
  empresa: string;
  marca: string;
  bloqueio: string | null;
  ocupado: boolean;
  aoImportar: (dados: CarrosselLido) => Promise<boolean>;
};

export function ImportarCarrossel({ empresa, marca, bloqueio, ocupado, aoImportar }: Props) {
  // O compositor também remonta este componente pela identidade da empresa e da marca.
  return (
    <EscolherPasta key={JSON.stringify([empresa, marca])} empresa={empresa} marca={marca}
      bloqueio={bloqueio} ocupado={ocupado} aoImportar={aoImportar} />
  );
}

function EscolherPasta({ empresa, marca, bloqueio, ocupado, aoImportar }: Props) {
  const t = useT();
  const id = useId();
  const campo = useRef<HTMLInputElement>(null);
  const emCurso = useRef(false);
  const [pastas, setPastas] = useState<Pasta[] | null>(null);
  const [caminho, setCaminho] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [falha, setFalha] = useState(false);
  const pasta = caminho ? pastas?.find((item) => item.caminho === caminho) : undefined;
  const travado = ocupado || enviando;

  function trocarPasta(lista: Pasta[] | null) {
    setCaminho("");
    setPastas(lista);
    setFalha(false);
  }

  async function importar(dados: CarrosselLido) {
    if (emCurso.current || travado || bloqueio !== null || !pasta) return;
    emCurso.current = true;
    setEnviando(true);
    setFalha(false);
    try {
      if (await aoImportar(dados)) trocarPasta(null);
      else setFalha(true);
    } catch {
      setFalha(true);
    } finally {
      emCurso.current = false;
      setEnviando(false);
    }
  }

  return (
    <section aria-labelledby={id} className="min-w-0 space-y-3 rounded-lg border bg-background p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id={id} className="text-sm font-semibold text-foreground">{t("Carrossel do computador")}</h4>
        <div className="flex flex-wrap gap-2">
          <input
            ref={(elemento) => {
              elemento?.setAttribute("webkitdirectory", "");
              campo.current = elemento;
            }}
            type="file"
            multiple
            className="hidden"
            aria-label={t("Escolher pasta")}
            disabled={travado}
            onChange={(evento) => {
              const entrada = evento.currentTarget;
              try {
                if (!travado && !emCurso.current && entrada.files?.length) {
                  trocarPasta(listarCarrosseis(entrada.files));
                }
              } catch {
                trocarPasta([]);
              } finally {
                entrada.value = "";
              }
            }}
          />
          <Button type="button" size="sm" variant="outline" disabled={travado} onClick={() => campo.current?.click()}>
            {t("Escolher pasta")}
          </Button>
          {pastas !== null && (
            <Button type="button" size="sm" variant="ghost" disabled={travado} onClick={() => trocarPasta(null)}>
              {t("Descartar prévia")}
            </Button>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t("Selecione a pasta extraída com quatro fotos JPG numeradas de 01 a 04 e Legenda.txt por carrossel.")}
      </p>
      {bloqueio !== null && <p role="status" className="text-xs text-error">{bloqueio}</p>}
      {pastas?.length === 0 && <PastaInvalida />}
      {pastas && pastas.length > 0 && (
        <div className="space-y-1.5">
          <Label htmlFor={id + "-titulo"}>{t("Título do carrossel")}</Label>
          <select
            id={id + "-titulo"}
            className="h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            value={caminho}
            disabled={travado}
            onChange={(evento) => {
              if (travado || emCurso.current) return;
              setCaminho(evento.currentTarget.value);
              setFalha(false);
            }}
          >
            <option value="">{t("Escolha um título")}</option>
            {pastas.map((item) => (
              <option key={item.caminho} value={item.caminho}>{item.titulo}</option>
            ))}
          </select>
        </div>
      )}
      {pasta && (
        <Previa key={pasta.caminho} pasta={pasta} empresa={empresa} marca={marca}
          impedido={travado || bloqueio !== null} enviando={enviando} importar={importar} />
      )}
      {falha && (
        <p role="alert" className="text-xs text-error">
          {t("Não foi possível concluir a importação. Verifique a biblioteca antes de tentar novamente.")}
        </p>
      )}
    </section>
  );
}

function PastaInvalida() {
  const t = useT();
  return (
    <p role="alert" className="text-xs text-error">
      {t("Nenhum carrossel válido nesta pasta. Confira os arquivos e a numeração.")}
    </p>
  );
}

type Estado = null | "foto" | "legenda" | "pasta" | { dados: CarrosselLido; urls: string[] };

function Previa({ pasta, empresa, marca, impedido, enviando, importar }: {
  pasta: Pasta;
  empresa: string;
  marca: string;
  impedido: boolean;
  enviando: boolean;
  importar: (dados: CarrosselLido) => Promise<void>;
}) {
  const t = useT();
  const [estado, setEstado] = useState<Estado>(null);
  const [visiveis, setVisiveis] = useState<number[]>([]);

  useEffect(() => {
    let atual = true;
    const urls: string[] = [];
    function liberar() {
      for (const url of urls.splice(0)) URL.revokeObjectURL(url);
    }
    async function abrir() {
      try {
        const dados = await lerCarrossel(pasta);
        if (!atual) return;
        if (dados.fotos.length !== 4 || dados.dimensoes.length !== 4) {
          setEstado("foto");
          return;
        }
        for (const foto of dados.fotos) urls.push(URL.createObjectURL(foto));
        setEstado({ dados, urls: [...urls] });
      } catch (erro) {
        liberar();
        if (!atual) return;
        const codigo = erro instanceof Error ? erro.message : "";
        setEstado(codigo === "CARROSSEL_LEGENDA" ? "legenda" : codigo === "CARROSSEL_PASTA" ? "pasta" : "foto");
      }
    }
    void abrir();
    return () => {
      atual = false;
      liberar();
    };
  }, [pasta]);

  if (estado === null) return <p role="status" className="text-xs">{t("Lendo a prévia local…")}</p>;
  if (estado === "pasta") return <PastaInvalida />;
  if (estado === "legenda" || estado === "foto") {
    return (
      <p role="alert" className="text-xs text-error">
        {estado === "legenda"
          ? t("Não foi possível ler a legenda. Confira o arquivo Legenda.txt.")
          : t("Não foi possível ler as quatro fotos. Confira os arquivos JPG e tente novamente.")}
      </p>
    );
  }

  const { dados, urls } = estado;
  const desabilitado = impedido || visiveis.length !== 4;
  return (
    <div className="min-w-0 space-y-3">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {urls.map((url, i) => (
          <li className="min-w-0 space-y-1" key={url}>
            {/* A URL de objeto existe apenas no navegador, sem otimizador remoto. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={url}
              alt={t("Foto") + " " + (i + 1)}
              className="aspect-[4/5] w-full rounded-md border bg-muted object-contain"
              onLoad={() => setVisiveis((v) => v.includes(i) ? v : [...v, i])}
              onError={() => setEstado("foto")}
            />
            <p className="text-center text-xs tabular-nums text-muted-foreground">
              {String(i + 1).padStart(2, "0")} · {dados.dimensoes[i]?.width} × {dados.dimensoes[i]?.height}
            </p>
          </li>
        ))}
      </ol>
      <div className="space-y-1">
        <p className="text-xs font-semibold">{t("Legenda")}</p>
        <p dir="auto" className="max-h-40 overflow-y-auto rounded-md border p-2 text-sm whitespace-pre-wrap break-words">
          {dados.legenda}
        </p>
      </div>
      <div className="space-y-2 rounded-md border bg-muted/30 p-3 text-xs">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          <dt className="text-muted-foreground">{t("Empresa")}</dt>
          <dd className="font-medium break-words">{empresa}</dd>
          <dt className="text-muted-foreground">{t("Marca")}</dt>
          <dd className="font-medium break-words">{marca}</dd>
        </dl>
        <Confirmar key={desabilitado ? "pausa" : "revisao"} desabilitado={desabilitado}
          enviando={enviando} aoConfirmar={() => void importar(dados)} />
      </div>
    </div>
  );
}

function Confirmar({ desabilitado, enviando, aoConfirmar }: {
  desabilitado: boolean;
  enviando: boolean;
  aoConfirmar: () => void;
}) {
  const t = useT();
  const [revisado, setRevisado] = useState(false);
  return (
    <>
      <label className="flex items-start gap-2 leading-relaxed">
        <input type="checkbox" className="mt-1 shrink-0" disabled={desabilitado}
          checked={revisado} onChange={(evento) => setRevisado(evento.currentTarget.checked)} />
        <span>
          {t("Revisei a ordem das fotos, a legenda, a empresa e a marca. Autorizo enviar estas quatro fotos para a biblioteca privada e usar este carrossel em um único rascunho.")}
        </span>
      </label>
      <p className="text-muted-foreground">{t("A publicação ainda exige aprovação.")}</p>
      <Button type="button" size="sm" disabled={desabilitado || !revisado}
        onClick={() => {
          if (desabilitado || !revisado) return;
          setRevisado(false);
          aoConfirmar();
        }}>
        {enviando ? t("Importando…") : t("Importar para o rascunho")}
      </Button>
    </>
  );
}
