/**
 * kernel 公共出口：共享积木（steps）+ pack 接缝类型（pack）。
 *
 * 只做 barrel 转发，不引入任何具体 pack；steps 子目录保持零依赖纯函数。
 */
export * from './steps/index.js';
export type * from './pack/types.js';
