/**
 * parallelMap / fanOut — 并发扇出 + 单项错误隔离（spec §2.3 共享积木）。
 *
 * 从 directing orchestrator 的 S3 逐镜成文模式抽出（原位置：
 * `pe-framework/directing/orchestrate.ts` 的双层 beat/shot 循环——单镜失败
 * 写 prompt:null + advisory，不阻塞其余镜）。
 *
 * ★ 纯机械、零依赖：不认识 shot / beat / IR，也不写任何模型专属字段。
 *   调用方拿 index-aligned 的 results 自己决定失败项怎么落（prompt:null 等）。
 *
 * 语义：
 * - 每个 item 独立 try/catch；一项抛错不影响其余项（Promise.allSettled 行为）；
 * - results 与 items 一一对应、顺序恒定（异步完成先后不改变下标）；
 * - concurrency 限制在途 worker 数（缺省 = 全部并发）；
 * - worker 自身不抛，Promise.all 只用于等全部 worker 收工。
 */

export type ItemResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface ParallelResult<T> {
  /** 与输入 items 下标一一对应（错误项也在原位）。 */
  results: ItemResult<T>[];
  /** 仅成功值，按输入顺序压缩（失败项被跳过）。 */
  values: T[];
  succeeded: number;
  failed: number;
}

export interface ParallelOptions {
  /** 最大并发 worker 数；缺省 = items.length（全并发）。1 = 串行。 */
  concurrency?: number;
  /** 错误文本字符上限，默认 120（与 orchestrator 的 advisory 截断一致）。 */
  errorSlice?: number;
}

/**
 * 对每个 item 执行 fn，隔离单项异常，保持结果顺序。
 * fn 可同步可异步；抛错被收进 results[i] = { ok:false, error }。
 */
export async function parallelMap<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => R | Promise<R>,
  opts: ParallelOptions = {},
): Promise<ParallelResult<R>> {
  const errorSlice = opts.errorSlice ?? 120;
  const results: ItemResult<R>[] = new Array(items.length);
  let succeeded = 0;
  let failed = 0;
  let next = 0;

  const limit = items.length === 0
    ? 1
    : Math.max(1, Math.min(Math.floor(opts.concurrency ?? items.length), items.length));

  const worker = async (): Promise<void> => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      try {
        const value = await fn(items[i], i);
        results[i] = { ok: true, value };
        succeeded++;
      } catch (e) {
        const message = e instanceof Error ? e.message : typeof e === 'string' ? e : String(e);
        results[i] = { ok: false, error: message.slice(0, errorSlice) };
        failed++;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => worker()));

  const values: R[] = [];
  for (const r of results) if (r.ok) values.push(r.value);
  return { results, values, succeeded, failed };
}

/**
 * fanOut — `parallelMap` 的语义别名（Promise.allSettled 形状的命名）。
 * 签名与返回完全一致；两个名字都保留，便于 pack 按语境选用，不做第二套实现。
 */
export const fanOut = parallelMap;
