/**
 * O DESENHO da marca do produto (Helena - eLiving) — símbolo e logotipo — como geometria pura.
 *
 * Mantido inline para acompanhar o tema claro/escuro sem depender de rede no
 * favicon (`app/icon.tsx`) nem conflitar com o contrato de `<img>` de marca customizada.
 */

/** Glifo com a transformação que o posiciona no `viewBox` do logotipo. */
export type Glifo = { readonly transform: string; readonly d: string };

const HORIZONTE_CIRCULAR = "M108 14C159.9 14 202 56.1 202 108C202 159.9 159.9 202 108 202C56.1 202 14 159.9 14 108C14 56.1 56.1 14 108 14Z M108 26C62.7 26 26 62.7 26 108C26 153.3 62.7 190 108 190C153.3 190 190 153.3 190 108C190 62.7 153.3 26 108 26Z M34 114Q70 104 86 105A22 22 0 0 1 130 105Q146 104 182 114Q146 110 108 110Q70 110 34 114Z M54 176C76 154 118 144 118 131C118 122 86 120 86 114C86 110 98 108 108 108C114 108 103 111 103 114C103 118 144 122 144 137C144 154 112 172 94 186Z";

/** O símbolo: círculo de horizonte, sol nascente e caminho iluminado. Quadrado de 216. */
export const SIMBOLO = {
  viewBox: "0 0 216 216",
  transform: "translate(0 0)",
  d: HORIZONTE_CIRCULAR,
  modulo: { x: 104, y: 92, width: 8, height: 8, rx: 4 },
} as const;

/**
 * O logotipo: símbolo + "Helena" + "- eLiving", com o texto já convertido em
 * caminhos — não depende de fonte instalada nem de `@font-face`.
 */
export const LOGOTIPO = {
  viewBox: "0 0 1062 216",
  /** Proporção largura/altura do `viewBox`, para dimensionar por altura. */
  proporcao: 1062 / 216,
  simbolo: { transform: "translate(4 0) scale(1)", d: HORIZONTE_CIRCULAR, modulo: SIMBOLO.modulo },
  nome: [
    {
        "transform": "translate(232 144) scale(0.05718 -0.05718)",
        "d": "M1405 0L1081 0L1081 584L487 584L487 0L164 0L164 1434L487 1434L487 862L1081 862L1081 1434L1405 1434Z"
    },
    {
        "transform": "translate(321.72 144) scale(0.05718 -0.05718)",
        "d": "M1053 422L385 422Q401 199 666 199Q835 199 963 279L963 51Q821 -25 594 -25Q346 -25 209 112.5Q72 250 72 496Q72 751 220 900Q368 1049 584 1049Q808 1049 930.5 916Q1053 783 1053 555ZM760 616Q760 836 582 836Q506 836 450.5 773Q395 710 383 616Z"
    },
    {
        "transform": "translate(385.08 144) scale(0.05718 -0.05718)",
        "d": "M449 0L133 0L133 1516L449 1516Z"
    },
    {
        "transform": "translate(418.36 144) scale(0.05718 -0.05718)",
        "d": "M1053 422L385 422Q401 199 666 199Q835 199 963 279L963 51Q821 -25 594 -25Q346 -25 209 112.5Q72 250 72 496Q72 751 220 900Q368 1049 584 1049Q808 1049 930.5 916Q1053 783 1053 555ZM760 616Q760 836 582 836Q506 836 450.5 773Q395 710 383 616Z"
    },
    {
        "transform": "translate(481.72 144) scale(0.05718 -0.05718)",
        "d": "M1122 0L807 0L807 569Q807 807 637 807Q555 807 502 744Q449 681 449 584L449 0L133 0L133 1024L449 1024L449 862L453 862Q566 1049 782 1049Q1122 1049 1122 627Z"
    },
    {
        "transform": "translate(552.57 144) scale(0.05718 -0.05718)",
        "d": "M985 0L686 0L686 147L682 147Q579 -25 377 -25Q228 -25 142.5 59.5Q57 144 57 285Q57 583 410 629L688 666Q688 834 506 834Q323 834 158 725L158 963Q224 997 338.5 1023Q453 1049 547 1049Q985 1049 985 612ZM688 416L688 485L502 461Q348 441 348 322Q348 268 385.5 233.5Q423 199 487 199Q576 199 632 260.5Q688 322 688 416Z"
    }
] as readonly Glifo[],
  sufixo: [
    {
        "transform": "translate(635.58 144) scale(0.05021 -0.05021)",
        "d": "M690 474L144 474L144 645L690 645Z"
    },
    {
        "transform": "translate(705.17 144) scale(0.05021 -0.05021)",
        "d": "M1018 449L320 449Q324 307 407.5 230Q491 153 637 153Q801 153 938 251L938 64Q798 -24 568 -24Q342 -24 213.5 115.5Q85 255 85 508Q85 747 226.5 897.5Q368 1048 578 1048Q788 1048 903 913Q1018 778 1018 538ZM794 613Q793 738 735 807.5Q677 877 575 877Q475 877 405.5 804Q336 731 320 613Z"
    },
    {
        "transform": "translate(759.8 144) scale(0.05021 -0.05021)",
        "d": "M971 0L177 0L177 1434L415 1434L415 201L971 201Z"
    },
    {
        "transform": "translate(810.06 144) scale(0.05021 -0.05021)",
        "d": "M268 1239Q211 1239 170.5 1276Q130 1313 130 1370Q130 1427 170.5 1465Q211 1503 268 1503Q327 1503 368 1465Q409 1427 409 1370Q409 1316 368 1277.5Q327 1239 268 1239ZM383 0L151 0L151 1024L383 1024Z"
    },
    {
        "transform": "translate(836.92 144) scale(0.05021 -0.05021)",
        "d": "M1033 1024L637 0L386 0L9 1024L261 1024L488 308Q514 229 520 170L523 170Q532 244 551 304L789 1024Z"
    },
    {
        "transform": "translate(889.09 144) scale(0.05021 -0.05021)",
        "d": "M268 1239Q211 1239 170.5 1276Q130 1313 130 1370Q130 1427 170.5 1465Q211 1503 268 1503Q327 1503 368 1465Q409 1427 409 1370Q409 1316 368 1277.5Q327 1239 268 1239ZM383 0L151 0L151 1024L383 1024Z"
    },
    {
        "transform": "translate(915.95 144) scale(0.05021 -0.05021)",
        "d": "M1063 0L831 0L831 577Q831 864 628 864Q522 864 453 784.5Q384 705 384 584L384 0L151 0L151 1024L384 1024L384 854L388 854Q503 1048 720 1048Q887 1048 975 939.5Q1063 831 1063 626Z"
    },
    {
        "transform": "translate(975.95 144) scale(0.05021 -0.05021)",
        "d": "M1083 82Q1083 -482 516 -482Q316 -482 167 -415L167 -203Q335 -299 486 -299Q851 -299 851 60L851 172L847 172Q732 -24 501 -24Q314 -24 199.5 112.5Q85 249 85 479Q85 740 208 894Q331 1048 546 1048Q749 1048 847 882L851 882L851 1024L1083 1024ZM853 469L853 602Q853 710 781.5 786.5Q710 863 603 863Q471 863 396.5 765.5Q322 668 322 493Q322 342 393.5 251.5Q465 161 583 161Q703 161 778 247.5Q853 334 853 469Z"
    }
] as readonly Glifo[],
} as const;

/**
 * As cores da marca do produto, por tema — azul oceano e marinho no claro,
 * azul celeste, gelo e âmbar solar no escuro.
 */
export const CORES_DA_MARCA = {
  claro: { simbolo: "#0284c7", nome: "#0f172a", sufixo: "#0369a1" },
  escuro: { simbolo: "#38bdf8", nome: "#f8fafc", sufixo: "#fbbf24" },
} as const;
