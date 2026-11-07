import { notFound } from "next/navigation";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O Estúdio de Conteúdo é módulo opcional da instalação, desligado por padrão.
 * Desligado, a tela não existe para nenhuma empresa: quem liga é quem
 * administra o servidor, em `/admin/sistema`.
 */
export default async function EstudioLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!(await moduloLigado(createAdminClient(), "estudio_conteudo"))) {
    notFound();
  }
  return children;
}

