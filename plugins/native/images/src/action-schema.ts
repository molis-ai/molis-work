import { IMAGE_MODEL_API_FORMATS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { objectSchema as object, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

export const text = {type:"string"} as const, id = {...text,minLength:1,pattern:"\\S"} as const;
export const format={enum:[...IMAGE_MODEL_API_FORMATS]} as const;

export const connectionInput={...object({id,
  /** Stable UUID for retrying creation after a lost response. */
  create_id:{type:"string",format:"uuid"},name:id,api_format:format,base_url:id,model:id},["name","api_format","base_url","model"]),
  not:{required:["id","create_id"]}} as const;
export type ImageConnectionInput = InferActionInput<typeof connectionInput>;

export const generateInput=object({request_id:{...id,maxLength:128},connection_id:id,prompt:id,
  /** OpenAI/compatible only. Empty omits it and uses the provider default. */
  size:text,
  /** Gemini only. Empty omits it. */
  aspect_ratio:text},["request_id","connection_id","prompt"]);
export type ImageGenerateInput = InferActionInput<typeof generateInput>;
