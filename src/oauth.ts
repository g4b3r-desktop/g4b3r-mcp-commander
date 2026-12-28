import { errors, createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export type OAuthConfig = {
  issuer: string;
  audience: string;
  resource: string;
  resourceMetadataUrl: string;
};

export function createOAuthConfig(env: NodeJS.ProcessEnv): OAuthConfig | undefined {
  const issuerValue = env.AUTH0_ISSUER;
  const audience = env.AUTH0_AUDIENCE;
  const resourceValue = env.MCP_PUBLIC_URL;
  const configuredValues = [issuerValue, audience, resourceValue].filter(Boolean).length;
  if (configuredValues === 0) return undefined;
  if (configuredValues !== 3) {
    throw new Error("AUTH0_ISSUER, AUTH0_AUDIENCE e MCP_PUBLIC_URL precisam ser configurados juntos.");
  }

  const issuerUrl = new URL(issuerValue!);
  const resourceUrl = new URL(resourceValue!);
  if (issuerUrl.protocol !== "https:" || issuerUrl.pathname !== "/" || issuerUrl.search || issuerUrl.hash) {
    throw new Error("AUTH0_ISSUER deve ser a URL HTTPS raiz do tenant Auth0.");
  }
  if (resourceUrl.protocol !== "https:" || resourceUrl.pathname !== "/mcp" || resourceUrl.search || resourceUrl.hash) {
    throw new Error("MCP_PUBLIC_URL deve ser a URL HTTPS pública terminada exatamente em /mcp.");
  }
  if (!audience!.trim() || audience !== audience!.trim()) throw new Error("AUTH0_AUDIENCE não pode estar vazio nem conter espaços extras.");
  if (audience !== resourceUrl.toString()) {
    throw new Error("AUTH0_AUDIENCE deve ser igual a MCP_PUBLIC_URL para vincular o token ao recurso MCP.");
  }

  return {
    issuer: issuerUrl.toString(),
    audience: audience!,
    resource: resourceUrl.toString(),
    resourceMetadataUrl: new URL("/.well-known/oauth-protected-resource/mcp", resourceUrl).toString(),
  };
}

export function createOAuthVerifier(
  config: OAuthConfig,
  getKey: JWTVerifyGetKey = createRemoteJWKSet(new URL(".well-known/jwks.json", config.issuer)),
): (token: string) => Promise<boolean> {
  return async (token) => {
    try {
      await jwtVerify(token, getKey, {
        issuer: config.issuer,
        audience: config.audience,
        algorithms: ["RS256"],
      });
      return true;
    } catch (error) {
      if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || error instanceof errors.JWKSMultipleMatchingKeys) {
        throw error;
      }
      if (error instanceof errors.JOSEError) return false;
      throw error;
    }
  };
}

export function protectedResourceMetadata(config: OAuthConfig) {
  return {
    resource: config.resource,
    authorization_servers: [config.issuer],
    bearer_methods_supported: ["header"],
    resource_signing_alg_values_supported: ["RS256"],
  };
}

export function oauthChallenge(config: OAuthConfig): string {
  return `Bearer resource_metadata="${config.resourceMetadataUrl}"`;
}
