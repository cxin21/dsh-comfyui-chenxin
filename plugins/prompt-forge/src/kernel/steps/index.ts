/**
 * kernel/steps — 可选共享积木（spec §2.3）。
 *
 * 只放「换一个模型也不用改」的纯机械：解析重试、并发扇出。
 * 模型专属的 taskText 五槽位骨架目前仍在 `pe-framework/llm/task-text.ts`
 * （已是无依赖纯函数），P1 不复制、不搬移；调用路径切换留到 P1.5/P2。
 */
export * from './retry-parse.js';
export * from './parallel.js';
