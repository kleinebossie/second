/** Sends a prompt to wllama, as plain text or as chat messages. */

export interface CompletionRequest {
  prompt: string;
  userMessage?: string;
  systemMessage?: string;
  maxTokens: number;
  temperature: number;
  stopTokens: string[] | undefined;
  /** The model file brings its own chat template, so the prompt is not sent as it is. */
  usesChatTemplate: boolean;
  onData: (chunk: any) => void;
  signal: AbortSignal;
}

/** The text of one role in a ChatML prompt. */
function readChatMl(prompt: string, role: 'system' | 'user'): string | undefined {
  return new RegExp(`<\\|im_start\\|>${role}\\n([\\s\\S]*?)<\\|im_end\\|>`).exec(prompt)?.[1].trim();
}

export async function startCompletion(wllama: any, request: CompletionRequest): Promise<any> {
  const { maxTokens, prompt, stopTokens, temperature } = request;
  const shared = {
    temperature,
    ...(temperature === 0 ? { top_k: 1 } : {}),
    max_tokens: maxTokens,
    ...(stopTokens ? { stop: stopTokens } : {}),
    cache_prompt: true,
    stream: true,
    onData: request.onData,
    abortSignal: request.signal,
  };
  const isPrefilled = !request.usesChatTemplate && prompt.includes('<|im_start|>assistant');
  const canComplete = typeof wllama.createCompletion === 'function';
  if ((isPrefilled && canComplete) || typeof wllama.createChatCompletion !== 'function') {
    // createCompletion calls llama-server directly, which reads n_predict and temp.
    // n_probs 1 adds the probability of each token.
    return wllama.createCompletion({ ...shared, prompt, temp: temperature, n_predict: maxTokens, n_probs: 1 });
  }
  const system = request.systemMessage || readChatMl(prompt, 'system');
  const user = request.userMessage || (readChatMl(prompt, 'user') ?? prompt);
  return wllama.createChatCompletion({
    ...shared,
    messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }],
    chat_template_kwargs: { enable_thinking: false },
  });
}

/** How sure the model was of a chunk, or undefined when the runtime does not tell. */
export function readLogProb(chunk: any): number | undefined {
  const tokens = chunk?.completion_probabilities ?? chunk?.choices?.[0]?.logprobs?.content;
  const logProb = Array.isArray(tokens) ? tokens[0]?.logprob : undefined;
  return typeof logProb === 'number' ? logProb : undefined;
}
