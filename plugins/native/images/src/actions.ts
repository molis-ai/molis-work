import { connectionInput, format, generateInput, id, text } from "./action-schema.js";
import { bindDirectoryListHandler, callerProject, objectSchema as object, arraySchema as array, createActionDefinition, type InferActionInput, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindActionHandler, ActionError, IMAGE_GENERATION_PROTOCOL, isFileCopyIntakeAction, type ImageGenerationRole, type ActionAvailability, type ActionDefinition, type ActionSchema, type ActionHandlerBinding, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginActionDirectory } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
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
const saveCopyDef = createActionDefinition<InferActionInput<typeof saveCopyInput>, { item: Record<string, unknown>; surface?: string; subject_kind?: string }>("images.images.save_copy", "local_write", { title: "保存图片副本", description: "Save a copy of a generated image through a file intake provider in the current project.", scope: "project", audiences: ["user"], scheduling: "concurrent", subject_kinds: ["image"], input_schema: saveCopyInput, output_schema: { type: "object", properties: { item: { type: "object" }, surface: { type: "string" }, subject_kind: { type: "string" } }, required: ["item"] }, permissions: ["images:read"] });
export const imagesActions={
  connectionUsages:defineConnectorUsagesAction("images.connection.usages", "生图配置使用的连接",["images:connections:read"],"project"),
  connections:role(define<{connections:readonly ImageConnection[];next_cursor:string|null}>()("connections.list", "生图服务列表","List saved image services and connection status, optionally by page. These are personal settings. Agents, workflows and MCP clients cannot list them even with permission to generate images.","query","project",pageRequest,object({connections:array(connection),next_cursor:{type:["string","null"]}}),["images:connections:read"]),"services.list"),
  // Only the person creates a new paid image service endpoint or changes a saved service's address (user decision 108 / A2 U-03).
  saveConnection:define<{connection:ImageConnection}>()("connections.save", "保存生图服务","Only the person can add or edit an image service, including its name, protocol, address and model. The person links the account separately in Settings.","local_write","project",connectionInput,object({connection}),["images:connections:write"],{invalidates:[]}),
  deleteConnection:define<{deleted:true}>()("connections.delete", "删除生图服务","Only the person can remove a saved image service and its account binding. Existing jobs and images are kept.","destructive","project",object({id}),object({deleted:{const:true}}),["images:connections:write"],{invalidates:[]}),
  list:define<Page<ImageJob>>()("jobs.list", "生成记录","Page through this project's generation jobs and saved copies, newest first, with their status, prompts and image records. A saved copy is not a new generation.","query","project",pageRequest,historyPage,["images:read"]),
  get:role(define<{job:ImageJob}>()("jobs.get", "读取生图任务","Check the current status and results of a single image generation job without calling the provider again. Read-only.","query","project",object({id}),changed,["images:read"]),"generations.get"),
  start:role(define<{job:ImageJob}>()("jobs.start", "生成图片","Start a persistent, metered job with the original prompt and a known connection_id for an available service. Generation requires authorization and does not grant access to service settings. Reuse request_id on retry and check images.jobs.get. Disconnecting does not cancel the job.","local_write","project",generateInput,changed,["images:generate","model:invoke",IMAGES_FILES_WRITE],{execution:{cost:"metered"},subject_kinds:["image_job"],invalidates:[]}),"generate"),
  cancel:define<{job:ImageJob}>()("jobs.cancel", "停止本机等待","Stop waiting locally for the current job without restarting it. The provider may still generate the image or charge for it.","local_write","project",object({id}),changed,["images:generate"],{subject_kinds:["image_job"],invalidates:[]}),
  delete:define<{deleted:true}>()("jobs.delete", "删除生成记录","Permanently delete a terminal job and its local image files. Cancel a running job first.","destructive","project",object({id}),object({deleted:{const:true}}),["images:delete","images:read",IMAGES_FILES_WRITE],{subject_kinds:["image_job"],invalidates:IMAGE_JOB_TOPICS}),
  image:role(define<{base64:string;mime_type:string;filename:string}>()("images.read", "读取生成图片","Read the generated image bytes as Base64, MIME type and file name from the saved job.","query","project",object({id,image_id:id}),object({base64:text,mime_type:mime,filename:text}),["images:read"]),"image.read"),
  editCopy: define<{ job: ImageJob }>()("jobs.edit_copy", "编辑副本", "Update the prompt or caption of a saved copy (status saved). This does not generate an image or call the provider.", "local_write", "project",
    object({ id, prompt: id }), changed, ["images:read", "images:write"], { subject_kinds: ["image_job", "generated_image"], invalidates: [] }),
  saveCopy:saveCopyDef,
  backgroundTasks:imagesBackgroundTasks,
  searchEntries:imagesSearchActions.entries,
  directoryList: defineDirectoryListAction("images.directory.list", ["images:read"]),
  subject:imagesSearchActions.subject,
  files:imagesSearchActions.files,
  fileContent:imagesSearchActions.fileContent,
};
export const IMAGES_ACTION_PERMISSIONS=[...new Set([...Object.values(imagesActions), ...publicationActions].flatMap(d=>d.action.permissions))];
export interface ImagesActionPorts { service(): ImagesService; directory?: PluginActionDirectory }
export function createImagesActionHandlers(ports:ImagesActionPorts):ActionHandlerBinding[]{
  return [
    bindActionHandler(imagesActions.connectionUsages,input=>({usages:ports.service().listConnections().filter(connection=>connection.auth_connection_id===input.connection_id).map(connection=>({
      usage_id:connection.id,title:connection.name,detail:connection.unavailable_reason??(tryUiText("images.connection.model-detail",{model:connection.model})??`Image model: ${connection.model}`),enabled:connection.available??connection.has_key,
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
    bindActionHandler(imagesActions.list,(input,caller)=>ports.service().historyPage(callerProject(caller),input)),
    bindActionHandler(imagesActions.backgroundTasks,(_,caller)=>imagesBackgroundTasksOf(ports.service().listJobs(callerProject(caller)))),
    bindActionHandler(imagesActions.get,(input,caller)=>({job:ports.service().getJob(callerProject(caller),input.id)})),
    bindActionHandler(imagesActions.start,async (input,caller)=>({job:await ports.service().start(callerProject(caller),input,caller)}), {availability:(caller:ActionCallContext):ActionAvailability=> {
      if(caller.audience === "user")return {available:true};
      return ports.service().canStartOrReplay(caller.project_id) ? {available:true} :
        { available: false, code: "actions.connection_required", reason: "No image service is connected", text_key: "images.error.service-required" };
    }}),
    bindActionHandler(imagesActions.cancel,async (input,caller)=>({job:await ports.service().cancel(callerProject(caller),input.id,caller)})),
    bindActionHandler(imagesActions.delete,async (input,caller)=>{await ports.service().deleteJob(callerProject(caller),input.id,caller);return {deleted:true as const};}),
    bindActionHandler(imagesActions.image,(input,caller)=>{const image=ports.service().readImage(callerProject(caller),input.id,input.image_id);return {base64:image.bytes.toString("base64"),mime_type:image.mime,filename:image.filename};}),
    bindActionHandler(imagesActions.editCopy, async ({ id, prompt }, caller) => ({ job: await ports.service().editCopy(id, prompt, caller) })),
    bindActionHandler(imagesActions.saveCopy, async (input, caller) => {
      const image = ports.service().readImage(callerProject(caller), input.id, input.image_id);
      if (!ports.directory) throw new ActionError("actions.unavailable", "No action directory for saving an image copy", { text_key: "images.error.file-intake-unavailable" });
      const target = (await ports.directory.discover()).find(view => view.availability.available && isFileCopyIntakeAction(view.action));
      if (!target) throw new ActionError("actions.unavailable", "No available action accepts an image copy", { text_key: "images.error.file-intake-unavailable" });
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
    bindDirectoryListHandler(imagesActions.directoryList, caller => [{
      rows: ports.service().listJobs(callerProject(caller)).map(job => ({
        id: job.id, title: job.prompt, kind: "image_job", ...(job.status === "running" ? { state: job.status } : {}),
      })),
    }]),
    ...createImagesSearchHandlers(ports.service),
  ];
}
