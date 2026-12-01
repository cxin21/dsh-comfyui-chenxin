/**
 * 2026-12-01 ⑦ krea2 禁意图外填充：persona 与 rules 必须携带「不加戏」约束。
 * 背景实证：krea2 对照样本把「纯黑背景单主体」扩写成多物件场景——writer 把
 * 隐含留白当成待填充的画布，加戏不是增强，是意图污染。
 * 锚定 kreaWriter（AgentRole 实例）而非导出的字符串常量，防止有人改结构后测试空转。
 * 2026-12-01 对抗性审查补正：AgentRole.rules 是声明面镜像，krea2 手写管线的真实
 * 注入点是 buildWriterTask 的 taskText（此前 rules 从不到达模型=死镜像）。真实
 * 注入点的断言在最后一个 it 里，与 AgentRole 镜像断言共用同一常量单一事实源。
 */
import { describe, expect, it } from 'vitest';
import { buildWriterTask, kreaWriter, KREA2_WRITER_RULES } from '../../src/packs/krea2/agents/writer.js';

describe('krea2 writer 禁意图外填充（⑦）', () => {
  it('rules 中存在禁添加元素条款', () => {
    const hit = kreaWriter.rules.find((rule) => /do not add (objects|elements)/i.test(rule));
    expect(hit, 'kreaWriter.rules 必须包含 Do not add objects/characters… 条款').toBeTruthy();
  });

  it('禁添加条款覆盖「隐含留白也要保留」', () => {
    const hit = kreaWriter.rules.find((rule) => /emptiness/i.test(rule));
    expect(hit, '条款必须明说 implied emptiness 保留').toBeTruthy();
  });

  it('persona 同样携带不加戏约束（persona 与 rules 双通道）', () => {
    expect(KREA2_WRITER_RULES).toBeDefined();
    // 声明面 persona 是独立文本通道，仍须自己带这条（kreaWriter.persona 引用它）
    expect(kreaWriter.persona).toMatch(/Do not add objects, characters or scene elements the request does not mention/);
  });

  it('kreaWriter 的 rules 长度与预算自洽（rulesTokens 220 放得下五条）', () => {
    // 松护栏：条款新增后 rules 数量应 ≥5；有人删条款会在这里暴露
    expect(kreaWriter.rules.length).toBeGreaterThanOrEqual(5);
  });

  it('buildWriterTask（真实注入点）的 taskText 携带 Hard rules 与禁添加条款', () => {
    // 对抗性审查定案：krea2 手写管线 runKreaPipeline 只把 buildWriterTask 产物
    // 作为子代理 prompt——AgentRole.rules/persona 若不进 taskText 就是对模型说空话。
    const task = buildWriterTask({ input: 'a single black cat on a plain black background', options: {}, data: {} });
    expect(task).toContain('Hard rules (binding):');
    expect(task).toMatch(/Do not add objects, characters, props or scene elements/);
    expect(task).toMatch(/keep it empty/);
    // 单一事实源：taskText 内的 rules 必须与 KREA2_WRITER_RULES 逐条一致（防两份漂移）
    for (const rule of KREA2_WRITER_RULES) {
      expect(task).toContain(rule);
    }
  });
});
