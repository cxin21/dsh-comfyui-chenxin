/**
 * 知识层访问器契约（spec §5.3 / §8.2）。
 *
 * ★ 为什么要有这一层：`catalog_search` / `catalog_build` / `catalog_relations` /
 *   `catalog_artist_add` 四个工具此前直接 import 某个具体 pack 的知识模块——
 *   这是「工具层认识某个具体 pack 的内部实现」，加第三个模型时工具层要改，违反 §8.2。
 *   现在工具只问 `getPack(id)?.knowledge`，由 pack 把自家知识模块接成这个面。
 *
 * ★ kernel 在这里只声明「缝的形状」，不认识任何模型名：
 *   - 具体检索算法（canonical→alias→fuzzy→semantic 级联）在 anima pack 里；
 *   - h3 只有 tokenizer，因此它的 `knowledge` 只填 `tokenizer`，其余留空。
 *
 * ★ 逻辑指针 vs 物理路径（spec §3.1）：`skillDir` + `asset` 是**逻辑指针**，
 *   由 `kernel/resources/resolve.ts` 的 `resolveKnowledgePath` 落到物理路径；
 *   pack 不得在此写死绝对路径。
 */

/** 一条检索命中。字段是**工具出口契约**的一部分（catalog_search 原样透传给 agent）。 */
export interface CatalogHitShape {
  readonly match_type: string;
  readonly prompt_form?: string;
  readonly record_id?: string;
  readonly usage_count?: number;
  readonly raw?: string;
  /** overlay artist registry 命中携带来源标记；catalog 原生命中不带。 */
  readonly source?: string;
  /** semantic 层专有：1 - 向量距离。 */
  readonly score?: number;
  readonly text_source?: string;
}

export interface CatalogQueryShape {
  readonly mode?: string;
  readonly limit?: number;
  readonly categories?: readonly string[];
  readonly sources?: readonly string[];
}

export interface CatalogSearchOutcome {
  readonly hits: readonly CatalogHitShape[];
  readonly advisories: readonly string[];
}

/** 词表检索面（anima tag-catalog 那类）。 */
export interface CatalogOps {
  /** 同步单级/级联检索（writer 机审的 verifyTag 走这条，必须同步）。 */
  searchSync(tag: string, opts?: CatalogQueryShape): readonly CatalogHitShape[];
  /** 带 meta 的异步检索（catalog_search 工具面：auto 级联 + semantic 末位追加）。 */
  searchWithMeta(tag: string, opts?: CatalogQueryShape): Promise<CatalogSearchOutcome>;
  /** 端点存在性判定：'canonical' | 'alias' | 'fuzzy' | 'miss'。 */
  classify(tag: string): string;
  overlayStatus(): 'available' | 'unavailable';
  lastManifestCheck(): { ok: boolean; reason?: string } | undefined;
  meta(): { file: string; sizeBytes: number; tables: readonly string[]; fts: boolean };
  /** 知识目录（物理路径，供诊断输出）。 */
  dir(): string;
}

/** 词表重建面（catalog_build）。 */
export interface CatalogBuildOps {
  build(input: {
    sourcePath: string;
    outputPath: string;
    manifestPath?: string;
  }): { records: number; names: number; ftsRows: number };
  /** 默认三路径——由 pack 经 resolveKnowledgePath 推导，工具不再写死 skillDir/asset。 */
  defaults(): { source: string; output: string; manifest: string };
}

/** 关系覆盖层面（catalog_relations / catalog_artist_add）。 */
export interface RelationsOps {
  submit(input: unknown, opts: { classify: (tag: string) => string; model?: string }): unknown;
  list(opts?: { status?: string; recordId?: string; limit?: number }): readonly unknown[];
  decide(id: string, action: 'accept' | 'reject'): unknown;
  openDb(): { close(): void };
  path(): string;
  registerArtist(input: unknown): unknown;
  listArtists(limit?: number): readonly unknown[];
}

/** 分词面（h3 这类自然语言目标的 token 预算）。 */
export interface TokenizerOps {
  count(text: string): number;
  /** 自检用快照标识（替代硬编码 assert*）。 */
  snapshotId(): string;
}

/**
 * 一个 pack 的知识层。**所有字段可选**——pack 有什么填什么，
 * 工具侧按需检查存在性并给出可读错误（不得静默降级成空结果）。
 */
export interface KnowledgeResourceSpec {
  readonly kind: 'catalog-sqlite' | 'hf-tokenizer' | 'rubric';
  /** Logical asset pointer resolved by kernel/resources/resolve. */
  readonly skillDir?: string;
  readonly asset?: string;
  /** Optional pack-owned asset overlay (assets/packs/<packId>/...). */
  readonly packId?: string;
  /** Optional manifest location relative to the same knowledge/pack layer. */
  readonly manifestAsset?: string;
  /** Expected tokenizer snapshot; checked against manifest.snapshot_id when supplied. */
  readonly snapshotId?: string;
  /** Rubric loaders are invoked by the generic self-check and must throw on invalid data. */
  readonly id?: string;
  readonly load?: () => unknown;
}

export interface KnowledgeSpec {
  readonly kind: 'catalog-sqlite' | 'hf-tokenizer' | 'composite' | (string & {});
  /** 逻辑指针（spec §3.1）：交给 resolveKnowledgePath 落物理路径。 */
  readonly skillDir?: string;
  readonly asset?: string;
  /** Generic startup self-check declarations; model-specific checks belong to packs. */
  readonly resources?: readonly KnowledgeResourceSpec[];
  readonly catalog?: CatalogOps;
  readonly build?: CatalogBuildOps;
  readonly relations?: RelationsOps;
  readonly tokenizer?: TokenizerOps;
}

/** 风格预设面（spec §5.1：`styles?: { dir: string }`，相对 `assets/packs/<id>/`）。 */
export interface StylesSpec {
  /** 相对 `assets/packs/<id>/` 的目录名；缺省 = 'styles'。 */
  readonly dir: string;
}
