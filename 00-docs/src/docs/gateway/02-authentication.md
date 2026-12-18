# Authentication

The Gateway uses Bearer token authentication to secure all API endpoints. This page explains how authentication works and how to customize it.

## Overview

Every request to the Gateway must include a Bearer token in the `Authorization` header:

```
Authorization: Bearer <your-token>
```

The Gateway performs two main authentication operations:

1. **Token Validation** - Validates that the token is legitimate
2. **Identity Correlation Extraction** - Extracts user identity information from the token

## Authentication Flow

```mermaid
sequenceDiagram
    participant Client
    participant Gateway
    participant TokenValidator
    participant IdentityExtractor
    participant Service

    Client->>Gateway: Request with Bearer Token
    Gateway->>TokenValidator: validateToken(token)
    TokenValidator-->>Gateway: Validated Token
    Gateway->>IdentityExtractor: extractCorrelation(token, variables)
    IdentityExtractor-->>Gateway: IdentityCorrelation
    Gateway->>Service: Execute with AuthContext
    Service-->>Gateway: Response
    Gateway-->>Client: Response
```

## GatewayConfig Authentication Methods

The `GatewayConfig` trait defines two authentication methods:

### validateToken

```scala
def validateToken(token: String): IO[GatewayError, String]
```

Validates the Bearer token and returns the validated token string. This method is called for **every** request.

### extractCorrelation

```scala
def extractCorrelation(
  token: String, 
  in: JsonObject
): IO[GatewayError, IdentityCorrelation]
```

Extracts identity correlation information from the token and input variables. This is used for:
- Starting new processes (to sign the identity correlation)
- Completing user tasks (to track who completed the task)

The `IdentityCorrelation` contains:
- `username` - The user's username
- `email` - The user's email address
- `impersonateProcessValue` - Optional impersonation value
- `issuedAt` - When the token was issued
- `processInstanceId` - The process instance ID (set later)
- `signature` - Cryptographic signature for security

## Default Implementation

The `DefaultGatewayConfig` provides a JWT-based implementation:

```scala mdoc
import orchescala.gateway.{DefaultGatewayConfig, GatewayConfig}
import orchescala.engine.DefaultEngineConfig
import orchescala.worker.DefaultWorkerConfig

val config = DefaultGatewayConfig(
  engineConfig = DefaultEngineConfig(),
  workerConfig = DefaultWorkerConfig(DefaultEngineConfig()),
  gatewayPort = 8080
)
```

### Token Validation

A missing or blank token is always rejected. How the token itself is checked is set with `tokenValidation`:

- `TokenValidation.PresenceOnly` (default) - only checks that there is a token. The claims (user name, email)
  are **not** verified - the gateway logs a warning at startup. Only acceptable if every engine rejects invalid tokens itself.
- `TokenValidation.Jwt(issuer, jwksUrl, audience, algorithms, leewaySeconds)` - verifies the signature against the
  issuer's JWKS, the expiry (`exp`, `nbf`), the issuer and (optionally) the audience.
  `TokenValidation.keycloak(ssoBaseUrl, realm)` creates it for a Keycloak realm.
- `TokenValidation.AnyOf(Seq(jwt1, jwt2))` - tokens of several identity providers (e.g. one Keycloak for C7, another for C8).
  The token's `iss` picks the configuration; a token of any other issuer is rejected.

```scala mdoc:reset
import orchescala.engine.*
import orchescala.engine.auth.TokenValidation
import orchescala.gateway.*
import orchescala.worker.*

val verifiedConfig = DefaultGatewayConfig(
  engineConfig = DefaultEngineConfig(),
  workerConfig = DefaultWorkerConfig(DefaultEngineConfig()),
  tokenValidation = TokenValidation.keycloak("https://sso.example.com/auth", "my-realm")
)
```

At startup the gateway logs which validation is active. For other logic (e.g. token introspection),
override `validateToken`.

### JWT-Based Identity Extraction

The default implementation uses the auth0 JWT library to extract claims:

```scala
override def extractCorrelation(
  token: String, 
  in: JsonObject
): IO[GatewayError, IdentityCorrelation] =
  // Decodes JWT and extracts:
  // - preferred_username
  // - email
  // - impersonation value from input variables (if configured)
```

## AuthContext: Token Pass-Through

The Gateway uses a fiber-local context pattern to pass Bearer tokens from HTTP requests down to Camunda API calls without modifying service method signatures.

### How It Works

```scala
// In route handlers
AuthContext.withBearerToken(validatedToken):
  // All service calls within this scope have access to the token
  processInstanceService.startProcessAsync(...)
```

The `AuthContext` is a ZIO FiberRef that stores the Bearer token for the duration of the request. This allows:
- Clean service method signatures (no token parameter needed)
- Automatic token propagation to Camunda API calls
- Thread-safe token isolation per request

### Example from ProcessInstanceRoutes

```scala
val startProcessEndpoint =
  ProcessInstanceEndpoints.startProcessAsync
    .zServerSecurityLogic: token =>
      config.validateToken(token)
    .serverLogic: validatedToken =>
      (processDefId, businessKey, tenantId, variables) =>
        // Extract identity correlation
        config.extractCorrelation(validatedToken, variables)
          .flatMap: correlation =>
            // Set bearer token in AuthContext
            AuthContext.withBearerToken(validatedToken):
              // Token is now available to all downstream calls
              processInstanceService.startProcessAsync(...)
```

## Public Access

Without a Bearer token, only what `publicAccess` lists is reachable - under `/public/...`
(e.g. a booking form on a website for customers without a login):

- `workers` - worker topics (`POST /public/worker/{topic}`)
- `processStarts` - processes to start (`POST /public/process/{key}/async`)
- `messages` - messages to send (`POST /public/message/{name}`)
- `login` - the technical login the gateway uses for these calls (the browser never gets a token)

Against misuse there is a body size limit, a honeypot field and a rate limit per client. By default nothing is public.

## Documentation Authentication

The documentation routes (`/docs` and `/site`) are protected with `docsAuth`:

- `DocsAuth.Disabled` (default) - no authentication
- `DocsAuth.BasicAuth(username, password)` - HTTP Basic Authentication
- `DocsAuth.OAuth2AuthCode(ssoBaseUrl, realm, clientId, clientSecret, scopes)` - OAuth 2.0 Authorization Code (Keycloak).
  The callback is `/docs/oauth2/callback` - register it as a valid redirect URI.

```scala mdoc:reset
import orchescala.engine.*
import orchescala.gateway.*
import orchescala.worker.*

def config: GatewayConfig = DefaultGatewayConfig(
  engineConfig = DefaultEngineConfig(),
  workerConfig = DefaultWorkerConfig(DefaultEngineConfig()),
  docsAuth = authCode
) 
private def authCode =
    DocsAuth.OAuth2AuthCode(
      ssoBaseUrl = ???,
      realm = ???,
      clientId = ???,
      clientSecret = ???,
      scopes = ???
    )

```

## Security Considerations

1. **Token Validation**: Use `TokenValidation.Jwt` (or `AnyOf`) in production - not `PresenceOnly`
2. **HTTPS**: Use HTTPS in production to protect tokens in transit
3. **Token Expiration**: `TokenValidation.Jwt` checks `exp` / `nbf` (with `leewaySeconds` tolerance)
4. **Identity Correlation**: The signature ensures process identity cannot be tampered with
5. **Impersonation**: Use the `impersonateProcessValue` carefully and only when needed

## See Also

- [Impersonation](03-impersonation.md) - Details on identity correlation and process security

