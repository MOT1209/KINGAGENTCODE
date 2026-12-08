/**
 * Environment for child processes that KingAgent starts on the model's or a
 * server's behalf (agent `run_command`, MCP servers). Credentials from the
 * user's environment are removed so an approved command or a third-party MCP
 * server cannot read them by accident: AI-provider keys, and any variable whose
 * name says it holds a secret (`*_TOKEN`, `*_SECRET`, `*_PASSWORD`, `*_API_KEY`,
 * cloud credentials such as `AWS_SECRET_ACCESS_KEY`, connection strings such as
 * `DATABASE_URL`, …). Values set explicitly
 * for an MCP server in Settings are added back by the caller.
 *
 * To pass one of these to agent commands on purpose, list its name in
 * `KINGAGENT_ENV_ALLOW` (comma-separated), e.g. `KINGAGENT_ENV_ALLOW=GH_TOKEN`.
 *
 * Intentional exceptions (they keep the full environment, see SECURITY_REVIEW.md):
 * the interactive terminal (the user's own shell), ACP agents and the Claude
 * Code CLI (they may authenticate with these variables).
 */
const PROVIDER_PREFIX =
  "ANTHROPIC|CLAUDE|OPENAI|AZURE_OPENAI|GEMINI|GOOGLE|VERTEX|OPENROUTER|DEEPSEEK|MOONSHOT|KIMI|MISTRAL|GROQ|XAI|GROK|TOGETHER|FIREWORKS|DASHSCOPE|QWEN|ZAI|ZHIPU|GLM|COHERE|PERPLEXITY|CEREBRAS|BYTEPLUS|ARK|VOLC|NVIDIA|HF|HUGGINGFACE|REPLICATE|AI21|VOYAGE";
const PROVIDER_SECRET = new RegExp(`^(?:${PROVIDER_PREFIX})(?:_[A-Z0-9]+)*_(?:API_KEY|KEY|AUTH_TOKEN|TOKEN|SECRET|ACCESS_KEY)$`, "i");

/** Any variable whose name ends in a credential word, e.g. GH_TOKEN, NPM_TOKEN, DB_PASSWORD, AZURE_API_KEY. */
const GENERIC_SECRET = /(?:^|_)(?:TOKEN|SECRET|SECRETS|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|API_?KEY|ACCESS_KEY|PRIVATE_KEY|SECRET_KEY)$/i;

/**
 * Connection strings usually carry a password inside the URL
 * (postgres://user:pass@host/db): DATABASE_URL, SENTRY_DSN, AZURE_STORAGE_CONNECTION_STRING, …
 */
const CONNECTION_STRING = /(?:^|_)(?:DATABASE_URL|DB_URL|DSN|CONNECTION_STRING|CONN_STR|(?:MONGO(?:DB)?|REDIS|POSTGRES(?:QL)?|PG|MYSQL|AMQP|RABBITMQ)_(?:URL|URI))$/i;

/** Credentials whose names do not end in one of the words above. */
const KNOWN_SECRETS = new Set([
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "NPM_CONFIG__AUTH",
  "PGPASSWORD",
  "MYSQL_PWD",
  "DOCKER_AUTH_CONFIG",
]);

export function isProviderSecretName(name: string): boolean {
  return PROVIDER_SECRET.test(name);
}

/** True for a variable that holds (or points to) a credential; it is not passed to child processes. */
export function isSecretName(name: string): boolean {
  return isProviderSecretName(name) || KNOWN_SECRETS.has(name.toUpperCase()) || GENERIC_SECRET.test(name) || CONNECTION_STRING.test(name);
}

/** Names the user let through with KINGAGENT_ENV_ALLOW (comma-separated, case-insensitive). */
function allowedNames(base: NodeJS.ProcessEnv): Set<string> {
  return new Set(
    (base.KINGAGENT_ENV_ALLOW ?? "")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  );
}

export function scrubbedEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const allow = allowedNames(base);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (typeof v !== "string") continue;
    if (isSecretName(k) && !allow.has(k.toUpperCase())) continue;
    env[k] = v;
  }
  return env;
}
