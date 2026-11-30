/**
 * 参考素材形状（kernel 契约层）。
 *
 * 归属裁决（§7 / goal「kernel 不得依赖 pack」）：`DialectContract` 的 `references?:` 参数形状
 * 由 kernel 自己拥有，不能从某个 pack 的类型模块借。原先它定义在 h3 的 schema 里，
 * 迁移后会让 kernel→h3 形成反向依赖；故下沉到这里，h3 侧改为 re-export。
 */

export interface Reference {
  who: string | null;
  image: string;
  width: number | null;
  height: number | null;
  /** 可选：主体设计描述（身份/服装/材质/风格签名），编译进 subject_definitions（<Subject N> is ... — desc.） */
  description?: string;
}
