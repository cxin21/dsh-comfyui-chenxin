/**
 * anima pack 的知识层访问器（spec §5.3 / §8.2）。
 *
 * ★ 这里是把「anima 独有的知识实现」接成 kernel 契约的那一层：
 *   工具层只认 `KnowledgeSpec` 的形状，不 import 本目录下任何模块。
 * ★ 所有路径都是**逻辑指针**（`skillDir: 'anima-prompt-v1'` + asset 名），
 *   由 `resolveKnowledgePath` 落物理路径——pack 不写死绝对路径。
 */
import type {
  CatalogBuildOps,
  CatalogHitShape,
  CatalogOps,
  CatalogQueryShape,
  CatalogSearchOutcome,
  KnowledgeSpec,
  RelationsOps,
} from '../../../kernel/pack/knowledge-spec.js';
import { resolveKnowledgePath } from '../../../kernel/resources/resolve.js';
import { ANIMA_KNOWLEDGE_RESOURCES } from './resources.js';
import {
  classifyTag,
  lastManifestCheck,
  catalogMeta,
  knowledgeDir,
  overlayStatus,
  searchCatalogSync,
  searchCatalogWithMeta,
  type CatalogHit,
  type CatalogQueryOptions,
} from './catalog.js';
import { buildCatalog } from './catalog-build.js';
import {
  decideProposal,
  listArtists,
  listProposals,
  openOverlayDb,
  overlayPath,
  registerArtist,
  submitProposal,
  type ProposalInput,
} from './relations.js';

const SKILL_DIR = 'anima-prompt-v1';

/** anima 的默认三路径（catalog_build 用）——集中在此，工具层不再写死 skillDir/asset。 */
function defaults(): { source: string; output: string; manifest: string } {
  return {
    source: resolveKnowledgePath({ skillDir: SKILL_DIR, asset: 'tags.sqlite' }),
    output: resolveKnowledgePath({ skillDir: SKILL_DIR, asset: 'tag-catalog.sqlite' }),
    manifest: resolveKnowledgePath({ skillDir: SKILL_DIR, asset: 'manifest.json' }),
  };
}

const asQuery = (opts?: CatalogQueryShape): CatalogQueryOptions | undefined =>
  opts === undefined ? undefined : (opts as CatalogQueryOptions);

const asHitShape = (h: CatalogHit): CatalogHitShape => h;

const catalogOps: CatalogOps = {
  searchSync(tag: string, opts?: CatalogQueryShape): readonly CatalogHitShape[] {
    return searchCatalogSync(tag, asQuery(opts)).map(asHitShape);
  },
  async searchWithMeta(tag: string, opts?: CatalogQueryShape): Promise<CatalogSearchOutcome> {
    const r = await searchCatalogWithMeta(tag, asQuery(opts));
    return { hits: r.hits.map(asHitShape), advisories: r.advisories };
  },
  classify(tag: string): string {
    return classifyTag(tag);
  },
  overlayStatus,
  lastManifestCheck,
  meta() {
    const m = catalogMeta();
    return { file: m.file, sizeBytes: m.sizeBytes, tables: m.tables, fts: m.fts };
  },
  dir: knowledgeDir,
};

const buildOps: CatalogBuildOps = {
  build(input) {
    const stats = buildCatalog({
      sourcePath: input.sourcePath,
      outputPath: input.outputPath,
      ...(input.manifestPath !== undefined ? { manifestPath: input.manifestPath } : {}),
    });
    return { records: stats.records, names: stats.names, ftsRows: stats.ftsRows };
  },
  defaults,
};

const relationsOps: RelationsOps = {
  submit(input, opts) {
    // kernel 契约只承诺 `classify: (tag) => string`；relations 侧要 MatchKind 字面量联合。
    // 这里做一次显式桥接（分类实现仍是同一个 classifyTag，返回值天然落在 MatchKind 内）。
    return submitProposal(input as ProposalInput, opts as unknown as Parameters<typeof submitProposal>[1]);
  },
  list(opts) {
    return listProposals(opts as Parameters<typeof listProposals>[0]);
  },
  decide(id, action) {
    return decideProposal(id, action);
  },
  openDb() {
    return openOverlayDb();
  },
  path: overlayPath,
  registerArtist(input) {
    return registerArtist(input as Parameters<typeof registerArtist>[0]);
  },
  listArtists(limit) {
    return listArtists(limit);
  },
};

/** anima 知识层声明（tool 层的唯一入口）。 */
export const animaKnowledge: KnowledgeSpec = {
  kind: 'catalog-sqlite',
  skillDir: SKILL_DIR,
  asset: 'tag-catalog.sqlite',
  resources: ANIMA_KNOWLEDGE_RESOURCES,
  catalog: catalogOps,
  build: buildOps,
  relations: relationsOps,
};
