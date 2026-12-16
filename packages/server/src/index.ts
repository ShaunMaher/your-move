/**
 * The runtime-agnostic server core (docs/spec/03-architecture.md). Web-standard APIs only; each
 * runtime (`apps/node`, `apps/worker`) builds a {@link Platform} and calls {@link createApp}.
 */
export {
  createApp,
  type App,
  type AppEnv,
  openApiDocument,
  type AppOptions,
  type InstalledGame,
  type OpenApiDocument,
  type Platform,
} from "./app.js";
export type { RandomFactory } from "./games/random.js";
export {
  createDeletionSweep,
  createSweep,
  type DeletionSweepOptions,
  type Sweep,
  type SweepOptions,
  type SweepReport,
} from "./sweep/sweep.js";
export { normaliseAddress, type NormalisedEmail } from "./accounts/email.js";
export {
  resolveClientIp,
  type ClientIp,
  type ClientIpSource,
  type TrustProxy,
} from "./auth/client-ip.js";
export {
  createConsoleEmailSender,
  type CapturedEmail,
  type EmailMessage,
  type EmailSender,
  markAlerted,
  wasAlerted,
} from "./email/sender.js";
export { toBase64Url } from "./base64.js";
export { coreEmailSender, type CoreEmailSender } from "./email/providers.js";
export {
  corePushSender,
  DISABLED_PUSH_SENDER,
  type PushMessage,
  type PushOutcome,
  type PushSender,
  type PushTarget,
} from "./push/sender.js";
export { VapidKeyError } from "./push/vapid.js";
export {
  GMAIL_SEND_SCOPE,
  GmailTokenRefused,
  grantedScopes,
  idTokenClaims,
  isExpectedScopes,
  REQUIRED_SCOPES,
} from "./email/gmail.js";
export { DEFAULT_APP_NAME } from "./config/defaults.js";
export { isLocalDev, isLocalDevUrl } from "./config/local-dev.js";
export {
  ConfigError,
  parseConfig,
  redactSecrets,
  SECRET_VARIABLES,
  type AppConfig,
  type EmailConfig,
  type Env,
  type InstalledGameType,
  type LogLevel,
  type Runtime,
} from "./config/parse.js";
export {
  HASHED_ASSETS_PREFIX,
  renderHeadersFile,
  securityHeaders,
  staticCacheControl,
  type SecurityHeaderOptions,
} from "./http/security-headers.js";
export {
  deriveSubkeys,
  emailId,
  hmacHex,
  SUBKEY_LABELS,
  verifyHmacHex,
  type SubkeyName,
  type Subkeys,
} from "./crypto/subkeys.js";
export type { Database } from "./db/database.js";
export { DetachedStorageError, detachedRepositories } from "./db/detached.js";
export { createRepositories } from "./db/repos.js";
export type {
  ApiTokenRepo,
  AuthEventRepo,
  AuthEventType,
  NewAuthEvent,
  NewOtpChallenge,
  NewSession,
  OtpAttempt,
  OtpPurpose,
  OtpRepo,
  RateLimitCount,
  RateLimitHit,
  RateLimitRepo,
  SessionRecord,
  SessionRepo,
  UserUpdate,
} from "./db/repositories.js";
export type {
  GameActionRecord,
  GameListQuery,
  GameListRow,
  GameStatus,
  NewInvite,
  GamePlayerRecord,
  GamePlayerUpdate,
  GameRecord,
  GameRepo,
  GameUpdate,
  GameWriteSet,
  LiveGameRow,
  NewGame,
  NewGameAction,
  NewGamePlayer,
  NewUser,
  Repositories,
  TransitionResult,
  UserRecord,
  UserRepo,
} from "./db/repositories.js";
export {
  findLiveOrphans,
  findOrphans,
  installedSchema,
  LIVE_GAMES_QUERY,
  liveGameSchema,
  registryMismatches,
  type Installed,
  type LiveGame,
  type Orphan,
} from "./games/installed.js";
export { GameConfigError } from "./games/registry.js";
export {
  type BuiltinDictionaries,
  NO_DICTIONARIES,
  ResourceConfigError,
} from "./games/resources.js";
export { parseIndex, servedFileName, type DictionaryManifest } from "@your-move/dictionary";
export { isServerPath } from "@your-move/shared";
export { createJsonLogger, type LogFields, type Logger } from "./log.js";
