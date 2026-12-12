import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import { TODO_SUBJECT_KIND, type TodoItem } from "./contract.js";

type PublishedTodo = Pick<TodoItem, "title" | "notes" | "status" | "important" | "waiting" | "planned_date" | "due_date" | "due_time">;

export const todoPublication = definePublishedKind<PublishedTodo>({
  kind: TODO_SUBJECT_KIND, artifact_type_id: "todo.item", title: "待办", title_text: { key: "todo.item.artifact" },
  read: ["todo:read"], write: ["todo:write"],
});

// A reminder belongs to the person. The sources, local links, history and batch also stay in this partition.
export function publishedTodo({ title, notes, status, important, waiting, planned_date, due_date, due_time }: PublishedTodo): PublishedTodo {
  return { title, notes, status, important, waiting, planned_date, due_date, due_time };
}
