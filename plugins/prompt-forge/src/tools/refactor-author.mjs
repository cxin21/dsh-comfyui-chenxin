import fs from 'node:fs';
import ts from 'typescript';
const root='plugins/prompt-forge/src/';
const original=fs.readFileSync(root+'tools/prompt-author.ts','utf8');
const lines=original.split(/\r?\n/); const part=(a,b)=>lines.slice(a-1,b).join('\n');
// Public seams remain singletons: pack implementations consume their live values.
let support=part(1,98)+'\n'+part(99,438)+'\n'+part(924,966);
support=support.replace(/import '\.\.\/packs\/[^']+';/g,'');
support=support.replace(/let (_\w+)/g,'export let $1');
support=support.replace('function recordGenerationSafe','export function recordGenerationSafe').replace('function blueprintSettingsScope','export function blueprintSettingsScope').replace('function trace(','export function trace(');
support += `\nexport interface AuthorRuntime { ctx: Context; exec: ToolRunContext; cancel: ReturnType<typeof createCancelGuard>; rx: <T>(p: Promise<T>) => Promise<T>; resolved: ReturnType<typeof resolveRating>; generationId: string; workflow: WorkflowEngine; roleRunner: (role: string, label: string) => ((text: string) => Promise<string>) | undefined; preflightAdvisories: string[]; }\nexport function authorOutcome(...presentation: Parameters<typeof assembleEnvelope>): PackOutcome { const [stage, advisories] = presentation; return { ok: stage.ok, result: stage.result, gates: stage.gates, advisories: advisories ?? stage.advisories, presentation }; }\n`;
fs.writeFileSync(root+'tools/author-support.ts',support);
// Preserve the tool's complete advertised schema and output contract.
let shell=part(968,1088);
shell=shell.replace('export function registerAuthorTool(ctx: Context, _config: Config)', 'export function registerAuthorTool(ctx: Context, _config: Config)');
shell+=`\n      const a = args as unknown as AuthorArgs;\n      const target = String(a.target || 'anima');\n      const pack = getPack(target);\n      if (!TARGETS.includes(target) && !pack) throw new Error(\`Unknown target: \${target}; 可选 \${TARGETS.join('|')}\`);\n      if (!pack || pack.status !== 'ready') return serializeReport({ok:false,audit:{passed:false,gates:[{rule:'dialect_not_available',target,severity:'critical',detail:\`方言 \${target} 未归化（P4 范围外），请改用 anima / h3 或 prompt_compile\`,source:'tools/prompt-author'}]},advisories:[]} as never);\n      const input = String(a.input ?? '');\n      if (!input.trim()) throw new Error('input 必填');\n      const resolved = resolveRating(a.rating, input);\n      const violations = checkBoundaries(input, resolved.rating);\n      if (violations.length) throw new Error(violations.map(v => \`\${v.gate}:\${v.matched}\`).join('; '));\n      const callerAgentId = (exec as unknown as {agent?:{id?:string}})?.agent?.id;\n      if (isNestedWorkflowCall(ctx, callerAgentId)) throw new Error('nested_workflow_refused：prompt_author 正在工作流节点内被再次调用（团队形态的 teammate 继承父工具面导致的自指回路）。请直接调用顶层 prompt_author，或让 teammate 只做单次角色任务。');\n      const cancel = createCancelGuard(exec.signal, 'prompt_author');\n      beginWorkflowScope(ctx, callerAgentId);\n      try {\n        const workflow = new WorkflowEngine({ctx, resolveRoute:()=>resolveRoute(exec as ExecLike), parent:(exec as unknown as ExecLike)?.agent ?? (ctx as {agent?:unknown}).agent, signal:exec.signal, grantsFor:role=>resolvePackRoleGrants(pack,role), ...(_roleToolGuard ? {roleToolGuard:_roleToolGuard}:{}), skillContentFor:(id,refs)=>getPackSkillContents(id,refs)});\n        setWorkflowEngine(ctx, workflow);\n        const roleRunner: AuthorRuntime['roleRunner'] = (role,labelPrefix) => workflow.hasExecutor({id:role,role}) ? text=>workflow.runRole({id:role,role,labelPrefix},text) : undefined;\n        const runtime: AuthorRuntime = {ctx,exec,cancel,rx:p=>cancel.race(p),resolved,generationId:makeGenerationId(),workflow,roleRunner,preflightAdvisories:resolved.escalatedFrom ? [\`rating_escalated:\${resolved.rating}\`] : []};\n        const outcome = await cancel.race(pack.run({input,rating:resolved.rating,authorRequest:a},{engine:workflow,signal:exec.signal,authorContext:runtime}));\n        if (!outcome.presentation) throw new Error(\`pack \${target} did not provide author presentation\`);\n        return assembleEnvelope(...outcome.presentation);\n      } catch (err) {\n        trace(err instanceof Error && err.name==='CallerCancelledError' ? 'CANCELLED':'CRASH',err instanceof Error ? err.stack ?? err.message : String(err));\n        throw err;\n      } finally { clearWorkflowEngine(ctx); endWorkflowScope(ctx); cancel.dispose(); }\n    },\n  });\n}\n`;
const shellImports=`import {defineTool,type ToolRunContext} from '@deepseek-ai/dsh-tools';\nimport type {Context} from '@deepseek-ai/cordis';\nimport type {Config} from '../plugin/config.js';\nimport {TARGETS} from '../kernel/types.js';\nimport {serializeReport} from '../kernel/audit/index.js';\nimport {getPack} from '../plugin/registry.js';\nimport {resolvePackRoleGrants} from '../kernel/pack/grants-decl.js';\nimport {getPackSkillContents} from '../kernel/pack/skill-registry.js';\nimport {WorkflowEngine} from '../kernel/workflow/engine.js';\nimport {setWorkflowEngine,clearWorkflowEngine} from '../kernel/workflow/registry.js';\nimport {beginWorkflowScope,endWorkflowScope,isNestedWorkflowCall} from '../kernel/workflow/guard.js';\nimport {createCancelGuard} from '../kernel/llm/cancel.js';\nimport {resolveRating} from '../kernel/safety/rating.js';\nimport {checkBoundaries} from '../kernel/safety/boundaries.js';\nimport {assembleEnvelope} from '../kernel/envelope/index.js';\nimport {resolveRoute,type ExecLike} from '../llm/route.js';\nimport {type AuthorArgs,type AuthorRuntime,_roleToolGuard,makeGenerationId,isDialectReady,trace} from './author-support.js';\nexport * from './author-support.js';\nexport {designNotesOf} from '../packs/anima/author.js';\n`;
fs.writeFileSync(root+'tools/prompt-author.ts',shellImports+shell);
const commonNames='AuthorArgs,AuthorDraft,AuthorIntentRequest,AuthorIntentFn,AuthorRevisionProvider,AuthorRuntime,_intentProvider,_directingDeps,_judgeDeps,_enrichProvider,resolveDirectingEmitDir,makeGenerationId,recordGenerationSafe,judgeTopLevel,blueprintSettingsScope,trace,authorOutcome';
for(const model of ['anima','h3']) {
 let imports=part(1,98).replace(/from '\.\.\//g,"from '../../").replace(/import '\.\.\//g,"import '../../");
 imports=imports.replace(/import '\.\.\/\.\.\/packs\/[^']+';/g,'');
 let helpers=part(234,274)+'\n'+part(337,346)+'\n'+part(440,899);
 // Fix relative imports for the pack-owned implementation, and remove the other model's helpers.
 helpers=helpers.replace(/function makeRevisionProvider\([\s\S]*?const patched =\s*args.target === 'anima'\s*\? patchAnima\(compiled, findings, args.runOpts.variant \?\? 'base'\)\s*: args.target === 'h3'\s*\? patchH3\(compiled, findings\)\s*: null;/,m=>m.replace(/const patched =[\s\S]*$/,`const patched = ${model==='anima'?"patchAnima(compiled, findings, args.runOpts.variant ?? 'base')":"patchH3(compiled, findings)"};`));
 if(model==='anima') {
  helpers=helpers.replace(/function patchH3\([\s\S]*?\n}\n/, '');
  helpers=helpers.replace(/  if \(target === 'anima'\) \{([\s\S]*?)\n  }\n  if \(draft.blueprint\)[\s\S]*?\n}\n/, '$1\n}\n');
  helpers=helpers.replace(/function referencesCount\([\s\S]*?\n}\n/,'').replace(/function applyScenarioGates\([\s\S]*?\n}\n/,'');
  helpers=helpers.replace(/  return applyScenarioGates\(stageResult, \{[\s\S]*?\n  }\);/, '  return stageResult;');
 } else {
  helpers=helpers.replace(/function patchAnima\([\s\S]*?\n}\n/,'').replace(/function mergeRepairSlots\([\s\S]*?\n}\n/,'').replace(/function applyAnimaJoyExtraFilter\([\s\S]*?\n}\n/,'');
  helpers=helpers.replace(/  if \(target === 'anima'\) \{[\s\S]*?\n  }\n  if \(draft.blueprint\)/, '  if (draft.blueprint)');
 }
 let body=part(1163,1236)+'\n'+part(1261,2064);
 // Workflow mechanics live in the shell, model runners and control flow live here.
 body=body.replace(/const target =[^;]+;/,'');
 body=body.replaceAll('assembleEnvelope(', 'authorOutcome(');
 body=body.replaceAll('pack.run(', 'runPipeline(');
 body=body.replace(/const pack = getPack\(target\);\s*if \(!pack\) throw new Error\(`pack 未装配：\$\{target\}`\);/g,'');
 body=body.replace("roleRunner('shot-writer'", "roleRunner('writer'").replace("roleRunner('shot-repairer'", "roleRunner('repairer'");
 // Specialize target conditions without relocating the model switch into shared code.
 body=body.replace(/target === 'anima'/g,model==='anima'?'true':'false').replace(/target !== 'anima'/g,model==='anima'?'false':'true').replace(/target === 'h3'/g,model==='h3'?'true':'false');
 helpers=helpers.replace(/target === 'anima'/g,model==='anima'?'true':'false').replace(/target === 'h3'/g,model==='h3'?'true':'false');
 const fn=`export async function run${model==='anima'?'Anima':'H3'}Author(a: AuthorArgs, runtime: AuthorRuntime, runPipeline: (input: import('../../kernel/pack/types.js').PackInput,deps: import('../../kernel/pack/types.js').PackDeps)=>Promise<PackOutcome>): Promise<PackOutcome> {\n const {ctx,exec,cancel,rx,resolved,generationId,workflow,roleRunner,preflightAdvisories}=runtime;\n const target = '${model}'; const input=String(a.input ?? ''); const scenarioId=String(a.scenario_id ?? '').trim() || undefined; const runOpts={stage:a.stage || undefined,scenarioId,formFields:a.form_fields,variant:a.variant};\n ${model==='anima'?"if(a.variant !== undefined && !VARIANT_SET.has(a.variant)) throw new Error(`未知 variant: ${a.variant}；可选 base|aesthetic|turbo`);":''}\n${body}\n throw new Error('author pipeline did not produce an outcome');\n}\n`;
 let text=imports+`\nimport {${commonNames}} from '../../tools/author-support.js';\n`+helpers+'\n'+fn;
 // Keep own pack imports local and never import another model's pack implementation.
 text=text.replaceAll(`../../packs/${model}/`,'./');
 const file=root+`packs/${model}/author.ts`;
 // Fold literal boolean expressions/conditionals generated by specialization.
 let sf=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const transformed=ts.transform(sf,[ctx=>{const visit=node=>{node=ts.visitEachChild(node,visit,ctx);const truth=n=>n?.kind===ts.SyntaxKind.TrueKeyword?true:n?.kind===ts.SyntaxKind.FalseKeyword?false:undefined; if(ts.isBinaryExpression(node)){const l=truth(node.left);if(node.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken&&l!==undefined)return l?node.right:ts.factory.createFalse();if(node.operatorToken.kind===ts.SyntaxKind.BarBarToken&&l!==undefined)return l?ts.factory.createTrue():node.right;}if(ts.isConditionalExpression(node)){const t=truth(node.condition);if(t!==undefined)return t?node.whenTrue:node.whenFalse;} if(ts.isIfStatement(node)){const t=truth(node.expression);if(t!==undefined)return t?node.thenStatement:node.elseStatement??ts.factory.createEmptyStatement();}return node;};return n=>ts.visitNode(n,visit);}]);
 text=ts.createPrinter({newLine:ts.NewLineKind.LineFeed}).printFile(transformed.transformed[0]);transformed.dispose();
 fs.writeFileSync(file,text);
}
// Opaque request/runtime extensions: no model dispatcher or implementation moves into kernel.
let types=fs.readFileSync(root+'kernel/pack/types.ts','utf8');
types=types.replace('export interface PackInput {','export interface PackInput {\n  /** Tool-boundary request; only the owning pack interprets this payload. */\n  readonly authorRequest?: unknown;');
types=types.replace('export interface PackDeps {','export interface PackDeps {\n  /** Tool-boundary host services and injectable test seams; opaque to kernel. */\n  readonly authorContext?: unknown;');
types=types.replace('export interface PackOutcome<TResult = unknown> {','export interface PackOutcome<TResult = unknown> {\n  /** Pack-owned presentation projected by the unchanged shared envelope serializer. */\n  readonly presentation?: Parameters<typeof import(\'../envelope/index.js\').assembleEnvelope>;');
fs.writeFileSync(root+'kernel/pack/types.ts',types);
for(const model of ['anima','h3']) {
 const path=root+`packs/${model}/pack.ts`; let p=fs.readFileSync(path,'utf8');
 const name=model==='anima'?'Anima':'H3';
 p=`import {run${name}Author} from './author.js';\nimport type {AuthorArgs,AuthorRuntime} from '../../tools/author-support.js';\n`+p;
 const start=p.indexOf('  async run(input: PackInput'); const end=p.indexOf('\n  },\n};',start);
 const method=p.slice(start,end+5); const low=method.replace('  async run(',`export async function run${name}Pipeline(`).replace(/\n  },$/,'\n}');
 p=p.slice(0,start)+`  async run(input: PackInput, deps: PackDeps): Promise<PackOutcome<${model==='anima'?'AnimaResult':'H3Result'}>> {\n    if (input.authorRequest !== undefined) return run${name}Author(input.authorRequest as AuthorArgs, deps.authorContext as AuthorRuntime, run${name}Pipeline) as Promise<PackOutcome<${model==='anima'?'AnimaResult':'H3Result'}>>;\n    return run${name}Pipeline(input,deps);\n  },`+p.slice(end+5);
 p+='\n'+low+'\n';fs.writeFileSync(path,p);
}
