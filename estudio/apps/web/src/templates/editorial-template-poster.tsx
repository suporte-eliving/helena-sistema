import type { CSSProperties } from "react";
import type { EditorialKind } from "./editorial-scene-kit";

/** Editorial illustration, deliberately labelled as a layout sample, never a completed render. */
export function AgentTemplatePoster({
  sample,
  className,
}: {
  sample: { question: string; highlight: string; kind?: EditorialKind };
  className?: string;
}) {
  const kind = sample.kind ?? "caixinha";
  const paper = ["ensaio", "colagem", "traco"].includes(kind);
  const accent = paper ? "#516e48" : "#b9f443";
  const ink = paper ? "#252923" : "#fafaf6";
  const panel: CSSProperties = {
    position: "absolute",
    left: "7%",
    right: "7%",
    top: "19%",
    padding: "7%",
    color: ink,
  };
  return (
    <div
      className={className}
      aria-label={`Amostra ilustrativa: ${sample.question}`}
      style={{
        aspectRatio: "9/16",
        width: "100%",
        overflow: "hidden",
        position: "relative",
        borderRadius: 12,
        containerType: "inline-size",
        background: paper ? "#efede4" : "#101813",
        color: ink,
      }}
    >
      <div
        style={{
          position: "absolute",
          top: "6%",
          left: "7%",
          fontSize: "3cqw",
          letterSpacing: ".3cqw",
          opacity: 0.65,
        }}
      >
        AMOSTRA DO LAYOUT
      </div>
      {kind === "painel" ? (
        <div style={panel}>
          <Title text={sample.question} />
          <div
            style={{
              display: "flex",
              gap: "8%",
              height: "37cqw",
              alignItems: "end",
              marginTop: "9%",
            }}
          >
            {[48, 80, 62].map((height, i) => (
              <div
                key={i}
                style={{
                  width: "24%",
                  height: `${height}%`,
                  background: accent,
                  opacity: 1 - i * 0.2,
                  borderRadius: "2cqw 2cqw 0 0",
                }}
              />
            ))}
          </div>
          <small style={{ fontSize: "3cqw", opacity: 0.65 }}>
            Exemplo visual · sem dados reais
          </small>
        </div>
      ) : kind === "numero" ? (
        <div style={panel}>
          <div style={{ fontSize: "25cqw", color: accent, fontWeight: 800, lineHeight: 1 }}>Aa</div>
          <Title text={sample.question} />
          <small style={{ fontSize: "3cqw" }}>Valor e fonte na edição</small>
        </div>
      ) : kind === "diorama" ? (
        <div style={panel}>
          <div
            style={{
              height: "42cqw",
              perspective: 600,
              display: "flex",
              gap: "8%",
              justifyContent: "center",
              alignItems: "end",
            }}
          >
            {[1, 1.35, 0.85].map((scale, i) => (
              <div
                key={i}
                style={{
                  width: "22%",
                  height: `${scale * 21}cqw`,
                  background: i === 1 ? accent : "#d6ded3",
                  boxShadow: "8px 8px 0 #34462f",
                  transform: "rotateY(-25deg) rotateX(10deg)",
                }}
              />
            ))}
          </div>
          <Title text={sample.question} />
        </div>
      ) : kind === "quiz" ? (
        <div style={panel}>
          <Title text={sample.question} />
          {["Primeira alternativa", "Segunda alternativa", "Terceira alternativa"].map((t, i) => (
            <div
              key={t}
              style={{
                padding: "6%",
                border: `1px solid ${i === 1 ? accent : "#ffffff40"}`,
                borderRadius: "3cqw",
                fontSize: "4cqw",
                marginTop: "8%",
                boxShadow: "0 4px #0006",
              }}
            >
              {String.fromCharCode(65 + i)} · {t} {i === 1 ? "✓" : ""}
            </div>
          ))}
        </div>
      ) : kind === "codigo" ? (
        <div
          style={{
            ...panel,
            border: "1px solid #7cad7466",
            borderRadius: "3cqw",
            fontFamily: "monospace",
          }}
        >
          <div style={{ fontSize: "4cqw", color: accent, paddingBottom: "12%" }}>● ● ●</div>
          <Title text={`› ${sample.question}`} />
          <div style={{ fontSize: "5cqw", color: accent, marginTop: "10%" }}>_</div>
        </div>
      ) : kind === "colagem" ? (
        <div style={panel}>
          <div
            style={{
              background: ink,
              color: "#f8f6ee",
              padding: "8%",
              transform: "rotate(-4deg)",
              boxShadow: "5px 6px #516e4850",
            }}
          >
            <Title text={sample.question} />
          </div>
          <div
            style={{
              background: accent,
              color: "#fff",
              fontSize: "5cqw",
              padding: "7%",
              marginTop: "12%",
              transform: "rotate(3deg)",
            }}
          >
            {sample.highlight}
          </div>
        </div>
      ) : kind === "fintech" ? (
        <div style={panel}>
          <div
            style={{
              background: "#263329",
              borderRadius: "5cqw",
              padding: "10%",
              border: `1px solid ${accent}66`,
              boxShadow: "0 15px 30px #0005",
            }}
          >
            <div style={{ fontSize: "4cqw", color: accent, marginBottom: "10%" }}>↗</div>
            <Title text={sample.question} />
          </div>
          <div
            style={{
              marginTop: "10%",
              marginLeft: "15%",
              border: "1px solid #ffffff40",
              padding: "8%",
              borderRadius: "3cqw",
              fontSize: "4cqw",
            }}
          >
            {sample.highlight}
          </div>
        </div>
      ) : (
        <div
          style={{
            ...panel,
            ...(kind === "caixinha"
              ? { background: "#202c22", borderRadius: "5cqw", border: "1px solid #ffffff30" }
              : {}),
            ...(kind === "filme"
              ? {
                  borderLeft: "6px dotted #fafaf660",
                  borderRight: "6px dotted #fafaf660",
                  padding: "10%",
                }
              : {}),
          }}
        >
          {["manchete", "minimal", "ensaio"].includes(kind) && (
            <div
              style={{
                width: kind === "manchete" ? "100%" : "26%",
                height: "1.5cqw",
                background: accent,
                marginBottom: "12%",
              }}
            />
          )}
          {kind === "caixinha" && (
            <div
              style={{
                fontSize: "3cqw",
                letterSpacing: ".3cqw",
                color: accent,
                marginBottom: "10%",
              }}
            >
              PERGUNTA
            </div>
          )}
          <div
            style={{
              fontFamily: ["ensaio", "traco", "filme"].includes(kind) ? "Georgia,serif" : "inherit",
              fontStyle: kind === "traco" ? "italic" : "normal",
            }}
          >
            <Title text={sample.question} />
          </div>
          {kind === "traco" && (
            <svg viewBox="0 0 100 20" style={{ width: "100%", height: "10cqw" }}>
              <path d="M2 15 Q40 2 98 8" stroke={accent} strokeWidth="2" fill="none" />
            </svg>
          )}
          <p style={{ fontSize: "4cqw", lineHeight: 1.4, opacity: 0.75, marginTop: "12%" }}>
            {sample.highlight}
          </p>
          {kind === "demo" && (
            <div style={{ fontSize: "18cqw", textAlign: "right", color: accent }}>↘ ◎</div>
          )}
        </div>
      )}
      <div
        style={{
          position: "absolute",
          left: "7%",
          right: "7%",
          bottom: "8%",
          height: "1px",
          background: ink,
          opacity: 0.18,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: "7%",
          right: "7%",
          bottom: "4%",
          fontSize: "2.8cqw",
          opacity: 0.6,
        }}
      >
        As cores e os textos seguem sua marca.
      </div>
    </div>
  );
}
function Title({ text }: { text: string }) {
  return (
    <div
      style={{
        fontSize: "8cqw",
        lineHeight: 1.06,
        fontWeight: 750,
        letterSpacing: "-.25cqw",
        overflowWrap: "anywhere",
      }}
    >
      {text}
    </div>
  );
}
