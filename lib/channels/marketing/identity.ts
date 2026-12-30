/**
 * Reconciliação determinística de identidade social canônica entre provedores (Zernio e Maton).
 *
 * REGRA DE SEGURANÇA E INTEGRIDADE:
 * - Identidades canônicas NUNCA são deduzidas a partir de `displayName` nem de rótulos editáveis.
 * - Somente identificadores nativos imutáveis (ou `vanityName` explicitamente verificado pela API
 *   oficial do LinkedIn para perfis pessoais) geram `canonicalIdentityKey`.
 * - Quando um conector retorna apenas IDs escopados por aplicativo OAuth (ex.: `person.id` do
 *   LinkedIn sem `vanityName`, ou `open_id` do TikTok), `resolveCanonicalSocialIdentity` retorna
 *   `null` e preserva `nativePlatformId` separadamente.
 */

export interface SocialIdentityInput {
  provider?: "zernio" | "maton" | string | null;
  network: string;
  accountType?: string | null;
  nativePlatformId?: string | number | null;
  platformUserId?: string | number | null;
  vanityName?: string | null;
  placeId?: string | null;
  locationResourceName?: string | null;
  chatId?: string | number | null;
  channelId?: string | null;
  boardId?: string | null;
  did?: string | null;
  handle?: string | null;
  /** Aceito apenas por conveniência estrutural; JAMAIS utilizado para deduzir identidade. */
  displayName?: string | null;
}

function cleanScalar(value: string | number | null | undefined): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(Math.trunc(value)) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

/** Normaliza o identificador de rede para o vocabulário canônico do módulo de Marketing. */
export function normalizeMarketingNetwork(rawNetwork: string): string {
  const normalized = rawNetwork.trim().toLowerCase();
  switch (normalized) {
    case "facebook":
    case "facebook-page":
    case "facebook-pages":
      return "facebook";
    case "linkedin":
    case "linkedin-community-management":
      return "linkedin";
    case "googlebusiness":
    case "google-business-profile":
    case "google_business":
    case "gbp":
      return "googlebusiness";
    case "twitter":
    case "x":
      return "twitter";
    default:
      return normalized;
  }
}

/**
 * Extrai o ID numérico de uma organização LinkedIn a partir de URN (`urn:li:organization:123`
 * ou `urn:li:company:123`) ou string numérica quando `accountType` é organizacional.
 */
export function extractLinkedInOrganizationId(
  rawValue: string | null,
  isOrganizationContext: boolean,
): string | null {
  if (!rawValue) return null;
  const urnMatch = /^urn:li:(?:organization|company):(\d+)$/i.exec(rawValue);
  if (urnMatch?.[1]) return urnMatch[1];
  if (isOrganizationContext && /^\d+$/.test(rawValue)) return rawValue;
  return null;
}

/**
 * Extrai o identificador imutável `{loc}` de recursos do Perfil da Empresa no Google,
 * normalizando tanto `accounts/{acc}/locations/{loc}` quanto `locations/{loc}`,
 * de modo que administradores diferentes da mesma ficha apontem para a mesma chave canônica.
 */
export function extractGbpLocationId(
  rawValue: string | null,
  isLocationContext = false,
): string | null {
  if (!rawValue) return null;
  const resourceMatch = /^(?:accounts\/[^/\s]+\/)?locations\/([A-Za-z0-9_-]+)$/i.exec(rawValue);
  if (resourceMatch?.[1]) return resourceMatch[1];
  if (isLocationContext && /^\d+$/.test(rawValue)) return rawValue;
  return null;
}

/** Extrai e preserva o identificador nativo bruto informado pelo provedor para auditoria/envio. */
export function extractNativePlatformId(input: SocialIdentityInput): string | null {
  return (
    cleanScalar(input.nativePlatformId) ??
    cleanScalar(input.platformUserId) ??
    cleanScalar(input.locationResourceName) ??
    cleanScalar(input.channelId) ??
    cleanScalar(input.chatId) ??
    cleanScalar(input.did) ??
    cleanScalar(input.boardId) ??
    cleanScalar(input.placeId) ??
    null
  );
}

/**
 * Resolve a chave canônica de identidade social (`canonicalIdentityKey`) para impedir
 * publicações duplicadas quando a mesma conta social está conectada por Zernio e Maton
 * (ou por múltiplas chaves de provedores).
 *
 * Retorna `null` sempre que não houver identificador nativo imutável comprovado.
 */
export function resolveCanonicalSocialIdentity(input: SocialIdentityInput): string | null {
  const network = normalizeMarketingNetwork(input.network || "");
  const accountType = cleanScalar(input.accountType)?.toLowerCase() ?? null;
  const rawId = cleanScalar(input.nativePlatformId) ?? cleanScalar(input.platformUserId);

  switch (network) {
    case "facebook": {
      if (accountType === "personal" || accountType === "user") return null;
      if (!rawId) return null;
      const cleaned = rawId.replace(/^page:/i, "");
      if (/^\d+$/.test(cleaned)) {
        return `facebook:page:${cleaned}`;
      }
      return null;
    }

    case "linkedin": {
      const isOrgContext =
        accountType === "organization" ||
        accountType === "company" ||
        input.network.trim().toLowerCase() === "linkedin-community-management";

      // Perfis explicitamente pessoais nunca são interpretados como organização
      if (accountType !== "personal") {
        const orgId = extractLinkedInOrganizationId(rawId, isOrgContext);
        if (orgId) {
          return `linkedin:organization:${orgId}`;
        }
      }

      // Perfil pessoal: person.id do LinkedIn varia entre apps OAuth diferentes.
      // Somente vanityName verificado pela API oficial reconcilia entre provedores.
      const vanity = cleanScalar(input.vanityName)?.replace(/^@/, "").toLowerCase() ?? null;
      if (vanity && /^[a-z0-9-]{3,100}$/.test(vanity)) {
        return `linkedin:vanity:${vanity}`;
      }
      return null;
    }

    case "googlebusiness": {
      const locationSource = cleanScalar(input.locationResourceName) ?? rawId;
      const isLocationCtx =
        accountType === "location" || Boolean(cleanScalar(input.locationResourceName));
      const locationId = extractGbpLocationId(locationSource, isLocationCtx);
      if (locationId) {
        return `gbp:location:${locationId}`;
      }

      const placeId = cleanScalar(input.placeId);
      if (placeId && /^[A-Za-z0-9_-]{8,200}$/.test(placeId) && !/\s/.test(placeId)) {
        return `gbp:place:${placeId}`;
      }
      return null;
    }

    case "youtube": {
      const channelCandidate = cleanScalar(input.channelId) ?? rawId;
      if (channelCandidate && /^UC[A-Za-z0-9_-]{2,64}$/.test(channelCandidate)) {
        return `youtube:channel:${channelCandidate}`;
      }
      return null;
    }

    case "telegram": {
      const explicitChat = cleanScalar(input.chatId);
      if (explicitChat && /^-?\d+$/.test(explicitChat) && accountType !== "bot") {
        return `telegram:chat:${explicitChat}`;
      }
      if (explicitChat && /^-\d+$/.test(explicitChat)) {
        return `telegram:chat:${explicitChat}`;
      }
      // Bot isolado (getMe) sem chat resolvido tem ID positivo do bot, não do canal.
      if (accountType === "bot") {
        return null;
      }
      if (rawId && /^-\d+$/.test(rawId)) {
        return `telegram:chat:${rawId}`;
      }
      if (
        rawId &&
        /^-?\d+$/.test(rawId) &&
        (accountType === "channel" || accountType === "group" || accountType === "supergroup")
      ) {
        return `telegram:chat:${rawId}`;
      }
      return null;
    }

    case "instagram": {
      if (rawId && /^\d+$/.test(rawId)) {
        return `instagram:ig_user:${rawId}`;
      }
      return null;
    }

    case "twitter": {
      const cleaned = rawId?.replace(/^tw:/i, "") ?? null;
      if (cleaned && /^\d+$/.test(cleaned)) {
        return `twitter:user:${cleaned}`;
      }
      return null;
    }

    case "bluesky": {
      const handleAsDid =
        typeof input.handle === "string" && input.handle.trim().toLowerCase().startsWith("did:")
          ? input.handle.trim()
          : null;
      const didCandidate = cleanScalar(input.did) ?? rawId ?? handleAsDid;
      if (didCandidate && /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/i.test(didCandidate)) {
        return `bluesky:did:${didCandidate}`;
      }
      return null;
    }

    case "pinterest": {
      const explicitBoard = cleanScalar(input.boardId);
      if (explicitBoard && /^[A-Za-z0-9_-]+$/.test(explicitBoard) && !/\s/.test(explicitBoard)) {
        return `pinterest:board:${explicitBoard}`;
      }
      if (accountType === "board" && rawId && /^\d+$/.test(rawId)) {
        return `pinterest:board:${rawId}`;
      }
      return null;
    }

    default:
      return null;
  }
}
