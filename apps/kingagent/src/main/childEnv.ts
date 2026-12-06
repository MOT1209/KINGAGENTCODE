/**
 * Environment for child processes that KingAgent starts on the model's or a
 * server's behalf (agent `run_command`, MCP servers). AI-provider credentials
 * from the user's environment are removed so an approved command or a
 * third-party MCP server cannot read them by accident. Values set explicitly
 * for an MCP server in Settings are added back by the caller.
 *
 * Intentional exceptions (they keep the full environment, see SECURITY_REVIEW.md):
 * the interactive terminal (the user's own shell), ACP agents and the Claude
 * Code CLI (they may authenticate with these variables).
 */
const PROVIDER_PREFIX =
  "ANTHROPIC|CLAUDE|OPENAI|AZURE_OPENAI|GEMINI|GOOGLE|VERTEX|OPENROUTER|DEEPSEEK|MOONSHOT|KIMI|MISTRAL|GROQ|XAI|GROK|TOGETHER|FIREWORKS|DASHSCOPE|QWEN|ZAI|ZHIPU|GLM|COHERE|PERPLEXITY|CEREBRAS|BYTEPLUS|ARK|VOLC|NVIDIA|HF|HUGGINGFACE|REPLICATE|AI21|VOYAGE";
const SECRET_NAME = new RegExp(`^(?:${PROVIDER_PREFIX})(?:_[A-Z0-9]+)*_(?:API_KEY|KEY|AUTH_TOKEN|TOKEN|SECRET|ACCESS_KEY)$`, "i");

export function isProviderSecretName(name: string): boolean {
  return SECRET_NAME.test(name);
}

export function scrubbedEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (typeof v === "string" && !isProviderSecretName(k)) env[k] = v;
  }
  return env;
}
