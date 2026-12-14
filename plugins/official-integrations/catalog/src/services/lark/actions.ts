import { chatAndDocs } from "../feishu-lark.js";

export default chatAndDocs("lark", "docx:document", {
  chats: {
    title: "List Lark group chats", description: "List groups the Lark bot belongs to with im:chat:readonly.",
    title_text: { key: "lark.chat.list" }, description_text: { key: "lark.chat.list.help" },
  },
  history: {
    title: "Read Lark group messages", description: "Read messages visible to the Lark bot with im:message.history:readonly.",
    title_text: { key: "lark.chat.messages" }, description_text: { key: "lark.chat.messages.help" },
  },
  read: {
    title: "Read a Lark document", description: "Read the plain text of a shared Lark document with docx:document:readonly.",
    title_text: { key: "lark.document.read" }, description_text: { key: "lark.document.read.help" },
  },
  send: {
    title: "Send a Lark message", description: "Send text to a Lark group chat. Set content to a JSON string with a text field.",
    title_text: { key: "lark.message.send" }, description_text: { key: "lark.message.send.help" },
  },
  reply: {
    title: "Reply to a Lark message", description: "Reply to a Lark message. Set content to a JSON string with a text field.",
    title_text: { key: "lark.message.reply" }, description_text: { key: "lark.message.reply.help" },
  },
  create: {
    title: "Create a Lark document", description: "Create a blank Lark document with a title and an optional folder.",
    title_text: { key: "lark.document.create" }, description_text: { key: "lark.document.create.help" },
  },
});
