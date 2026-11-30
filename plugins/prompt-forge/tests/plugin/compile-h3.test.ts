import { describe, expect, it } from 'vitest';
import { registerCompileTool } from '../../src/tools/prompt-compile.js';
import { buildRef2vaText, compileH3 } from '../../src/packs/h3/dialect/index.js';
import { stubCtx, runTool } from './helpers.js';

const def = () => registerCompileTool();
const run = async (args: Record<string, unknown>) => JSON.parse(String(await runTool(stubCtx(), def(), args)));

describe('prompt_compile (target=h3)', () => {
  it('scenario_id=full_reference maps to shots (with references) and compiles six-section text', async () => {
    const raw = await run({
      target: 'h3',
      scenario_id: 'full_reference',
      form_fields: {
        subject: 'bai fa jian ke',
        scene: 'xue shan',
        duration_seconds: '10',
        ambient: 'feng xue',
        music: 'gu zheng',
        references: [{ kind: 'picture', who: 'Sword', image: 'snow.png', width: 1024, height: 1024 }], // T13 F2 refs mapping
      },
    });
    expect(raw.ok).toBe(true); // refs mapped → no references_unmapped critical
    const text: string = raw.result.text;
    expect(text.length).toBeGreaterThan(0);
  });

  it('direct shots input compiles deterministically', async () => {
    const raw = await run({ target: 'h3', shots: { duration_seconds: 6, shots: [{ what: 'x' }] } });
    expect(raw.ok).toBe(true);
    expect(raw.result.text).toContain('integrated_multimodal_description: [Shot 1]');
  });

  it('ref2va → auditH3Full label gates run with references (F2)', async () => {
    const raw = await run({
      target: 'h3',
      stage: 'ref2va',
      shots: {
        duration_seconds: 8,
        shots: [{ what: 'x', who: 'A' }],
        references: [{ kind: 'picture', who: 'A', image: 'a.png' }] as never,
      },
    });
    expect(raw.result.text).toContain('subject_definitions:');
  });

  it('Ref2VA defines each Subject from its ordered Picture source and keeps media roles separate', () => {
    const text = buildRef2vaText({
      stage: 'ref2va',
      duration_seconds: 8,
      shots: [{ what: 'Mira turns toward the rain.', who: 'Mira', action: 'Mira studies the fern.', dialogue: { text: 'The leaves are still wet.', language: 'English' }, music: 'low strings, 72 BPM, sparse pulse, gradual dynamic rise' }],
      references: [
        { who: 'Mira', image: 'portrait.png', width: 640, height: 960, description: 'adult woman with short dark hair and a navy coat' },
      ],
      videos: [{ label: 'continuity clip', path: 'caller/video.mp4', duration_seconds: 8 }],
      audios: [{ label: 'rain recording', path: 'caller/rain.wav', duration_seconds: 8 }],
    });

    expect(text).toContain('<Subject 1> is <Picture 1> depicting Mira: adult woman with short dark hair and a navy coat.');
    expect(text).toContain('Preserve the visible appearance exactly as shown in <Picture 1>.');
    expect(text).toContain('<Subject 1> turns toward the rain');
    expect(text).toContain('<Subject 1> studies the fern');
    expect(text).toContain('<Subject 1> (S1) says: <d>[English] The leaves are still wet.</d>');
    expect(text).not.toContain('Mira (S1)');
    expect(text).toContain('<Subject 1> (appears in [Shot 1]): fully_preserved');
    const retention = text.split('retention_analysis: ')[1]?.split('detailed_description:')[0] ?? '';
    expect(retention).not.toContain('<Picture');
    const detailed = text.split('detailed_description: ')[1]?.split('overall_soundscape:')[0] ?? '';
    expect(detailed).not.toContain('<Picture');
    expect(text).not.toContain('Input picture reference');
    expect(text).toContain('<Video 1> is the supplied whole-video reference: continuity clip. Follow only the visual relation explicitly requested by the shot plan; define any reused visible entity separately as a Subject. Its soundtrack is not an Audio reference by itself.');
    expect(text).toContain('<Audio 1> is a separately supplied audio reference: rain recording. Use it only for the audio signal properties explicitly requested; it does not by itself define non-diegetic music or the overall soundscape.');
    expect(text).not.toContain('caller/video.mp4');
    expect(text).not.toContain('caller/rain.wav');
  });

  it('Ref2VA with one named image passes the compiled audit using Subject/ Picture-source definitions', async () => {
    const raw = await run({
      target: 'h3',
      stage: 'ref2va',
      shots: { duration_seconds: 8, shots: [{ what: 'Mira turns toward the rain.', who: 'Mira' }] },
      form_fields: {
        references: [{ who: 'Mira', image: 'portrait.png', width: 640, height: 960, description: 'adult woman with short dark hair and a navy coat' }],
      },
    });
    expect(raw.ok).toBe(true);
    expect(raw.audit.passed).toBe(true);
    expect(raw.result.text).toContain('<Subject 1> is <Picture 1> depicting Mira:');
    expect(raw.result.text).toContain('fully_preserved');
  });

  it('F1 contract gate: ref2va with 2 references rejected as critical ref_count', async () => {
    const raw = await run({
      target: 'h3',
      stage: 'ref2va',
      shots: { duration_seconds: 8, shots: [{ what: 'x', who: 'A' }] },
      form_fields: {
        references: [
          { who: 'A', image: 'a.png' },
          { who: 'B', image: 'b.png' },
        ],
      },
    });
    expect(raw.audit.passed).toBe(false); // 审计闸门经 audit.passed 表达
    expect(raw.audit.gates.some((g: any) => g.rule === 'ref_count' && g.severity === 'critical')).toBe(true);
  });

  it('MF-3: critical gate keeps result for non-audit_only compile (ok=false but result.text present)', async () => {
    const raw = await run({
      target: 'h3',
      stage: 'ref2va',
      shots: { duration_seconds: 8, shots: [{ what: 'x', who: 'A' }] },
      form_fields: {
        references: [
          { who: 'A', image: 'a.png' },
          { who: 'B', image: 'b.png' },
        ],
      },
    });
    expect(raw.ok).toBe(false);
    expect(raw.result).toBeDefined();
    expect(typeof raw.result.text).toBe('string');
    expect(raw.result.text.length).toBeGreaterThan(0);
  });

  it('budget counter is official-tokenizer (T12 switch)', async () => {
    const raw = await run({ target: 'h3', shots: { duration_seconds: 6, shots: [{ what: 'x' }] } });
    expect(raw.audit.budget.counter).toBe('official-tokenizer');
  });

  it('Phase 5: MultishotPlan 形状输入 → 校验转换后编译（导演字段投影进正文）', async () => {
    const raw = await run({
      target: 'h3',
      shots: {
        total_duration: 9,
        shot_count: 2,
        shots: [
          {
            content: 'the harbour wakes.',
            camera: 'slow push along the pier',
            narrative_function: 'establish place',
            entry_state: 'still water',
            exit_state: 'ripples spreading',
            sound_focus: 'water lapping',
            start: 0,
            end: 5.5,
          },
          {
            content: 'a net is hauled up.',
            action: 'two fishermen lean back and pull',
            exit_state: 'net dripping over the rail',
            start: 5.5,
            end: 9,
          },
        ],
        continuity_ledger: { identity: 'two fishermen, unchanged', wardrobe_and_props: 'yellow slickers, coiled rope' },
      },
    });
    expect(raw.ok).toBe(true);
    const text: string = raw.result.text;
    expect(text).toContain('[Shot 1] establish place. the harbour wakes.');
    expect(text).toContain('The camera responds: slow push along the pier');
    expect(text).toContain('Carrying over: Exit: net dripping over the rail');
    expect(text).toContain('At 00:05.500,');
  });

  it('Phase 5: plan 缺 continuity_ledger.identity → critical plan gate 且不烧编译', async () => {
    const raw = await run({
      target: 'h3',
      shots: {
        total_duration: 9,
        shot_count: 1,
        shots: [{ content: 'a.', start: 0, end: 9 }],
        continuity_ledger: { wardrobe_and_props: 'x' },
      },
    });
    expect(raw.ok).toBe(false);
    expect(raw.result).toEqual({}); // plan critical → fail-fast envelope，result 为空对象（无正文）
    expect(raw.audit.gates.some((g: any) => g.rule === 'plan_ledger' && g.severity === 'critical')).toBe(true);
  });

  it('unknown target errors with DIALECT_NOT_AVAILABLE', async () => {
    await expect(
      runTool(stubCtx(), def(), { target: 'sd', shots: { duration_seconds: 6, shots: [{ what: 'x' }] } } as any),
    ).rejects.toThrow(/DIALECT_NOT_AVAILABLE/);
  });

  it('stage inference via tool: references → ref2va, else t2va, full_reference scenario → ref2va', async () => {
    // stage 推断收敛进 runStage normalize 单点（Task 6）；此处经工具入口做行为等价断言
    const withRefs = await run({
      target: 'h3',
      shots: {
        duration_seconds: 8,
        shots: [{ what: 'x', who: 'A' }],
        references: [{ kind: 'picture', who: 'A', image: 'a.png' }] as never,
      },
    });
    expect(withRefs.result.text).toContain('subject_definitions:'); // ref2va
    const noRefs = await run({ target: 'h3', shots: { duration_seconds: 6, shots: [{ what: 'x' }] } });
    expect(noRefs.result.text).toContain('integrated_multimodal_description:'); // t2va
    const fullRef = await run({
      target: 'h3',
      scenario_id: 'full_reference',
      form_fields: {
        subject: 'bai fa jian ke',
        scene: 'xue shan',
        duration_seconds: '10',
        ambient: 'feng xue',
        music: 'gu zheng',
        references: [{ kind: 'picture', who: 'Sword', image: 'snow.png', width: 1024, height: 1024 }],
      },
    });
    expect(fullRef.result.text).toContain('subject_definitions:'); // ref2va
  });

  // #50（2026-11-26 真实出稿诊断）：what 字段存在但为空串 vs 真缺，文案必须区分
  describe('compileH3 what 字段校验（#50）', () => {
    it('what:"" 报「为空或非字符串」而非自相矛盾的「缺少字段」', () => {
      expect(() => compileH3({ duration_seconds: 6, shots: [{ what: '' } as never] })).toThrow(
        /what 字段为空或非字符串.*S3 润色不得产出空 what/,
      );
    });

    it('what 字段真缺时报「缺少 what 字段」', () => {
      expect(() => compileH3({ duration_seconds: 6, shots: [{ who: 'A' } as never] })).toThrow(
        /缺少 what 字段/,
      );
    });
  });
});
