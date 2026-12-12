import { connectionInput, format, generateInput, id, text } from "./action-schema.js";
import { objectSchema as object, arraySchema as array, createActionDefinition, type InferActionInput, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, ActionError, IMAGE_GENERATION_PROTOCOL, isFileCopyIntakeAction, type ImageGenerationRole, type ActionAvailability, type ActionDefinition, type ActionSchema, type ActionHandlerBinding, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginActionDirectory } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { defineConnectorUsagesAction } from "@molis-ai/molis-work-contracts/services/connector-host";
import { IMAGE_JOB_FAILURES, IMAGES_PLUGIN_ID, type ImageConnection, type ImageJob } from "./contract.js";
import type { ImagesService } from "./service.js";
import { createImagesSearchHandlers, imagesSearchActions } from "./search.js";
import { IMAGES_FILES_WRITE } from "./owner-files.js";
import { imagesBackgroundTasks, imagesBackgroundTasksOf } from "./background.js";
import { publicationActions } from "./publication.js";
import { IMAGE_JOB_TOPICS } from "./refresh.js";
const mime={enum:["image/png","image/jpeg","image/webp"]};
const connectionFields={id,name:text,api_format:format,base_url:text,model:text,has_key:{type:"boolean"},created_at:text,updated_at:text};
const connection=object({...connectionFields,auth_connection_id:id,available:{type:"boolean"},unavailable_reason:text},Object.keys(connectionFields));
const image=object({id,mime_type:mime,byte_length:{type:"integer",minimum:0},filename:text});
// A restored terminal record has no local service binding; active execution still requires one.
const job={...object({id,project_id:id,request_id:id,connection_id:{anyOf:[id,{const:""}]},connection_name:text,api_format:{anyOf:[format,{const:""}]},model:text,prompt:text,size:text,aspect_ratio:text,
  status:{enum:["running","succeeded","failed","cancelled","interrupted","saved"]},images:array(image),error:{enum:["",...IMAGE_JOB_FAILURES]},created_at:text,finished_at:{type:["string","null"]}}),
  if:{properties:{status:{const:"running"}}},then:{properties:{connection_id:id}}};
const changed=object({job});
const pageRequest = object({ cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } }, []);
const historyPage = object({ items: array(job), next_cursor: { type: ["string", "null"] } });
type ActionOptions = Partial<Pick<ActionDefinition["action"], "execution" | "subject_kinds" | "invalidates">>;
const define = <O>() => <const S extends ActionSchema>(name:string, title:string,description:string,operation:ActionShape,scope:"project",input:S,output:ActionSchema,permissions:readonly string[],options:ActionOptions={}) =>
  createActionDefinition<InferActionInput<S>, O>(`images.${name}`, operation, {title,description,...(name === "jobs.start" ? {scheduling:"concurrent" as const,background_job:{
    status:{capability_id:"images.jobs.get"},id:"job.id",input:"id",state:"job.status",done:["succeeded","cancelled"],failed:["failed","interrupted"]}}:{}),scope,audiences:["user","workflow","agent","mcp"],subject_kinds:["image"],input_schema:input,output_schema:output,permissions,...options});
/** Tags one of the four actions with its image-generation role (Role 6), so platform parts find this plugin by what it does, not by name. */
const role = <I, O>(definition: ActionDefinition<I, O>, name: ImageGenerationRole): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, ...IMAGE_GENERATION_PROTOCOL[name] } });
const saveCopyInput = { type: "object", properties: { id: { type: "string", minLength: 1, pattern: "\\S" }, image_id: { type: "string", minLength: 1, pattern: "\\S" }, filename: { type: "string" } }, required: ["id", "image_id"] } as const;
const saveCopyDef = createActionDefinition<InferActionInput<typeof saveCopyInput>, { item: Record<string, unknown>; surface?: string; subject_kind?: string }>("images.images.save_copy", "local_write", { title: "保存图片副本", description: "按文件收纳角色发现目标插件并将生成的图片副本保存进去", scope: "project", audiences: ["user"], scheduling: "concurrent", subject_kinds: ["image"], input_schema: saveCopyInput, output_schema: { type: "object", properties: { item: { type: "object" }, surface: { type: "string" }, subject_kind: { type: "string" } }, required: ["item"] }, permissions: ["images:read"] });
export const imagesActions={
  connectionUsages:defineConnectorUsagesAction("images.connection.usages", "生图配置使用的连接",["images:connections:read"],"project"),
  connections:role(define<{connections:readonly ImageConnection[];next_cursor:string|null}>()("connections.list", "生图服务列表","读取本人的生图服务及连接状态，可按游标分页","query","project",pageRequest,object({connections:array(connection),next_cursor:{type:["string","null"]}}),["images:connections:read"]),"services.list"),
  // Only the person creates a new paid image service endpoint or changes a saved service's address (user decision 108 / A2 U-03).
  saveConnection:define<{connection:ImageConnection}>()("connections.save", "保存生图服务","保存协议、地址与模型；账号由本人在平台连接卡里连接","local_write","project",connectionInput,object({connection}),["images:connections:write"],{invalidates:[]}),
  deleteConnection:define<{deleted:true}>()("connections.delete", "删除生图服务","删除生图配置及其绑定，保留生成历史和图片","destructive","project",object({id}),object({deleted:{const:true}}),["images:connections:write"],{invalidates:[]}),
  list:define<Page<ImageJob>>()("jobs.list", "生成记录","按游标读取当前项目的生成状态、提示和图片记录","query","project",pageRequest,historyPage,["images:read"]),
  get:role(define<{job:ImageJob}>()("jobs.get", "读取生图任务","按任务 ID 读取当前状态，不重新调用厂商","query","project",object({id}),changed,["images:read"]),"generations.get"),
  start:role(define<{job:ImageJob}>()("jobs.start", "生成图片","启动持久任务并返回 running；request_id 去重同次提交，后续查询任务。HTTP 断开不自动取消","local_write","project",generateInput,changed,["images:generate","model:invoke",IMAGES_FILES_WRITE],{execution:{cost:"metered"},subject_kinds:["image_job"],invalidates:[]}),"generate"),
  cancel:define<{job:ImageJob}>()("jobs.cancel", "停止本机等待","停止当前项目任务等待；厂商可能仍在生成或计费，不会自动重新生成","local_write","project",object({id}),changed,["images:generate"],{subject_kinds:["image_job"],invalidates:[]}),
  delete:define<{deleted:true}>()("jobs.delete", "删除生成记录","删除终态任务及本机图片文件；运行中需先取消","destructive","project",object({id}),object({deleted:{const:true}}),["images:delete","images:read",IMAGES_FILES_WRITE],{subject_kinds:["image_job"],invalidates:IMAGE_JOB_TOPICS}),
  image:role(define<{base64:string;mime_type:string;filename:string}>()("images.read", "读取生成图片","返回任务中实际图片字节的 Base64、MIME 和文件名；不是厂商 URL","query","project",object({id,image_id:id}),object({base64:text,mime_type:mime,filename:text}),["images:read"]),"image.read"),
  editCopy: define<{ job: ImageJob }>()("jobs.edit_copy", "编辑副本", "更新另存的生图提示词或图片说明，不生成图片", "local_write", "project",
    object({ id, prompt: id }), changed, ["images:read", "images:write"], { subject_kinds: ["image_job", "generated_image"], invalidates: [] }),
  saveCopy:saveCopyDef,
  backgroundTasks:imagesBackgroundTasks,
  searchEntries:imagesSearchActions.entries,
  subject:imagesSearchActions.subject,
  files:imagesSearchActions.files,
  fileContent:imagesSearchActions.fileContent,
};
export const IMAGES_ACTION_PERMISSIONS=[...new Set([...Object.values(imagesActions), ...publicationActions].flatMap(d=>d.action.permissions))];
export interface ImagesActionPorts { service(): ImagesService; directory?: PluginActionDirectory }
export function createImagesActionHandlers(ports:ImagesActionPorts):ActionHandlerBinding[]{
  const project=(caller:ActionCallContext)=>{if(!caller.project_id)throw new ActionError("actions.project_required","请选择项目");return caller.project_id;};
  return [
    bindActionHandler(imagesActions.connectionUsages,input=>({usages:ports.service().listConnections().filter(connection=>connection.auth_connection_id===input.connection_id).map(connection=>({
      usage_id:connection.id,title:connection.name,detail:connection.unavailable_reason??`生图模型：${connection.model}`,enabled:connection.available??connection.has_key,
      actions:[{action:{capability_id:imagesActions.start.capability_id,provider_id:IMAGES_PLUGIN_ID},input:{connection_id:connection.id}}],
    }))})),
    bindActionHandler(imagesActions.connections,input=>{
      // The shared services.list role asks for all choices with {}. An explicit cursor (including null) or page size asks for a page.
      if (input.cursor === undefined && input.page_size === undefined) return {connections:ports.service().listConnections(),next_cursor:null};
      const {items,next_cursor}=ports.service().connectionPage(input);
      return {connections:items,next_cursor};
    }),
    bindActionHandler(imagesActions.saveConnection,async (input,caller)=>({connection:await ports.service().saveConnection(input,caller,{changesAddress:isDirectHuman(caller)})})),
    bindActionHandler(imagesActions.deleteConnection,async (input,caller)=>{await ports.service().deleteConnection(input.id,caller);return {deleted:true as const};}),
    bindActionHandler(imagesActions.list,(input,caller)=>ports.service().historyPage(project(caller),input)),
    bindActionHandler(imagesActions.backgroundTasks,(_,caller)=>imagesBackgroundTasksOf(ports.service().listJobs(project(caller)))),
    bindActionHandler(imagesActions.get,(input,caller)=>({job:ports.service().getJob(project(caller),input.id)})),
    bindActionHandler(imagesActions.start,async (input,caller)=>({job:await ports.service().start(project(caller),input,caller)}), {availability:(caller:ActionCallContext):ActionAvailability=> {
      if(caller.audience === "user")return {available:true};
      return ports.service().canStartOrReplay(caller.project_id) ? {available:true} :
        {available:false,code:"actions.connection_required",reason:"还没有可用的生图服务：请先在图片页添加。"};
    }}),
    bindActionHandler(imagesActions.cancel,async (input,caller)=>({job:await ports.service().cancel(project(caller),input.id,caller)})),
    bindActionHandler(imagesActions.delete,async (input,caller)=>{await ports.service().deleteJob(project(caller),input.id,caller);return {deleted:true as const};}),
    bindActionHandler(imagesActions.image,(input,caller)=>{const image=ports.service().readImage(project(caller),input.id,input.image_id);return {base64:image.bytes.toString("base64"),mime_type:image.mime,filename:image.filename};}),
    bindActionHandler(imagesActions.editCopy, async ({ id, prompt }, caller) => ({ job: await ports.service().editCopy(id, prompt, caller) })),
    bindActionHandler(imagesActions.saveCopy, async (input, caller) => {
      const image = ports.service().readImage(project(caller), input.id, input.image_id);
      if (!ports.directory) throw new ActionError("actions.unavailable", "当前没有可用的文件收纳插件");
      const target = (await ports.directory.discover()).find(view => view.availability.available && isFileCopyIntakeAction(view.action));
      if (!target) throw new ActionError("actions.unavailable", "当前没有可用的文件收纳插件");
      const filename = input.filename?.trim() ? input.filename.trim() : image.filename;
      const saved = await ports.directory.invoke<{ item: Record<string, unknown> }>(
        { capability_id: target.capability_id, provider_id: target.provider.provider_id },
        { filename, mime: image.mime, bytes_base64: image.bytes.toString("base64") },
      );
      const href = target.action.result_view?.link?.href_template;
      const surface = (href ? new URL(href, "http://local").searchParams.get("openPlugin") : null)
        ?? target.provider.provider_id.replace(/^system\./, "");
      const subject_kind = target.action.subject_kinds[0];
      return {
        ...saved,
        ...(surface ? { surface } : {}),
        ...(subject_kind ? { subject_kind } : {}),
      };
    }),
    ...createImagesSearchHandlers(ports.service),
  ];
}
