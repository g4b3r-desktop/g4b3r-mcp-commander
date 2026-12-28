import assert from "node:assert/strict";
import { test } from "node:test";
import { errors, generateKeyPair, SignJWT } from "jose";
import { createOAuthConfig, createOAuthVerifier, oauthChallenge, protectedResourceMetadata } from "./oauth.js";

const config = createOAuthConfig({
  AUTH0_ISSUER: "https://example.us.auth0.com/",
  AUTH0_AUDIENCE: "https://mcp.example.com/mcp",
  MCP_PUBLIC_URL: "https://mcp.example.com/mcp",
});

assert.ok(config);

test("OAuth configuration requires all Auth0 values and HTTPS public URLs", () => {
  assert.throws(() => createOAuthConfig({ AUTH0_ISSUER: "https://example.us.auth0.com/" }), /precisam ser configurados juntos/);
  assert.throws(() => createOAuthConfig({
    AUTH0_ISSUER: "http://example.us.auth0.com/",
    AUTH0_AUDIENCE: "https://mcp.example.com/mcp",
    MCP_PUBLIC_URL: "https://mcp.example.com/mcp",
  }), /HTTPS raiz/);
  assert.throws(() => createOAuthConfig({
    AUTH0_ISSUER: "https://example.us.auth0.com/",
    AUTH0_AUDIENCE: "https://other.example/mcp",
    MCP_PUBLIC_URL: "https://mcp.example.com/mcp",
  }), /deve ser igual/);
});

test("OAuth metadata advertises the MCP resource and the Auth0 issuer", () => {
  assert.deepEqual(protectedResourceMetadata(config), {
    resource: "https://mcp.example.com/mcp",
    authorization_servers: ["https://example.us.auth0.com/"],
    bearer_methods_supported: ["header"],
    resource_signing_alg_values_supported: ["RS256"],
  });
  assert.equal(oauthChallenge(config), 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"');
});

test("OAuth verifier accepts only unexpired tokens for this issuer and audience", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const verifier = createOAuthVerifier(config, async () => publicKey);
  const sign = (issuer: string, audience: string, expiration: string | number) => new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime(expiration)
    .sign(privateKey);

  assert.equal(await verifier(await sign(config.issuer, config.audience, "2m")), true);
  assert.equal(await verifier(await sign(config.issuer, "https://other.example/mcp", "2m")), false);
  assert.equal(await verifier(await sign("https://other.auth0.com/", config.audience, "2m")), false);
  assert.equal(await verifier(await sign(config.issuer, config.audience, Math.floor(Date.now() / 1000) - 10)), false);
  const unavailable = createOAuthVerifier(config, async () => { throw new errors.JWKSTimeout(); });
  const validToken = await sign(config.issuer, config.audience, "2m");
  await assert.rejects(() => unavailable(validToken), errors.JWKSTimeout);
});
