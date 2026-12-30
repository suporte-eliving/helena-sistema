/** O Drive oferece este identificador de conteúdo para arquivos binários.
 * Usado só para comparar a versão revisada com os bytes recebidos. */
export function versaoDoDrive(md5?: string | null): string | null {
  return typeof md5 === "string" && /^[0-9a-f]{32}$/i.test(md5) ? md5.toLowerCase() : null;
}

export const REVER_RESPONSAVEL =
  "Não foi possível confirmar o acesso de quem aprovou o vídeo. Confira os destinos e aprove novamente para assumir o envio.";

export const REVISAR_ARQUIVO =
  "O arquivo mudou ou está sem versão confirmada no Drive. Sincronize a pasta ou confira o arquivo na revisão individual antes de aprovar.";
export const PRESERVAR_PARCIAL =
  "Não foi possível confirmar o arquivo original do Drive. Confira as entregas já registradas antes de selecionar uma nova versão.";

export const ABRIR_REVISAO =
  "Confira a versão do arquivo em Vídeos e imagens e aprove o vídeo individualmente.";

type ReferenciaDrive = { drive_md5?: string | null; last_error?: string | null; status: string };

/** Mesmo após a sincronização, não aprovar em lote uma versão que mudou. */
export function requerConferenciaDoDrive(video: ReferenciaDrive): boolean {
  return !versaoDoDrive(video.drive_md5) ||
    (video.status === "failed" && (video.last_error === REVISAR_ARQUIVO || video.last_error === PRESERVAR_PARCIAL));
}

export function requerRevisaoIndividual(video: ReferenciaDrive): boolean {
  return requerConferenciaDoDrive(video) || video.last_error === REVISAR_ARQUIVO ||
    video.last_error === PRESERVAR_PARCIAL;
}
