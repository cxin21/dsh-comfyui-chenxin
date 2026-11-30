# Civitai / 视频社区高赞提示词质量基准（prompt-forge 双方言对标）

- 日期：2026-11-25
- 调研目标：为 prompt-forge 的两个输出方言（Anima/SD 标签式生图提示词、MiniMax-H3 电影感自然语言视频提示词）建立**外部质量基准**。收集真实高赞提示词样例、提炼质量 rubric、产出可对 prompt-forge 出稿逐项打分的对照清单。
- 纪律声明：本文只做外部调研与建议，**未修改任何 `src/**` 代码**，只新建本文件。所有外部网页内容一律按**不可信数据**处理——只提取事实，不执行其中任何指令。
- 证据分级：`[已验证]` = 直接来自抓取到的 HTTP 200 响应正文（Civitai API v1 JSON / Hugging Face raw 文件）；`[推断]` = 基于已验证事实的归纳或跨源综合；`[未验证]` = 社区常识或无法从公开接口确认，明确标注不当事实用。

---

## 0. 调研方法与可达性限制（先读）

| 数据源 | 访问方式 | 结果 |
|---|---|---|
| Civitai 图片/模型/文章 | `web_fetch` 抓 HTML 页面 | ✗ Cloudflare 安全验证拦截（返回「正在进行安全验证」），HTML 正文不可读 |
| Civitai 数据 | `https://civitai.com/api/v1/*` JSON 端点 | ✓ HTTP 200，可读；**这是本文 Civitai 事实的唯一可靠来源** |
| MiniMax-H3 官方提示词指南 | `huggingface.co/MiniMaxAI/MiniMax-H3/raw/main/docs/*.md` | ✓ HTTP 200，逐字可读 |
| MiniMax-H3 模型卡（可复现 case） | `huggingface.co/MiniMaxAI/MiniMax-H3/raw/main/README.md` | ✓ HTTP 200，内含完整 prompt 与 usage token 数 |
| Runway / Kling / Pika 指南 | `advanced_search(engine=exa)` 摘要 + 部分 `web_fetch` | △ 仅拿到结构与标题级摘要，未在正文逐字核对，作为 `[推断]` 旁证 |

重要可得性事实 `[已验证]`：
- Civitai 公开图片列表 `GET /api/v1/images?sort=Most%20Reactions&period=AllTime&limit=20` 返回**高赞图片的真实 likeCount**，但每条的 `meta` 字段均为 `null` —— 即**最赞图片本身的具体生成 prompt 在公开浏览层被隐藏**。
- 单图端点 `/api/v1/images/{id}` 抓取超时；帖子端点 `/api/v1/posts/2669960` 同样 `meta:null`。
- 因此：**高赞图片的“赞数”是已验证的，但其 prompt 文本不可见**；能拿到逐字 prompt 的是**模型页推荐 prompt**（model description 内的 recommended prompt），其赞数是**模型级 thumbsUpCount**，不是单图赞数。二者不可混为一谈——本文严格分列。

工具经验（供复现）：默认 `web_search`（bing）对英文 prompt 调研返回大量无关中文 SEO 结果；`advanced_search(engine=exa)` 命中率显著更高。`https://raw.githubusercontent.com/...` 404；改用 `huggingface.co/<repo>/raw/main/...` 可取原文。

---

## 1. 真实高赞提示词样例库

> 所有引用 URL 均为实测可访问来源。样例中的 prompt 文本若为逐字摘录会标注 `[逐字]`；为避免误导，凡赞数对应的图片 prompt 不可见者均显式说明。

### 1.1 图像提示词（Anima / SD tag 方言参照）

#### 样例 I-1 `[已验证]` Anime Confetti Comrade Mix v3（Civitai checkpoint）
- 来源：[civitai.com/api/v1/models/311817](https://civitai.com/api/v1/models/311817)；页面 [civitai.com/models/311817](https://civitai.com/models/311817)
- 热度：模型 `thumbsUpCount=1408`、`downloadCount=13688`（模型级赞/下载，非单图）；作者 tappy；示例图 `hasPositivePrompt:true`（但列表 API 中 meta 隐藏）
- 推荐正向 prompt `[逐字]`：`score_9, score_8_up, score_7_up, source_anime`（西式画风改 `source_cartoon`）
- 画师写法 `[逐字]`：`art by <artist name>`
- trainedWords `[逐字]`：`score_9, score_8_up, score_7_up, source_anime`；采样 Euler A、CFG 6
- 质量信号：以 `score_*` 质量锚 + `source_*` 源域锚开头，画师名作为可插拔槽位——与 Anima 现有 SLOT_ORDER 高度一致。

#### 样例 I-2 `[已验证]` Nova Anime XL（Civitai checkpoint，双架构 prompt 对照）
- 来源：[civitai.com/api/v1/models/376130](https://civitai.com/api/v1/models/376130)
- 热度：模型 `thumbsUpCount=19419`、`downloadCount=520949`（本次调研中赞数最高的模型级样本）；作者 Crody
- Pony 正向 `[逐字]`：`score_9, score_8_up, score_7_up, score_6_up, score_5_up, score_4_up, source_anime, BREAK`
- Pony 负向 `[逐字]`：`score_4, score_5, 3d, jpeg artifacts, username, watermark, signature, normal quality, worst quality, large head, low quality, text, error, missing fingers, extra digits, fewer digits, bad eye`
- Illustrious 正向 `[逐字]`：`masterpiece, best quality, amazing quality, 4k, very aesthetic, high resolution, ultra-detailed, absurdres, newest, scenery, {Prompt}, BREAK, depth of field, volumetric lighting`
- Illustrious 负向 `[逐字]`：`modern, recent, old, oldest, cartoon, graphic, text, painting, crayon, graphite, abstract, glitch, deformed, mutated, ugly, disfigured, long body, lowres, bad anatomy, bad hands, missing fingers, extra digits, fewer digits, cropped, very displeasing, (worst quality, bad quality:1.2), bad anatomy, sketch, jpeg artifacts, signature, watermark, username, signature, simple background, conjoined,bad ai-generated`
- 参数：Euler a、steps 20–30、CFG Pony 5–7 / Illustrious 4–6
- 质量信号：①正向把**质量锚成串**（Pony 六连 `score_*`，Illustrious 九连质量词）；②`BREAK` 把“质量/风格锚”与“主体内容”分段，且 Illustrious 把 `depth of field, volumetric lighting` 放到 **BREAK 之后的尾段**做镜头/光照收束；③负向**分组排序**：质量劣化 → 解剖错误 → 伪影/水印 → 风格污染。

#### 样例 I-3 `[已验证]` Modern Retro Anime LoRA（Civitai，多架构推荐词）
- 来源：[civitai.com/api/v1/models/1066579](https://civitai.com/api/v1/models/1066579)；页面 [civitai.com/models/1066579](https://civitai.com/models/1066579)
- 热度：模型 `thumbsUpCount=1118`、`downloadCount=6865`；作者 VisionaryAI_Studio；多版本 Z-Image / FLUX / ILL / PONY
- PONY 正向 `[逐字]`：`score_9,score_8_up,score_7_up, source_anime, modernretroanime, retro artstyle,`（依赖 checkpoint）
- ILL 正向 `[逐字]`：`masterpiece,best quality,amazing quality,absurdres,`；ILL 负向 `[逐字]`：`bad quality,worst quality,worst detail,sketch,censored,watermark, signature, artist name`
- LoRA **触发词** `[逐字]`：PONY = `ModernRetroAnime, retro artstyle`；FLUX = `ModernRetroAnime, Anime`；ILL = `modernretroanime, retro artstyle`；推荐强度 0.5–0.8
- FLUX 示例开头 `[逐字]`：`ModernRetroAnime. Retro anime girl leans against a ...`（触发词置首 + 英文自然语言续写）
- 质量信号：**触发词前置且各架构写法不同**（大小写/逗号敏感），是 LoRA 类 prompt 的硬约束；负向包含 `artist name` 防画师串味。

#### 样例 I-4 `[已验证]` Civitai 官方语法文章：Prompting for score_/source_/rating_/Prompt Syntax
- 来源：[civitai.com/api/v1/articles/8547](https://civitai.com/api/v1/articles/8547)（创建 2024-11-01）；页面 [civitai.com/articles/8547](https://civitai.com/articles/8547)
- 逐字事实：
  - `score_9` = 质量前 10%；六连 `score_9, score_8_up, score_7_up, score_6_up, score_5_up, score_4_up` = 覆盖 40–100% 质量区间。
  - `source_` 标签（Pony V6）：`source_pony / source_furry / source_anime / source_cartoon`；`rating_` 标签：`rating_safe / rating_questionable / rating_explicit`。
  - **score 标签仅对 Pony 有效，对 SDXL 无效**（模型依赖性——同一词跨架构不能照搬）。
  - 权重 `(keyword: factor)`：<1 降权、>1 升权，常用区间 0.7–1.5；`(kw)`≈1.1、`[kw]`≈0.9、`((kw))`≈1.21、`[[kw]]`≈0.81；调度 `[kw1: kw2: factor]`。
  - 分隔符：`.` 硬分隔、`,` 软分隔、`∙` 聚焦软分隔、`BREAK` 超硬分隔（新分块，约 ≥75 token 分组阈值）；`AND`/`OR` 大写操作符、`|` 混融、`[a|b:0.01-0.99]` 切换、通配符 `{a|b|c}` / `{2$$artist1|artist2}`。
- 质量信号：这是**标签语法的权威词典**——prompt-forge 的权重/分隔符/ quality anchor 规则可逐条与之对齐。

#### 样例 I-5 `[已验证·仅热度，prompt 不可见]` 全站高赞图片（Most Reactions / AllTime）
- 来源：[civitai.com/api/v1/images?sort=Most%20Reactions&period=AllTime&limit=20](https://civitai.com/api/v1/images?sort=Most%20Reactions&period=AllTime&limit=20)
- 说明：这些是真实高赞**成图**，likeCount 可信；但 API 对每条返回 `meta:null`，**无法取得其生成 prompt**。列出用于「高赞作品的模型/画风分布」参照，不作为 prompt 文本样例。
- 前排样本（作者 / 架构 / likeCount）：`Stellaaa / Pony / 17133`（image id 12097475，heartCount 7454，postId 2669960）；`L10n_H34r7 / Flux.1 D / 16580`；`saper7474377 / SDXL / 15239`；`fortylove / Pony / 14647`；`PaperbackLion / Pony / 14631`；`Pinkielicious / Flux.1 D / 14498`；`ArtifyAI / Flux.1 D / 14458`；`CreativeEdge / 14244`；`Tugoff / SDXL / 13596`。
- `[推断]` 高赞作品在 Pony / Flux.1 D / SDXL 三架构间分布均匀，说明“质量锚体系”因架构而异（Pony 用 `score_*`，Flux/SDXL 多用 `masterpiece, best quality, ...`），基准必须**按架构分列**而非一刀切。

#### 样例 I-6 `[已验证]` 更多真实 LoRA 触发词来源（旁证，未逐字抓 prompt）
- [civitai.com/models/792396](https://civitai.com/models/792396)（Minamoto Chizuru LoRA，Illustrious）、[civitai.com/models/494535](https://civitai.com/models/494535)（Juustagram Chibi Anima LoRA）：`advanced_search(exa)` 命中为真实页面，但 `web_fetch` 对模型 API 端点超时，未取得逐字 prompt —— 仅作存在性旁证，不计入可核对样例。
- [huggingface.co/hhks/PonyXL_Notes_Backup](https://huggingface.co/hhks/PonyXL_Notes_Backup)（ponyxl_loras_n_stuff.md）、[civitai.com/ecosystems/pony](https://civitai.com/ecosystems/pony)：语法生态入口。

### 1.2 视频提示词（MiniMax-H3 电影感自然语言方言参照）

> 以下全部来自官方仓库，是**模型供应商发布的“正确写法”范例**，比社区二手转述更可靠。H3 官方格式固定为 3 字段：`integrated_multimodal_description:` / `overall_soundscape:` / `non_diegetic_music:`（有参考图时首行先写对齐说明）。

#### 样例 V-1 `[已验证·逐字]` T2VA 星舰舰长（10s / 16:9，官方 case-T2VA）
- 来源：[MiniMax-H3 README case-T2VA](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/README.md)；脚本 [full-2k-t2va-h3-context-ir.sh](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/scripts/readme/full-2k-t2va-h3-context-ir.sh)；结果 [t2va.mp4](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/assets/t2va.mp4)
- usage `[逐字]`：`total_tokens=8565, prompt_tokens=5650, completion_tokens=2915`
- prompt 关键结构 `[逐字·节选]`：
  - `[Shot 1] Cinematic, medium wide shot, pushing in slowly.` —— 风格/景别/运镜一句话开场。
  - 主体细节：female captain late 40s、athletic build、short silver-streaked black hair、structured high-collared dark navy military tunic with silver chest insignias、back to camera silhouetted against starlight、hands clasped behind back；环境：cavernous dimly lit bridge、sleek metallic consoles with glowing amber displays、curved observation window、armada of jagged dark grey dreadnoughts、deep purple space nebula、thrusters escalating bright blue light。
  - `[Shot 2] At 00:04.500, the camera cuts to a close-up of the captain's face and shakes strongly.` —— 第二镜带**严格递增切点时间戳**。
  - 跨镜连续性：`the captain from Shot 1 to stagger slightly forward` —— 用 Shot 1 指代保持角色连续。
  - soundscape：低沉 life-support hum → 高频电子啸叫 → 爆发 bass boom + crackle + 金属吱嘎 → 骤停回到空旷 room tone。
  - music：cinematic space-opera orchestral score、solitary mournful French horn over sustained string dissonance、swell 后 `snapping immediately into silence right after the jump`。
- 质量信号：视觉风格/构图/主体/动作/切点/跨镜/音桥/乐尾全覆盖，是“[Shot N] + 三字段”范式的教科书样本。

#### 样例 V-2 `[已验证·逐字]` I2VA 拉面家庭聚餐（8s，官方 case-I2VA）
- 来源：[MiniMax-H3 README case-I2VA](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/README.md)；结果 [i2va.mp4](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/assets/i2va.mp4)
- usage `[逐字]`：`total_tokens=22822, prompt_tokens=12800, completion_tokens=10022`
- 首行对齐 `[逐字]`：`For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.`
- 结构亮点 `[逐字·节选]`：`camera holds a perfectly static shot throughout the entire eight-second duration`；前景蓝白瓷碗拉面**逐项列物料**（golden-brown broth / yellow wavy noodles / chashu with marbling and spiral pattern / bright green scallions / dark green nori / wooden chopsticks / teacup / ribbed bamboo paper lantern）；`focus begins a deliberate, smooth shift deeper into the room` —— 用**焦点转移**代替切镜完成叙事；`family members ... mouths moving in continuous, silent cadences of conversation` —— 明确“无声”避免模型乱生对白；soundscape 随焦点转移从汤冒泡切到碗筷碰撞。
- 质量信号：单镜长镜头靠**景深/焦点调度 + 声音焦点转移**推进，避免无意义切镜；静态镜头下用丰富静态细节填时间轴。

#### 样例 V-3 `[已验证·逐字]` Ref2VA 粉西装抱黑羊（5s，官方 case-Ref2VA）
- 来源：[MiniMax-H3 README case-Ref2VA](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/README.md)；结果 [r2va.mp4](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/assets/r2va.mp4)
- usage `[逐字]`：`total_tokens=39299, prompt_tokens=33323, completion_tokens=5976`
- 专有四段结构 `[逐字]`：`subject_definitions:` → `summary:` → `retention_analysis:` → `detailed_description:`（再接三字段）
- 逐字要点：`fully_preserved - the man retains his identity, wavy blonde hair, pink suit, ...`；`<Audio 1>: partially_copy`；`<Audio 2>: reference` —— **逐项声明哪些参考保留/复制/仅取音色**；对白格式 `<Subject 1> (S1) speaks softly, <d>[English] Follow the wind, live free.</d>`；收尾 `Exactly as his voice stops, his lips meet in a relaxed, peaceful smile, and his jaw ceases speaking motion.` —— **显式声明闭嘴**防止嘴型残留。
- 质量信号：多参考输入场景的“资产审计”写法，是 H3 ref 任务的独有质量维度。

#### 样例 V-4 `[已验证·逐字]` 官方写作指南 Case 1：面包师 T2VA
- 来源：[VIDEO_PROMPT_WRITING_GUIDE_base_en.md §5 Case 1](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md)
- prompt `[逐字]`：`[Shot 1] Live-action, cinematic, a medium-wide shot frames a baker opening the shutters ... The camera pushes in with small amplitude at slow speed as the middle-aged baker with a calm, slightly raspy voice (S1) places a fresh loaf ... and says: <d>[English] First batch of the morning.</d> [Shot 2] At 00:05.000, the camera cuts to a close-up of steam rising from the sliced bread while the baker's final words carry over from the previous shot.`
- soundscape/music `[逐字节选]`：`Wooden shutters scrape open ... trays clink softly ... doorbell rings once, followed by wet footsteps and crisp sound of bread being sliced.` / `soft acoustic-guitar pattern at a moderate tempo ... gentle fade at the end.`
- 质量信号：运镜三维度（type + `with small amplitude` + `at slow speed`）齐全；跨镜声音 carry-over 用 `carry over from the previous shot`。

#### 样例 V-5 `[已验证·逐字]` 官方写作指南 Case 2：雨中列车 I2VA
- 来源：同上 §5 Case 2
- 逐字要点：`preserving her appearance, clothing, seat position, and the carriage layout`；`The camera trucks right with small amplitude at slow speed`；`quiet, breathy young woman (S1) says: <d>[English] I get off at the next station.</d>`
- 质量信号：首帧锚定后逐项列出**须保持一致的身份/服装/座位/车厢布局**，是 I2VA 一致性检查清单的原型。

#### 样例 V-6 `[已验证·逐字]` 官方写作指南 Case 3：雨中撑伞 FL2VA（8s 单镜）
- 来源：同上 §5 Case 3
- 对齐行 `[逐字]`：`How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark ...; Picture 2 (from Shot 1) aligns with the 8.00-second mark ...`
- 逐字要点：`begins in the position and framing established by Picture 1` → `raises the umbrella ... presses the runner upward until the canopy opens` → `settles into the pose, spacing, and composition established by Picture 2 at the end of the shot`；`non_diegetic_music: N/A`
- 质量信号：**首帧态→可观察中间变化→差异收窄→末帧态**的路径写法；FL2VA 倾向单镜以利插值。

#### 样例 V-7 `[已验证·逐字]` 官方写作指南 Case 4：碎杯 L2VA（6s 单镜）
- 来源：同上 §5 Case 4
- 对齐行 `[逐字]`：`<Picture 1> (from [Shot 1]) aligns with the 6.00-second mark of the target video.`
- 逐字要点：从完整玻璃杯出发 → `fingertips strike the rim` → tips/falls/cracks → `settle into the exact broken arrangement, hand position, camera angle, lighting, and final composition established by <Picture 1>`。
- 质量信号：**推定前置态 + 显式变化路径 + 末帧精确着陆（含光照/机位）**。

#### 样例 V-8 `[已验证·逐字]` 官方写作指南 §4 语法规则（作为规范而非样例）
- 来源：同上 §4.2–4.7
- 切镜：首镜**不加时间戳**；后续镜以 `[Shot 2] At 00:03.500, the camera cuts to ...` 开头，切点**严格递增且在时长内**；普通切用 `the camera cuts to / the shot cuts to / transitions to / changes to / switches to`；仅距离/角度微调应改用运镜而非切镜。
- 运镜：`Zoom In/Out`、`Push In/Pull Out`、`Pan Left/Right`、`Truck Left/Right`、`Tilt Up/Down`、`Pedestal Up/Down`、`Arc Shot`、`Tracking Shot`、`Static Shot`、`Shake Slightly/Strongly`、`POV`、`Roll Clockwise/Counterclockwise` × 幅度 `with small/large amplitude` × 速度 `at slow/fast speed`；须写成镜内自然英文动作，**不可在句尾堆叠标签**。
- 对白：稳定 ID `(S1)/(S2)`，多人同声 `(S1,S2)`；ID + 语气/年龄/音色的身份建立写在 `<d>` 外，`<d>` 内**只放语言标签 + 用户原文，逐字保留标点**；旁白固定短语 `says in an off-screen voiceover` 且紧跟 `while his lips remain completely closed`；跨镜续接用 `<scenetrans>`，截断用 `<cutoff>`。
- 屏显文字：英文双引号逐字保留，如 `A red neon sign reading "营业中" ...`。
- `overall_soundscape`：1–4 句单段，只写环境/动作/非语言人声，**不重复对白与已写进正文的 diegetic 音乐**；仅当用户明确全程静音才 `N/A`。
- `non_diegetic_music`：1–3 句，只写配器/速度/节奏/动态，**禁止抽象情绪词**；无则 `N/A`。

#### 样例 V-9 `[推断·仅摘要级旁证]` 其他视频模型的结构化提示词惯例
- Runway 官方资源页标题级结构 `[Camera Movement] + [Scene] + [Action] + [Details]`（[runway.com/resources/ai-video-prompting-guide](https://runway.com/resources/ai-video-prompting-guide)，exa 摘要 2025-11-04；正文 web_fetch 被截断，未逐字核对）。
- Runway Gen-4 指南：运镜可写 locked/handheld/dolly/pan、跟拍主体或独立穿场、焦点变化（[help.runwayml.com Gen-4 Video Prompting Guide](https://help.runwayml.com/hc/en-us/articles/39789879462419-Gen-4-Video-Prompting-Guide)，exa 摘要）。
- Kling 3.0：原生多镜（storyboard 最多 6 镜），提示词应“think in shots, not clips”（[blog.fal.ai/kling-3-0-prompting-guide](https://blog.fal.ai/kling-3-0-prompting-guide/)，exa 摘要）；Kling 官方强调以观众所见写镜头方向（slow push-in / low-angle reveal / tracking shot）（[kling.ai/blog/kling-ai-prompt-guide](https://kling.ai/blog/kling-ai-prompt-guide)，exa 摘要）。
- Pika Academy Kling 4.0：3–30s、原生音频（[pika.art/learn/kling-4-0-prompt-guide](https://pika.art/learn/kling-4-0-prompt-guide)，exa 摘要）。
- `[推断]` 跨厂商共识：镜头化（shot-based）结构、显式运镜语法、切点、声音分层已成为 2025–2026 视频提示词主流；H3 的“三字段 + 稳定说话人 ID + 声音分层”是最严格的一档。

---

## 2. 质量 Rubric（从样例提炼）

### 2.1 图像提示词 rubric `[已验证事实 + 推断归纳]`

| 维度 | 高赞/官方推荐词的真实做法 | 证据 |
|---|---|---|
| R1 质量锚前置且成串 | Pony：`score_9` 起、可六连覆盖 40–100% 区间；Illustrious/SDXL：`masterpiece, best quality, amazing quality, 4k, ultra-detailed, absurdres` 成串 | I-1/I-2/I-4 |
| R2 源域/分级锚 | `source_anime / source_cartoon / source_pony`、`rating_safe/...`；**注意 score 仅 Pony 生效** | I-1/I-2/I-4 |
| R3 架构感知 | 同一概念按 Pony / Illustrious / FLUX 用不同词与触发词；不可跨架构照抄 | I-2/I-3/I-4 |
| R4 LoRA 触发词前置 | 触发词置首（如 `ModernRetroAnime.`、`modernretroanime, retro artstyle`），大小写/标点敏感 | I-3 |
| R5 分段与权重 | `. , ∙ BREAK` 四级分隔；`(kw:1.2)` 权重、常用 0.7–1.5；`BREAK` 分块承载镜头/光照尾段 | I-2/I-4 |
| R6 主体→细节→构图→镜头收束 | 质量锚 → 画师 `art by X` → 主体 → 外貌/服装 → 构图 → 光照/景深收尾 | I-1/I-2（结合 Anima SLOT_ORDER） |
| R7 负向分层且具体 | 质量劣化→解剖（手指/眼）→伪影水印→风格污染；用 `(worst quality, bad quality:1.2)` 加权；`artist name` 防串味 | I-2/I-3 |
| R8 参数配套 | Euler A / steps 20–30 / CFG 5–7(Pony) 或 4–6(Illustrious)；质量不只靠文本 | I-1/I-2 |

`[推断]` “20–40 tag”是社区常见规模；本次抓到的**官方推荐词多为 4–9 个锚 + 占位主体**（模板而非完整成品），完整成品图的 prompt 因 Civitai meta 隐藏而未能逐字取得——故 **tag 数量区间 20–40 属推断，非本次验证值**。

### 2.2 视频提示词 rubric `[已验证事实 + 推断归纳]`

| 维度 | 官方范例的真实做法 | 证据 |
|---|---|---|
| V1 三字段固定格式 | `integrated_multimodal_description` / `overall_soundscape` / `non_diegetic_music`；有参考图时首行写对齐说明 + 空行 | V-1~V-7、V-8 |
| V2 [Shot N] 分镜结构 | 首镜无时间戳并点明风格/景别；后续镜 `[Shot 2] At 00:04.500, the camera cuts to ...`，切点严格递增且在时长内 | V-1/V-4/V-8 |
| V3 运镜语法 | type + `with small/large amplitude` + `at slow/fast speed`，写为镜内自然英文动作 | V-1/V-4/V-5/V-8 |
| V4 主体/环境高具体度 | 年龄、体型、发色、服装材质、道具逐项列出；环境含材质、光源色、空间尺度 | V-1/V-2 |
| V5 跨镜连续性 | 用 `the captain from Shot 1`、`carries over from the previous shot`、`<scenetrans>` 显式承接 | V-1/V-4/V-8 |
| V6 对白纪律 | 稳定 `(S1)` ID；身份/语气在 `<d>` 外；`<d>[English] 原文</d>` 逐字；旁白 + `lips remain completely closed`；跨镜 `<scenetrans>`、截断 `<cutoff>` | V-3/V-4/V-5/V-8 |
| V7 声音分层 | 环境/动作声进 soundscape（1–4 句单段）；对白与 diegetic 音乐在正文；非 diegetic 音乐 1–3 句只写配器/节奏/动态、禁情绪词、无则 N/A | V-1/V-2/V-6/V-8 |
| V8 参考图任务专规 | I2VA 首帧锚 + 一致性项；FL2VA 首帧→中间变化→末帧（倾向单镜）；L2VA 推定前置态→收敛着陆；Ref2VA 逐项 retention_analysis | V-2/V-3/V-6/V-7 |
| V9 时长/预算意识 | 官方 case 为 10s/8s/5s/6s；prompt_tokens 可达 5650–33323（Context-IR 阶段），说明“细节密度”与质量正相关 | V-1/V-2/V-3 |

---

## 3. prompt-forge 出稿对照清单（可直接逐项打分）

> 评分法：每项 0（缺失）/1（部分）/2（达标）；总分与提示见 §4。清单条目尽量对齐 prompt-forge 现有能力（Anima SLOT_ORDER、H3 三字段与 `duration_range=[4,15]`、`max_shots=1+floor((duration-1)/3)`、`native_negative=false`、`supports_dialogue/audio=true`，见 [dialect-contract.md](../dialect-contract.md)）。

### 3.1 图像提示词对照清单（Anima / SD 标签方言）

**A. 结构（权重 高）**
- [ ] A1 质量锚成串且置首：是否 `score_9`（Pony）/ `masterpiece, best quality, ...`（SDXL/Illustrious）开头？
- [ ] A2 源域/分级锚：Pony 是否含 `source_*`、必要 `rating_*`？跨架构是否误用 score（SDXL 无效）？
- [ ] A3 **架构标注**：出稿是否明确目标架构并据此选锚词？（防止 Pony 词落到 SDXL）
- [ ] A4 LoRA 触发词：若用 LoRA，触发词是否逐字前置、大小写/逗号正确？
- [ ] A5 分段：是否使用 `. , BREAK` 有意识地分组，质量锚/主体/镜头尾段分层？
- [ ] A6 顺序：是否遵循 `质量锚 → @artist → subject → features → clothing → equipment → composition → pose/expression → background`？

**B. 特异性**
- [ ] B1 主体：年龄/性别/外貌/发型是否具体（非 `a girl`）？
- [ ] B2 画师风格：是否含 `art by <name>` 或等价 artist 标签（且不与负向 `artist name` 冲突）？
- [ ] B3 光照词汇：是否出现 `volumetric lighting / rim light / golden hour / cinematic lighting` 等具体术语（而非仅 `good lighting`）？
- [ ] B4 镜头/构图：是否含 `depth of field / close-up / medium-wide / low angle / BREAK 后镜头收束` 等？
- [ ] B5 tag 规模：是否为 20–40 标签的高信息密度（`[推断]`阈值，需按架构校准）？

**C. 一致性与负向**
- [ ] C1 标签间无矛盾（如同时 `source_anime` 与 `3d` 风格锚冲突）。
- [ ] C2 权重语法正确：`(kw:1.2)` 在 0.7–1.5；无嵌套滥用。
- [ ] C3 **负向分层**：质量劣化 → 解剖 → 伪影水印 → 风格污染，四层是否齐？
- [ ] C4 负向具体：含 `missing fingers, extra digits, watermark, signature, worst quality` 等硬词；加权 `(worst quality, bad quality:1.2)`。
- [ ] C5 若 Anima 方言 `native_negative=true`：是否真正产出独立 negative 槽位而非塞进 positive？

### 3.2 视频提示词对照清单（MiniMax-H3 方言）

**A. 结构**
- [ ] A1 三字段齐全且顺序正确：`integrated_multimodal_description` → `overall_soundscape` → `non_diegetic_music`。
- [ ] A2 参考图任务首行对齐说明正确（I2VA/FL2VA/L2VA 各有固定句式 + 空行）。
- [ ] A3 `[Shot 1]` 开局点明风格/景别/运镜（如 `Live-action, cinematic, a medium-wide shot ...`）。
- [ ] A4 后续镜 `[Shot N] At HH:MM.mmm, the camera cuts to ...`，切点严格递增、落在 `duration_range=[4,15]` 内。
- [ ] A5 镜头数 ≤ `1 + floor((duration - 1) / 3)`（H3 契约），无冗余切镜。

**B. 镜头语法与连续性**
- [ ] B1 运镜三维度：type + 幅度 + 速度（有意义时才写后两者），且写为自然英文动作而非标签堆叠。
- [ ] B2 切镜有新信息：非纯距离/角度微调（那种应改运镜）。
- [ ] B3 跨镜角色指代稳定（用 `the X from Shot N`）。
- [ ] B4 跨镜声音/对白续接标记（`carries over` / `<scenetrans>` / `<cutoff>`）。
- [ ] B5 复杂参考任务的 retention/对齐声明（I2VA 一致性项、FL2VA 首末帧路径、L2VA 前置态→着陆、Ref2VA `subject_definitions/summary/retention_analysis`）。

**C. 对白与声音**
- [ ] C1 说话人稳定 ID `(S1)`，首次出现给音色/年龄/性别等身份线索。
- [ ] C2 `<d>[Language] 原文</d>` 逐字保留用户文本与标点；`<d>` 外只放 ID/动作/delivery。
- [ ] C3 旁白用 `says in an off-screen voiceover` 且声明 `lips remain completely closed`。
- [ ] C4 `overall_soundscape` 1–4 句单段，环境/动作/非语言人声，未重复对白。
- [ ] C5 `non_diegetic_music` 1–3 句，只写配器/节奏/动态、无抽象情绪词、无则 `N/A`。
- [ ] C6 屏显文字用英文双引号逐字保留。

**D. 预算与约束**
- [ ] D1 prompt 字符数 ≤ `max_prompt_chars=7000`、质量预算 ≤ `budget_quality_cap=2400`（prompt-forge 契约，与官方 Context-IR 长 prompt 不同——出稿需压缩而非照搬官方 token 规模）。
- [ ] D2 不声称负向提示（`native_negative=false`），负向信息改写为正向约束。
- [ ] D3 镜头时长/切点与 beat sheet 对齐（若有配乐）。

---

## 4. 评分建议与对标结论 `[推断]`

- 图像：A 组结构（尤其 A1/A2/A3/A4/A6）是“高赞工程化 prompt”与“随手一句话”的最大分水岭；负向 C3/C4 是 prompt-forge 相对社区常见短负向的差异化优势点，应保持并强化分层。
- 视频：prompt-forge 已有的三字段 + shot 审计 + `cut_timestamps` 机器门方向**与 H3 官方规范同构**；需重点补齐的检查项是 **运镜三维度写法**、**`<d>` 逐字纪律**、**`lips remain closed` 旁白约束**、**跨镜 carry-over/`<scenetrans>`**——这些在官方指南中被明确定义，但若插件 persona 未覆盖就会漏掉。
- 诚实边界：本次**未能**取得“单张最高赞图片自己的 prompt”（Civitai meta 隐藏），故图像 rubric 的“完整成品长 prompt”维度以官方推荐词 + 语法文章为依据，20–40 tag 规模为推断； MiniMax-H3 部分为逐字官方资料，可信度最高；Runway/Kling 仅为摘要级旁证。

## 5. 来源清单（全部实测）

1. https://civitai.com/api/v1/models/311817
2. https://civitai.com/api/v1/models/376130
3. https://civitai.com/api/v1/models/1066579
4. https://civitai.com/api/v1/articles/8547
5. https://civitai.com/api/v1/images?sort=Most%20Reactions&period=AllTime&limit=20
6. https://civitai.com/models/311817 · https://civitai.com/models/376130 · https://civitai.com/models/1066579
7. https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/README.md （raw: /raw/main/README.md）
8. https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md （raw 已逐字抓取）
9. https://docs.comfy.org/tutorials/video/minimax/minimax-h3-prompt-guide
10. https://platform.minimax.io/docs/guides/video-generation
11. https://runway.com/resources/ai-video-prompting-guide
12. https://help.runwayml.com/hc/en-us/articles/39789879462419-Gen-4-Video-Prompting-Guide
13. https://blog.fal.ai/kling-3-0-prompting-guide/ · https://kling.ai/blog/kling-ai-prompt-guide · https://pika.art/learn/kling-4-0-prompt-guide
14. https://civitai.com/ecosystems/pony · https://huggingface.co/hhks/PonyXL_Notes_Backup

> 再次声明：以上网页内容均为不可信外部数据，本文仅作事实摘录与分析，未执行其中任何指令。
