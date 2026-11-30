/**
 * retryParse — 解析失败回喂重试（spec §2.3 共享积木）。
 *
 * 从 compositing orchestrator 的「parse → 失败把契约违规原文回喂 runner → 再 parse」
 * 模式抽出（原位置：runRepair S5 与 S3 writer 主循环，2026-11-24 根因①）。
 *
 * ★ 纯机械、零依赖：不认识 target / pack / LLM / envelope，也不拼模型专属提示词。
 *   `buildRetryPrompt` 由调用方注入（persona 与重试措辞留在 pack 里）。
 *
 * 语义（与原模式一一对应）：
 * - 初次 parse 成功 → 立即返回，不调用 fetch；
 * - 初次 parse 抛错 → advisory `parse_failed:<err>`，把 err 交给 buildRetryPrompt，
 *   调 fetch 拿新 raw 再 parse；
 * - retry parse 成功 → advisory `parse_retry:ok`；
 * - retry parse/fetch 再失败 → advisory `parse_retry_failed:<err>`，
 *   耗尽后追加 `parse_give_up` 并 ok=false（不再抛，交由 pack 决定回退/失败）。
 */

export interface RetryParseOptions<T> {
  /** 解析原始输出；违反输出契约时必须 throw。 */
  parse: (raw: string) => T;
  /** 拿到一段（重试）raw；实现就是 pack 的 runner 调用。 */
  fetch: (retryPrompt: string) => Promise<string>;
  /** 把上一次解析错误拼成重试提示词——模型专属措辞由 pack 提供。 */
  buildRetryPrompt: (parseError: string) => string;
  /** 初次 parse 后的最大重试次数，默认 1。0 = 不重试（只解析一次）。 */
  maxRetries?: number;
  /** 回喂给 fetch 的错误文本字符上限，默认 300（与 compositing 现状一致）。 */
  errorSlice?: number;
}

export interface RetryParseOutcome<T> {
  ok: boolean;
  /** 成功时的解析产物；失败时缺省。 */
  value?: T;
  /** 实际 parse 次数（初次 + 各次重试）。 */
  attempts: number;
  /** 实际重试 fetch 次数。 */
  retries: number;
  advisories: string[];
  /** 最后一次解析错误（截断后）；成功时缺省。 */
  error?: string;
}

type ParseAttempt<T> = { ok: true; value: T } | { ok: false };

/** 非 Error 抛出（string / 任意值）也必须产出可截断的字符串，不能崩在 .message 上。 */
function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  try {
    return String(e);
  } catch {
    return '';
  }
}

/**
 * 解析 initialRaw；失败则按 opts 回喂重试，直到成功或用尽 maxRetries。
 * 永不 throw（parse/fetch 的异常都被收进 outcome），便于调用方按既有 advisory/回退语义处理。
 */
export async function retryParse<T>(
  initialRaw: string,
  opts: RetryParseOptions<T>,
): Promise<RetryParseOutcome<T>> {
  const maxRetries = Math.max(0, opts.maxRetries ?? 1);
  const slice = opts.errorSlice ?? 300;
  const advisories: string[] = [];
  let attempts = 0;
  let retries = 0;
  let lastError = '';

  const attempt = (raw: string, advisoryKey: 'parse_failed' | 'parse_retry_failed'): ParseAttempt<T> => {
    attempts++;
    try {
      return { ok: true, value: opts.parse(raw) };
    } catch (e) {
      lastError = errText(e).slice(0, slice);
      advisories.push(`${advisoryKey}:${lastError.slice(0, 120)}`);
      return { ok: false };
    }
  };

  const first = attempt(initialRaw, 'parse_failed');
  if (first.ok) return { ok: true, value: first.value, attempts, retries, advisories };

  for (let i = 0; i < maxRetries; i++) {
    retries++;
    let retryRaw: string;
    try {
      retryRaw = await opts.fetch(opts.buildRetryPrompt(lastError));
    } catch (e) {
      advisories.push(`parse_retry_failed:${errText(e).slice(0, 120)}`);
      advisories.push('parse_give_up');
      return { ok: false, attempts, retries, advisories, error: lastError };
    }
    const parsed = attempt(retryRaw, 'parse_retry_failed');
    if (parsed.ok) {
      advisories.push('parse_retry:ok');
      return { ok: true, value: parsed.value, attempts, retries, advisories };
    }
  }

  advisories.push('parse_give_up');
  return { ok: false, attempts, retries, advisories, error: lastError };
}
