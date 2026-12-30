#!/usr/bin/env bash
# Backup do Postgres (Supabase) do DeskcommCRM — schema public completo
# (CRM + harness do agente). Roda no host ou num cron da VPS:
#   0 3 * * * /path/repo/scripts/backup-db.sh /var/backups/deskcomm
# Requer: pg_dump e pg_restore no PATH (major compatível) e a conexão do DONO no .env/.env.local — com a do app o dump sai parcial e sai verde.
set -euo pipefail

DIR="${1:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

URL="${SUPABASE_DB_ADMIN_URL:-${SUPABASE_DB_URL:-}}"
if [ -z "$URL" ]; then
  for f in "$ROOT/.env.local" "$ROOT/.env"; do
    if [ -f "$f" ]; then
      URL=$(grep -E '^SUPABASE_DB_ADMIN_URL=' "$f" | head -1 | cut -d= -f2- || true)
      if [ -z "$URL" ]; then URL=$(grep -E '^SUPABASE_DB_URL=' "$f" | head -1 | cut -d= -f2- || true); fi
      [ -n "$URL" ] && break
    fi
  done
fi
[ -n "$URL" ] || { echo "FATAL: SUPABASE_DB_ADMIN_URL/SUPABASE_DB_URL ausente (env ou .env/.env.local)" >&2; exit 1; }

# O arquivo contém dados do schema public. Só o dono deve lê-lo.
[[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || { echo "RETENTION_DAYS deve ser um número de dias" >&2; exit 1; }
umask 077
mkdir -p "$DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="$DIR/deskcomm-$STAMP.dump"
# Só publicar uma cópia quando o pg_dump terminar e o índice puder ser lido.
# Restaurar com --no-owner conserva as permissões dos papéis da instalação.
parcial="$(mktemp "$DIR/.deskcomm-$STAMP.XXXXXXXX")"
trap 'rm -f -- "$parcial"' EXIT
pg_dump "$URL" --format=custom --schema=public --no-owner --file="$parcial"
[ -s "$parcial" ] && pg_restore --list "$parcial" >/dev/null || {
  echo "Não consegui ler o índice do backup. A cópia anterior foi preservada." >&2
  exit 1
}
mv -n -- "$parcial" "$OUT"
[ ! -e "$parcial" ] || { echo "Já há uma cópia com esse horário. Mantive a anterior." >&2; exit 1; }
trap - EXIT
echo "backup ok: $OUT ($(du -h "$OUT" | cut -f1))"

# retenção: apaga dumps mais velhos que RETENTION_DAYS
find "$DIR" -maxdepth 1 -type f -name 'deskcomm-*.dump' -mtime +"$RETENTION_DAYS" -delete
echo "retenção aplicada (${RETENTION_DAYS}d)"
