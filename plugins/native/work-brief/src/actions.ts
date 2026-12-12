import { arraySchema as array, createActionDefinition, nullableSchema, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_SUBJECT_SCHEMA, type ActionAudience, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { InvalidateTopic, Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { BRIEF_KIND } from "./identity.js";
import { BRIEF_LIMITS, type BriefChange, type BriefEdit, type BriefProposal, type BriefRecord, type BriefVersion, type BriefVersionHead, type NextMark } from "./model.js";

export const WORK_BRIEF_READ = ["work-brief:read"], WORK_BRIEF_WRITE = ["work-brief:read", "work-brief:write"];

const text = (maxLength?: number) => ({ type: "string", minLength: 1, ...(maxLength === undefined ? {} : { maxLength }), pattern: "\\S" } as const);
const id = text(BRIEF_LIMITS.id);
const revision = { type: "integer", minimum: 1 } as const;
const versionNumber = { type: "integer", minimum: 1 } as const;
const loose = { type: "object" } as const;
const reference = object({ capability_id: text(200), provider_id: text(400) });

/** A draft as the assistant (or the person) hands it in: sentences with what they stand on, what waits for the person, and next steps. */
const draft = object({
  claims: array(object({ claim_id: id, text: text(), cites: array(ACTION_SUBJECT_SCHEMA),
    supplied_by: { enum: ["owner"] } }, ["text"])),
  attention: array(object({ subject: ACTION_SUBJECT_SCHEMA, why: text(), blocked: { type: "boolean" } }, ["subject", "why"])),
  next: array(object({ text: text(), why: text(), subject: ACTION_SUBJECT_SCHEMA,
    act: { oneOf: [object({ kind: { const: "assistant" } }), object({ kind: { const: "action" }, reference, input: loose })] } }, ["text", "why", "act"])),
}, ["claims"]);

const stamp = { type: "string" } as const;
/** The brief's head: `brief_id` and `revision` are what a command's result points at. */
const brief = object({ brief_id: id, project_id: { type: "string" }, scope: { enum: ["home", "topic"] }, title: { type: "string" }, current_version: { type: "integer", minimum: 0 },
  revision, created_at: stamp, updated_at: stamp, fixed: loose });
const version = loose, changes = array(loose);
const cursor = nullableSchema({ type: "string" } as const);
const pageFields = { cursor, page_size: { type: "integer", minimum: 1 } } as const satisfies Record<keyof PageRequest, ActionSchema>;
const pageOf = (item: ActionSchema) => object({ items: array(item), next_cursor: cursor });

type Audiences = readonly ActionAudience[];
const PEOPLE_AND_TOOLS: Audiences = ["user", "agent", "plugin", "mcp"], WRITERS: Audiences = ["user", "agent"], PERSON: Audiences = ["user"];

/** `define<Output>()(…)`: the input type comes from the schema, so no handler writes an input type of its own. */
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape,
  audiences: Audiences, input: S, output: ActionSchema,
  extra: { concurrent?: true; result?: "brief" | "brief_id"; artifact?: true; invalidates?: readonly InvalidateTopic[] } = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`work-brief.${name}`, operation, {
    title, description, audiences: [...audiences], subject_kinds: [BRIEF_KIND], input_schema: input, output_schema: output,
    permissions: [...(operation === "query" ? WORK_BRIEF_READ : WORK_BRIEF_WRITE), ...(extra.artifact ? ["artifact:write"] : [])], ...(extra.concurrent ? { scheduling: "concurrent" as const } : {}),
    ...(extra.result ? { result_subject: extra.result === "brief" ? { id: "brief.brief_id", revision: "brief.revision" } : { id: "brief_id" } } : {}),
    ...(extra.invalidates ? { invalidates: extra.invalidates } : {}),
  });

export interface BriefView {
  brief: BriefRecord | null;
  version: BriefVersion | null;
  proposal: BriefProposal | null;
  edits: BriefEdit[];
  marks: NextMark[];
  /** With `compare_with`: that version, and what differs from it to `version`. */
  compared?: BriefVersion;
  changes?: BriefChange[];
}
export interface BriefSaved { brief: BriefRecord; version: BriefVersion | null; proposal: BriefProposal | null }
export interface BriefRefreshed { brief: BriefRecord; version: BriefVersion; changed: boolean; changes: BriefChange[] }

const saved = object({ brief, version: nullableSchema(version), proposal: nullableSchema(loose) });

export const workBriefActions = {
  list: define<Page<BriefRecord>>()("briefs.list", "简报列表",
    "按页列出本分区的简报及现行版本号。主简报在前，其后是最近更新的专题简报。", "query", PEOPLE_AND_TOOLS, object(pageFields, []), pageOf(brief)),
  versions: define<Page<BriefVersionHead>>()("versions.list", "简报版本列表",
    "从新到旧按页列出一份简报的版本、作者与固定状态。不给 brief_id 时读取本分区主简报。", "query", PEOPLE_AND_TOOLS,
    object({ brief_id: id, ...pageFields }, []), pageOf(loose)),
  get: define<BriefView>()("briefs.get", "读取简报",
    "读一份简报的一版（不给 brief_id 读项目自己的那一份，不给 version 读现行版）：各来源当时的状态、每句话与它的依据、要你处理的、下一步，以及人工修改、没处理完的提案和下一步的处置。带 compare_with 时同时给那一版和两版的差异。每条依据按调用者此刻读不读得到复核，读不到的只留缺口标记，不给当时的标题。项目还没有简报时 brief 为 null。",
    "query", PEOPLE_AND_TOOLS, object({ brief_id: id, version: versionNumber, compare_with: versionNumber }, []),
    object({ brief: nullableSchema(brief), version: nullableSchema(version), proposal: nullableSchema(loose), edits: array(loose), marks: array(loose),
      compared: version, changes }, ["brief", "version", "proposal", "edits", "marks"]), { concurrent: true }),
  save: define<BriefSaved>()("briefs.save", "保存简报",
    `交一版草稿，存成简报新的一版。draft.claims 是一句句话：每句用 cites 列出它依据的对象（kind 与 id），保存时以调用者身份逐条读取并记下当时的标题与版本，读不到的照样保存，那条依据标为缺口（gap 为 gone 或 unreadable）；本人口述、没有对象可依的句子标 supplied_by: "owner"，不带 cites；既没有 cites 也没标口述的句子照样保存并标 no_basis。draft.attention 是要本人处理的对象与一句原因；draft.next 是下一步：act.kind 为 action 时给动作引用与准备好的输入（保存时核对动作在、输入合它的 schema，本人点了才执行；动作不可用或输入不合时这一步照样保存，act.kind 记为 unavailable），为 assistant 时表示交给助理继续。不给 brief_id 存到项目自己的那一份（没有就建）；new_topic 为 true 时用 title 建一份专题简报。沿用已有句子时带回它的 claim_id。本人改过的句子和草稿不一致时不覆盖：存成提案并在 proposal.conflicts 逐句列出，等本人处理；已有一份提案在等时，新的提案替换它，与本人改动一致的草稿照常存成新版，那份提案随之撤下。草稿落在简报此刻的现行版上。request_id 相同的重复提交返回同一结果。`,
    "local_write", WRITERS, object({ brief_id: id, new_topic: { type: "boolean" }, title: text(), request_id: text(BRIEF_LIMITS.request_id),
      task: ACTION_SUBJECT_SCHEMA, draft }, ["request_id", "draft"]), saved, { concurrent: true, result: "brief", invalidates: [] }),
  refresh: define<BriefRefreshed>()("briefs.refresh", "刷新简报",
    "不调用模型：以调用者身份重读各来源的首页概况和现行版每条依据的现状。有变化才存成新的一版并在 changes 里只报变化（哪个来源、哪句话的哪条依据）；没有变化时 changed 为 false、不存新版。读不到的来源标过期（保留上次读到的内容与时间）或缺口，没有权限的标未授权，不编造。本人改过的句子原样保留，固定过的旧版本不动。不给 brief_id 刷新项目自己的那一份（没有就建）。",
    "local_write", ["user", "agent", "workflow"], object({ brief_id: id, task: ACTION_SUBJECT_SCHEMA }, []),
    object({ brief, version, changed: { type: "boolean" }, changes }), { concurrent: true, result: "brief", invalidates: [] }),
  edit: define<BriefSaved>()("briefs.edit", "修改简报的一句",
    "本人改现行版的一句话（claim_id 与新的 text）、去掉一句（text 为 null），或补一句自己的话（不给 claim_id，记为本人口述）。改动落在现行版上，存成新的一版并记为人工修改：以后再生成的草稿与它不一致时不会覆盖它。要改的句子已被刷新或草稿去掉时，新的写法作为本人的话补回。",
    "local_write", PERSON, object({ brief_id: id, claim_id: id, text: nullableSchema(text()) },
      ["brief_id", "text"]), saved, { result: "brief", invalidates: [] }),
  resolve: define<BriefSaved>()("proposals.resolve", "处理简报提案",
    "处理一份提案里与人工修改冲突的句子：choices 对每个冲突的 claim_id 选 mine（保留本人的写法）或 theirs（采用草稿的写法），必须每处都选；全部处理完，提案成为简报新的一版。discard 为 true 时放弃整份提案，简报不变。",
    "local_write", PERSON, object({ brief_id: id, proposal_id: id, discard: { type: "boolean" },
      choices: array(object({ claim_id: id, take: { enum: ["mine", "theirs"] } })) }, ["brief_id", "proposal_id"]), saved, { result: "brief", invalidates: [] }),
  fix: define<{ brief: BriefRecord; version: BriefVersion; artifact: { version_uuid: string; artifact_id: string; version: number } }>()("versions.fix", "固定简报版本",
    "把简报的一版（默认现行版）固定下来并发成成果，供留存、引用和分享；之后这一版只读，后续刷新与修改都不改它。已固定的版本再固定返回原来的成果。",
    "local_write", PERSON, object({ brief_id: id, version: versionNumber }, ["brief_id"]),
    object({ brief, version, artifact: object({ ...ARTIFACT_REFERENCE_SCHEMA.properties, artifact_id: id, version: versionNumber }) }), { concurrent: true, result: "brief", artifact: true, invalidates: [] }),
  runNext: define<{ brief_id: string; mark: NextMark }>()("next.run", "执行简报的下一步",
    "本人点了现行版里的一条下一步：以本人身份执行它准备好的那个动作，结果记在这条下一步上。它针对的对象在简报保存之后变过、或动作已不可用时不执行，以 work_brief.option_stale 拒绝。一条下一步只执行一次。",
    "local_write", PERSON, object({ brief_id: id, option_id: id }), object({ brief_id: id, mark: loose }), { concurrent: true, result: "brief_id" }),
  setNext: define<{ brief_id: string; marks: NextMark[] }>()("next.set", "处置简报的下一步",
    "标一条下一步「暂不」（later）、记下已交给助理（handed），或撤回这个标记（state 为 null）。已执行过的不能改；结果未确认的（unknown）只能在本人到原处核对后撤回。只记这条下一步在这份简报里怎么处置了，不改任何业务对象。",
    "local_write", PERSON, object({ brief_id: id, option_id: id, state: nullableSchema({ enum: ["later", "handed"] }) }), object({ brief_id: id, marks: array(loose) }), { result: "brief_id" }),
};
